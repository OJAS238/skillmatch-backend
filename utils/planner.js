// Pure planning rules for SkillMatch (Day 10). No network, no database.
// The catalog decides WHAT can be taught; these rules decide which lessons a learner gets;
// the AI only orders them and explains why (see pathGenerator.js).

export const LEVEL_RANK = { beginner: 0, intermediate: 1, advanced: 2 };

// Time rules, matching the assessment labels (Casual 15m / Focused 45m / Hyper Focus 2h+).
// budget = minutes per day; maxLessons = most lessons in one day.
export const SESSION_RULES = {
  casual: { budget: 15, maxLessons: 1 },
  focused: { budget: 45, maxLessons: 3 },
  intense: { budget: 120, maxLessons: 6 },
};
export const DAILY_BUDGET_MIN = Object.fromEntries(Object.entries(SESSION_RULES).map(([k, r]) => [k, r.budget]));

export class TrackUnavailableError extends Error {
  constructor(track) {
    super(`The "${track}" track has no reviewed lessons yet.`);
    this.name = 'TrackUnavailableError';
    this.track = track;
  }
}

/**
 * Which variant a learner gets for a lesson: one that lists their format,
 * else the lesson's declared fallback, else the first variant. (Day 11 extends this with resources.)
 */
export function pickVariant(lesson, style) {
  const direct = lesson.variants.find((v) => v.formats.includes(style));
  if (direct) return direct;
  const fallbackId = lesson.formatFallbacks?.[style];
  return lesson.variants.find((v) => v.id === fallbackId) || lesson.variants[0];
}

/**
 * Level rule: a lesson is skipped when it is aimed below the learner's level.
 * If that would skip everything, keep the track's last lesson as a refresher and say why,
 * so a path is never empty.
 */
export function eligibleLessons(catalog, assessment) {
  const nodes = catalog.data.nodes.filter(
    (n) => n.track === assessment.course_track && n.status === 'available' && n.lessons.length > 0
  );
  const all = nodes.flatMap((n) => n.lessons.map((l) => ({ lesson: l, node: n })));
  if (all.length === 0) throw new TrackUnavailableError(assessment.course_track);

  const learnerRank = LEVEL_RANK[assessment.level];
  let kept = all.filter(({ lesson }) => LEVEL_RANK[lesson.targetLevel] >= learnerRank);
  const skipped = all
    .filter(({ lesson }) => LEVEL_RANK[lesson.targetLevel] < learnerRank)
    .map(({ lesson }) => ({
      lessonId: lesson.id,
      title: lesson.title,
      reason: `Skipped: aimed at ${lesson.targetLevel} learners, and you chose ${assessment.level}.`,
    }));

  let levelNote = null;
  if (kept.length === 0) {
    const last = all[all.length - 1];
    kept = [last];
    skipped.pop(); // the refresher is kept, so it is not "skipped"
    levelNote = `We have no ${assessment.level}-level lessons in this track yet, so we kept one refresher lesson.`;
  }
  return { lessons: kept, skipped, levelNote };
}

/**
 * Splits the ordered lessons into days from the time answer. Time shapes the session, never the video choice.
 *  - a day holds whole lessons while they fit the daily budget and the lesson limit
 *  - a lesson longer than the budget is split into equal parts, one part per day
 * items: [{ lessonId, title, minutes }]  ->  [{ day, minutes, items:[{ lessonId, title, minutes, part, ofParts }] }]
 */
export function planSession(items, commitment) {
  const { budget, maxLessons } = SESSION_RULES[commitment];
  const days = [];
  let current = null;
  const flush = () => {
    if (current && current.items.length) days.push(current);
    current = null;
  };

  for (const it of items) {
    if (it.minutes > budget) {
      flush();
      const parts = Math.ceil(it.minutes / budget);
      const base = Math.floor(it.minutes / parts);
      const extra = it.minutes % parts; // the first parts are one minute longer
      for (let p = 1; p <= parts; p++) {
        const m = base + (p <= extra ? 1 : 0);
        days.push({ minutes: m, items: [{ lessonId: it.lessonId, title: it.title, minutes: m, part: p, ofParts: parts }] });
      }
      continue;
    }
    if (current && (current.items.length >= maxLessons || current.minutes + it.minutes > budget)) flush();
    if (!current) current = { minutes: 0, items: [] };
    current.items.push({ lessonId: it.lessonId, title: it.title, minutes: it.minutes, part: 1, ofParts: 1 });
    current.minutes += it.minutes;
  }
  flush();
  return days.map((d, i) => ({ day: i + 1, ...d }));
}

