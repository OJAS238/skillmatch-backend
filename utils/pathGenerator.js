// Builds a learner's path from the reviewed catalog (Day 10).
//   1. rules pick which lessons are allowed (track, level)
//   2. the AI orders them and writes a short reason for each
//   3. the server checks the AI's answer; on any problem it retries once, then falls back to rules only
// The AI never creates lessons, links or facts: it can only reuse ids the server gave it.

import { toPublicResources } from './lessonResources.js';
import {
  DAILY_BUDGET_MIN,
  computePacing,
  planSession,
  eligibleLessons,
  fallbackReason,
  finaliseOrder,
  validateAiPlan,
  pickVariant,
} from './planner.js';

const MAX_AI_ATTEMPTS = 2; // first try + one retry

const ARCHETYPES = { visual: 'Visual Mapper', auditory: 'Aural Listener', kinesthetic: 'Kinesthetic Builder' };
const DAILY_LABEL = { casual: '15 mins / day', focused: '45 mins / day', intense: '2 hours / day' };

const capitalise = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function trajectory(goal, topic) {
  if (goal === 'career') return `Career-ready ${topic}`;
  if (goal === 'mastery') return `${topic} Mastery`;
  return `Building with ${topic}`;
}

// XP is decided here on the server, never sent by the client. Day 18 awards it once per lesson.
const lessonXp = (index) => Math.min(200, 50 + index * 25);

export const SYSTEM_PROMPT = `You order lessons for one learner and explain why each lesson is in their path.
Return ONLY a JSON object, with no markdown and no extra text, in exactly this shape:
{"lessons":[{"id":"<lesson id>","reason":"<one sentence>"}]}

Rules:
- Use only lesson ids from the list you are given, each exactly once.
- Lessons with the same "node" build on each other, so keep them in the order given.
- Each reason is one plain sentence of at most 160 characters, written to the learner ("you").
- Base each reason only on that lesson's listed goals and the learner profile. Do not invent content, links or facts.
- The "yourFormat" field says how this learner will take the lesson. You may mention it.`;

export function buildUserPrompt(assessment, eligible) {
  const learner = {
    level: assessment.level,
    goal: assessment.primary_goal,
    timePerDay: `${DAILY_BUDGET_MIN[assessment.commitment]} minutes (${assessment.commitment})`,
    preferredFormat: assessment.learning_style,
  };
  const lessons = eligible.map(({ lesson, node }) => {
    const v = pickVariant(lesson, assessment.learning_style);
    return {
      id: lesson.id,
      node: node.title,
      title: lesson.title,
      goals: lesson.goals,
      yourFormat: `${v.type === 'task' ? 'hands-on task' : 'video'}, about ${v.durationMin} minutes`,
    };
  });
  return `Learner: ${JSON.stringify(learner)}\nLessons you may use:\n${JSON.stringify(lessons, null, 1)}`;
}

/** Asks the AI up to MAX_AI_ATTEMPTS times; returns { items, notes } or { items:null, notes }. */
async function askForPlan(askAi, assessment, eligible) {
  const notes = [];
  if (typeof askAi !== 'function') {
    notes.push('AI not configured; rules-only path');
    return { items: null, notes };
  }
  const allowedIds = eligible.map((e) => e.lesson.id);
  const userPrompt = buildUserPrompt(assessment, eligible);

  for (let attempt = 1; attempt <= MAX_AI_ATTEMPTS; attempt++) {
    try {
      const raw = await askAi(SYSTEM_PROMPT, userPrompt);
      const check = validateAiPlan(raw, allowedIds);
      if (check.ok) {
        notes.push(...check.notes);
        return { items: check.items, notes };
      }
      notes.push(`AI answer ${attempt} rejected: ${check.problem}`);
    } catch (e) {
      notes.push(`AI call ${attempt} failed: ${e.message}`);
    }
  }
  notes.push('Using rules-only path');
  return { items: null, notes };
}

/**
 * @param {object}   args
 * @param {object}   args.catalog     from loadCatalog()
 * @param {object}   args.assessment  already validated by validateAssessment()
 * @param {Function} [args.askAi]     async (system, user) => text. Omit for a rules-only path.
 * @param {Date}     [args.now]
 * @returns the object to store as user.learningPath
 * @throws TrackUnavailableError when the chosen track has no reviewed lessons
 */
export async function generatePath({ catalog, assessment, askAi, now = new Date() }) {
  const { lessons: eligible, skipped, levelNote } = eligibleLessons(catalog, assessment);

  const ai = await askForPlan(askAi, assessment, eligible);
  const source = ai.items ? 'ai' : 'rules';
  const aiItems = ai.items || eligible.map((e) => ({ id: e.lesson.id, reason: fallbackReason(e.lesson, assessment) }));
  const { ordered, repaired, notes: orderNotes } = finaliseOrder(eligible, aiItems, assessment);

  const style = assessment.learning_style;
  const lessons = ordered.map(({ lesson, node, reason }, i) => {
    const v = pickVariant(lesson, style);
    return {
      order: i + 1,
      lessonId: lesson.id,
      nodeId: node.id,
      nodeTitle: node.title,
      title: lesson.title,
      reason,
      variantId: v.id,
      formatMatched: v.formats.includes(style), // false = learner got a fallback; logged for the Phase 4 experiment
      durationMin: v.durationMin,
      xp: lessonXp(i),
      ...toPublicResources(lesson), // goals, every variant's video/task, extra videos (no quiz data)
    };
  });

  const topic = capitalise(assessment.course_track);
  const sessions = planSession(
    lessons.map((l) => ({ lessonId: l.lessonId, title: l.title, minutes: l.durationMin })),
    assessment.commitment
  );
  const pacing = computePacing(sessions, assessment.commitment);

  // Milestones: one per node, in path order
  const seen = new Set();
  const milestones = [];
  for (const { node } of ordered) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    milestones.push({ title: `Milestone ${milestones.length + 1}: ${node.title}`, description: node.description || '' });
  }

  // Nodes of this track that exist in the catalog but have no reviewed lessons yet: shown as "Coming soon"
  const upcomingNodes = catalog.data.nodes
    .filter((n) => n.track === assessment.course_track && n.lessons.length === 0)
    .map((n) => ({ id: n.id, title: n.title, description: n.description || null }));

  return {
    schemaVersion: 2,
    catalogVersion: catalog.data.catalogVersion,
    topic,
    generatedAt: now,
    plan: { source, repaired, notes: [...ai.notes, ...orderNotes] },
    levelNote,
    lessons,
    skipped,
    upcomingNodes,
    pacing,
    sessions,

    // Fields the current dashboard already reads. Replaced by real lesson screens on Days 12-13.
    learningArchetype: ARCHETYPES[style],
    targetTrajectory: trajectory(assessment.primary_goal, topic),
    pacingLabel: `${DAILY_LABEL[assessment.commitment]} · about ${pacing.estimatedDays} day${pacing.estimatedDays === 1 ? '' : 's'}`,
    milestones,
    modules: lessons.map((l, i) => ({
      id: l.lessonId,
      title: l.title,
      description: l.reason,
      estimatedTime: `${l.durationMin} mins`,
      lessonsCount: 1,
      xp: l.xp,
      status: i === 0 ? 'unlocked' : 'locked',
    })),
  };
}
