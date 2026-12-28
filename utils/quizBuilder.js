// Builds a lesson quiz from the reviewed key points (Day 17). No network, no database in this file.
//
//   1. pick 3 key points that the learner's variant (video or task) really teaches
//   2. ask the AI to write one question per key point, using only that text
//   3. check the AI's answer (shape + every question maps to a picked key point); retry once
//   4. if the AI fails, use the reviewed fallback questions from the catalog instead
//   5. shuffle the options on the server, so answer positions never follow a pattern
//
// The saved quiz keeps the answers. toClientQuiz() is the only thing a browser ever receives.

import crypto from 'node:crypto';
import { bankKey } from './quizCache.js';

export const QUESTIONS_PER_QUIZ = 3;
export const QUIZ_TTL_MS = 2 * 60 * 60 * 1000; // a quiz can be answered for 2 hours
const MAX_AI_ATTEMPTS = 2; // first try + one retry

export class QuizError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'QuizError';
    this.code = code; // LESSON_NOT_FOUND | VARIANT_NOT_FOUND | NO_KEY_POINTS | NO_QUESTIONS
  }
}

export const secureRandom = () => crypto.randomInt(0, 1_000_000_000) / 1_000_000_000;

function shuffled(list, rng) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Key points this variant teaches, core ones first, `count` of them, back in lesson order. */
export function selectKeyPoints(lesson, variantId, count = QUESTIONS_PER_QUIZ, rng = secureRandom) {
  const covered = lesson.keyPoints.filter((kp) => kp.coveredBy.includes(variantId));
  const core = shuffled(covered.filter((kp) => kp.tier !== 'extra'), rng);
  const extra = shuffled(covered.filter((kp) => kp.tier === 'extra'), rng);
  const chosen = [...core, ...extra].slice(0, count);
  return lesson.keyPoints.filter((kp) => chosen.includes(kp)); // lesson order
}

export const QUIZ_SYSTEM_PROMPT = `You write multiple-choice quiz questions for a learner, one question for each key point you are given.
Return ONLY a JSON object, with no markdown and no extra text, in exactly this shape:
{"questions":[{"keyPoint":"<id of the key point>","question":"<text>","options":["<a>","<b>","<c>","<d>"],"answerIndex":0,"explanation":"<text>"}]}

Rules:
- Write exactly one question per key point, and use each key point id exactly once.
- Use ONLY what the key point says. Do not add facts, examples, numbers, names or tools that are not in it.
- Each question has exactly 4 options and exactly one correct option. "answerIndex" is the position (0 to 3) of the correct option.
- The wrong options must be plausible but clearly wrong for someone who understood the key point. Never use "all of the above" or "none of the above".
- Keep the question under 200 characters and each option under 120 characters.
- The explanation is one or two sentences that restate the key point.
- Do not mention "the key point", "the lesson" or "the video" in the question or options.`;

export function buildQuizPrompt(lesson, selected) {
  const points = selected.map((kp) => ({ id: kp.id, text: kp.text }));
  return `Lesson title: ${lesson.title}\nKey points:\n${JSON.stringify(points, null, 1)}`;
}

const isText = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;

/**
 * Checks the AI's answer. Every question must map to exactly one of the picked key points.
 * Returns { ok:true, questions:[...] } (in key point order) or { ok:false, problem }.
 */
export function validateAiQuiz(raw, selected) {
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return { ok: false, problem: 'not valid JSON' };
  }
  if (!parsed || !Array.isArray(parsed.questions)) return { ok: false, problem: 'missing "questions" array' };
  if (parsed.questions.length !== selected.length)
    return { ok: false, problem: `expected ${selected.length} questions, got ${parsed.questions.length}` };

  const allowed = new Set(selected.map((kp) => kp.id));
  const seen = new Set();
  const byPoint = new Map();

  for (const q of parsed.questions) {
    const kp = typeof q?.keyPoint === 'string' || typeof q?.keyPoint === 'number' ? String(q.keyPoint) : '';
    if (!allowed.has(kp)) return { ok: false, problem: `question maps to unknown key point "${String(q?.keyPoint).slice(0, 40)}"` };
    if (seen.has(kp)) return { ok: false, problem: `key point ${kp} used twice` };
    seen.add(kp);
    if (!isText(q.question, 10, 220)) return { ok: false, problem: `question for key point ${kp} has a bad length` };
    if (!Array.isArray(q.options) || q.options.length !== 4 || !q.options.every((o) => isText(o, 1, 140)))
      return { ok: false, problem: `key point ${kp} needs exactly 4 non-empty options` };
    const options = q.options.map((o) => o.trim());
    if (new Set(options.map((o) => o.toLowerCase())).size !== 4) return { ok: false, problem: `key point ${kp} has repeated options` };
    if (options.some((o) => /^(all|none) of the above$/i.test(o))) return { ok: false, problem: `key point ${kp} uses "all/none of the above"` };
    if (!Number.isInteger(q.answerIndex) || q.answerIndex < 0 || q.answerIndex > 3)
      return { ok: false, problem: `key point ${kp} has a bad answerIndex` };
    if (!isText(q.explanation, 5, 320)) return { ok: false, problem: `key point ${kp} has a bad explanation` };
    byPoint.set(kp, { keyPoint: kp, question: q.question.trim(), options, answerIndex: q.answerIndex, explanation: q.explanation.trim() });
  }
  return { ok: true, questions: selected.map((kp) => byPoint.get(kp.id)) };
}