/** Totals for the path, built from the day plan. */
export function computePacing(sessions, commitment) {
  return {
    commitment,
    dailyBudgetMin: SESSION_RULES[commitment].budget,
    estimatedMinutes: sessions.reduce((sum, d) => sum + d.minutes, 0),
    estimatedDays: sessions.length,
  };
}

/** Text of the reason used when the AI is unavailable or its answer was rejected. */
export function fallbackReason(lesson, assessment) {
  const goal = lesson.goals?.[0] ? ` Goal: ${lesson.goals[0]}.` : '';
  return `Next in your ${assessment.course_track} path.${goal}`.slice(0, 200);
}

/**
 * Checks the AI's answer. Unknown ids reject the whole answer (the model invented something).
 * Duplicates are ignored. Missing lessons are fine here: finaliseOrder() adds them back.
 * Returns { ok:true, items:[{id, reason}], notes:[] } or { ok:false, problem }.
 */
export function validateAiPlan(raw, allowedIds) {
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return { ok: false, problem: 'not valid JSON' };
  }
  if (!parsed || !Array.isArray(parsed.lessons) || parsed.lessons.length === 0)
    return { ok: false, problem: 'missing a non-empty "lessons" array' };

  const allowed = new Set(allowedIds);
  const seen = new Set();
  const items = [];
  const notes = [];
  for (const entry of parsed.lessons) {
    const id = entry && typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!allowed.has(id)) return { ok: false, problem: `unknown lesson id "${String(entry?.id).slice(0, 60)}"` };
    if (seen.has(id)) { notes.push(`duplicate id ${id} ignored`); continue; }
    const reason = typeof entry.reason === 'string' ? entry.reason.replace(/\s+/g, ' ').trim() : '';
    if (!reason) return { ok: false, problem: `lesson "${id}" has no reason` };
    seen.add(id);
    items.push({ id, reason: reason.length > 200 ? reason.slice(0, 197) + '...' : reason });
  }
  return { ok: true, items, notes };
}

/**
 * Turns the AI's items into the final ordered list:
 *  - lessons the AI left out are added back in catalog order (the AI cannot drop a lesson)
 *  - inside one node the catalog order always wins (lessons build on each other);
 *    the AI only decides which node's lessons come first
 * Returns { ordered:[{lesson,node,reason}], repaired:boolean, notes:[] }.
 */
export function finaliseOrder(eligible, aiItems, assessment) {
  const byId = new Map(eligible.map((e) => [e.lesson.id, e]));
  const catalogIndex = new Map(eligible.map((e, i) => [e.lesson.id, i]));
  const notes = [];

  const reasons = new Map(aiItems.map((i) => [i.id, i.reason]));
  const ids = aiItems.map((i) => i.id);
  for (const e of eligible) {
    if (!reasons.has(e.lesson.id)) {
      ids.push(e.lesson.id);
      reasons.set(e.lesson.id, fallbackReason(e.lesson, assessment));
      notes.push(`AI left out ${e.lesson.id}; added back`);
    }
  }

  // Re-impose catalog order inside each node, keeping the slots the AI chose for that node.
  const slotsByNode = new Map();
  ids.forEach((id, pos) => {
    const nodeId = byId.get(id).node.id;
    if (!slotsByNode.has(nodeId)) slotsByNode.set(nodeId, []);
    slotsByNode.get(nodeId).push(pos);
  });
  const finalIds = new Array(ids.length);
  for (const [nodeId, slots] of slotsByNode) {
    const nodeIds = ids
      .filter((id) => byId.get(id).node.id === nodeId)
      .sort((a, b) => catalogIndex.get(a) - catalogIndex.get(b));
    slots.forEach((pos, i) => { finalIds[pos] = nodeIds[i]; });
  }
  const repaired = finalIds.some((id, i) => id !== ids[i]);
  if (repaired) notes.push('AI order changed lessons inside a node; catalog order restored');

  return {
    ordered: finalIds.map((id) => ({ ...byId.get(id), reason: reasons.get(id) })),
    repaired,
    notes,
  };
}
