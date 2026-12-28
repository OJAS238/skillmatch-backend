// In-memory bank of AI-written quiz questions (Day 24).
//
// Why: every quiz used to cost one AI call, even when another learner (or the same learner on a
// retry) had already been asked about the same key point. Now each key point keeps up to
// MAX_PER_POINT different validated questions. Once a key point has that many, new quizzes pick
// one at random from the bank and make no AI call for it, so retries still get fresh questions.
//
// Rules:
//   - only questions that passed validateAiQuiz() are stored (answers included, never sent to a browser)
//   - the key includes a hash of the key point text, so editing the catalog drops the old questions
//   - entries expire after TTL_MS and the bank has a size cap; a restart empties it (one server, so fine)

import crypto from 'node:crypto';

export const MAX_PER_POINT = 3;
export const TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_POINTS = 500;

const textHash = (text) => crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 10);

/** Key for one key point of one variant of one lesson. */
export function bankKey(lessonId, variantId, keyPoint) {
  return `${lessonId}|${variantId}|${keyPoint.id}|${textHash(keyPoint.text)}`;
}

export function createQuizBank({ maxPerPoint = MAX_PER_POINT, ttlMs = TTL_MS, maxPoints = MAX_POINTS, now = () => Date.now() } = {}) {
  const points = new Map(); // key -> [{ question, savedAt }]

  const live = (key) => {
    const list = points.get(key);
    if (!list) return [];
    const fresh = list.filter((e) => now() - e.savedAt < ttlMs);
    if (fresh.length === 0) points.delete(key);
    else if (fresh.length !== list.length) points.set(key, fresh);
    return fresh;
  };

  return {
    /** A stored question for this key point, or null while the bank is not full yet. */
    pick(key, rng = Math.random) {
      const list = live(key);
      if (list.length < maxPerPoint) return null;
      const entry = list[Math.floor(rng() * list.length)];
      return structuredClone(entry.question);
    },

    /** Stores a validated question. Duplicates and overflow are ignored. Returns true if it was stored. */
    add(key, question) {
      const list = live(key);
      if (list.length >= maxPerPoint) return false;
      const same = (q) => q.question.trim().toLowerCase() === question.question.trim().toLowerCase();
      if (list.some((e) => same(e.question))) return false;
      if (!points.has(key) && points.size >= maxPoints) {
        points.delete(points.keys().next().value); // drop the oldest key point
      }
      points.set(key, [...list, { question: structuredClone(question), savedAt: now() }]);
      return true;
    },

    size: (key) => live(key).length,
    clear: () => points.clear(),
  };
}

// The bank the routes share
export const quizBank = createQuizBank();