/** Reviewed questions from the catalog, one per picked key point (random if there are several). */
export function pickFallbackQuestions(variant, selected, rng = secureRandom) {
  const pool = variant.quizPool?.fallbackQuestions || [];
  const out = [];
  for (const kp of selected) {
    const options = pool.filter((q) => q.keyPoint === kp.id);
    if (options.length === 0) continue;
    const q = options[Math.floor(rng() * options.length)];
    out.push({
      keyPoint: kp.id,
      question: q.question,
      options: [...q.options],
      answerIndex: q.answerIndex,
      explanation: q.explanation,
      sourceQuestionId: q.id,
      evidence: q.evidence,
    });
  }
  return out;
}

/** Shuffles the options and moves answerIndex with the correct option. */
export function shuffleOptions(q, rng = secureRandom) {
  const order = shuffled(q.options.map((_, i) => i), rng);
  return { ...q, options: order.map((i) => q.options[i]), answerIndex: order.indexOf(q.answerIndex) };
}

/**
 * @returns the quiz to store on the user (answers included): { quizId, lessonId, variantId, source, ... }
 * @throws QuizError when the lesson or variant does not exist, or nothing can be asked
 */
export async function generateQuiz({ catalog, lessonId, variantId, askAi, bank = null, rng = secureRandom, now = new Date() }) {
  const lesson = catalog.getLesson(lessonId);
  if (!lesson) throw new QuizError('LESSON_NOT_FOUND', 'That lesson is not in the catalog.');
  const variant = lesson.variants.find((v) => v.id === variantId);
  if (!variant) throw new QuizError('VARIANT_NOT_FOUND', 'That lesson has no such format.');

  const selected = selectKeyPoints(lesson, variantId, QUESTIONS_PER_QUIZ, rng);
  if (selected.length === 0) throw new QuizError('NO_KEY_POINTS', 'This lesson has no key points to ask about.');

  const notes = [];
  const bySelected = new Map(); // key point id -> question (before the options are shuffled)
  let usedCatalog = false;

  // 1. Key points whose bank is full are answered from the bank: no AI call for them (Day 24)
  const missing = [];
  for (const kp of selected) {
    const stored = bank ? bank.pick(bankKey(lessonId, variantId, kp), rng) : null;
    if (stored) bySelected.set(kp.id, stored);
    else missing.push(kp);
  }
  const reusedFromBank = bySelected.size; // questions that cost no AI call

  // 2. Ask the AI only for the rest; validated answers also go into the bank
  if (missing.length > 0) {
    let aiQuestions = null;
    if (typeof askAi === 'function') {
      const userPrompt = buildQuizPrompt(lesson, missing);
      for (let attempt = 1; attempt <= MAX_AI_ATTEMPTS && !aiQuestions; attempt++) {
        try {
          const check = validateAiQuiz(await askAi(QUIZ_SYSTEM_PROMPT, userPrompt), missing);
          if (check.ok) aiQuestions = check.questions;
          else notes.push(`AI quiz ${attempt} rejected: ${check.problem}`);
        } catch (e) {
          notes.push(`AI call ${attempt} failed: ${e.message}`);
        }
      }
      if (!aiQuestions) notes.push('Using reviewed catalog questions');
    } else {
      notes.push('AI not configured; reviewed catalog questions');
    }

    const wrote = aiQuestions || pickFallbackQuestions(variant, missing, rng);
    if (aiQuestions && bank) {
      for (const q of aiQuestions) {
        const kp = missing.find((k) => k.id === q.keyPoint);
        if (kp) bank.add(bankKey(lessonId, variantId, kp), q);
      }
    }
    if (!aiQuestions) usedCatalog = true;
    for (const q of wrote) bySelected.set(q.keyPoint, q);
  }

  // 3. Back into key point order
  const questions = selected.map((kp) => bySelected.get(kp.id)).filter(Boolean);
  if (questions.length === 0) throw new QuizError('NO_QUESTIONS', 'No questions are available for this lesson yet.');
  const source = usedCatalog ? 'catalog' : 'ai'; // 'ai' = written by the AI from key points (now or earlier); 'catalog' = at least one reviewed question

  return {
    quizId: crypto.randomUUID(),
    lessonId,
    variantId,
    reusedFromBank,
    source, // 'ai' = written by the AI from key points; 'catalog' = reviewed questions
    notes,
    createdAt: now,
    expiresAt: new Date(now.getTime() + QUIZ_TTL_MS),
    questions: questions.map((q, i) => ({ id: `q${i + 1}`, ...shuffleOptions(q, rng) })),
  };
}

/** What the browser may see: no answers, no explanations, no review notes. */
export function toClientQuiz(pending) {
  return {
    quizId: pending.quizId,
    lessonId: pending.lessonId,
    variantId: pending.variantId,
    source: pending.source,
    expiresAt: pending.expiresAt,
    questions: pending.questions.map((q) => ({ id: q.id, keyPoint: q.keyPoint, question: q.question, options: q.options })),
  };
}