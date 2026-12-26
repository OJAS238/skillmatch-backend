import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../catalog/catalogLoader.js';
import {
  QuizError, generateQuiz, selectKeyPoints, validateAiQuiz, pickFallbackQuestions,
  shuffleOptions, toClientQuiz, QUIZ_TTL_MS,
} from '../utils/quizBuilder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const catalog = loadCatalog({ data: JSON.parse(fs.readFileSync(path.join(__dirname, '../catalog/catalog.json'), 'utf8')), quiet: true });

// a repeatable "random" so tests do not depend on luck
const seeded = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

// A fake AI that writes one valid question per key point it is shown
function goodAi(overrides = (q) => q) {
  const fn = async (_system, user) => {
    fn.calls++;
    const kps = JSON.parse(user.slice(user.indexOf('[')));
    return JSON.stringify({ questions: kps.map((kp) => overrides({
      keyPoint: kp.id,
      question: `Which statement matches key point ${kp.id}?`,
      options: [`Right answer ${kp.id}`, `Wrong A ${kp.id}`, `Wrong B ${kp.id}`, `Wrong C ${kp.id}`],
      answerIndex: 0,
      explanation: `Key point ${kp.id} says this.`,
    })) });
  };
  fn.calls = 0;
  return fn;
}
const lesson1 = catalog.getLesson('frontend-1-1');
const kpsFor = (variantId) => lesson1.keyPoints.filter((k) => k.coveredBy.includes(variantId));

test('only key points the chosen variant teaches are picked, three of them, in lesson order', () => {
  for (const variantId of ['video', 'task']) {
    const covered = new Set(kpsFor(variantId).map((k) => k.id));
    for (let s = 1; s <= 30; s++) {
      const picked = selectKeyPoints(lesson1, variantId, 3, seeded(s));
      assert.strictEqual(picked.length, 3);
      picked.forEach((k) => assert.ok(covered.has(k.id), `${k.id} is not covered by ${variantId}`));
      const order = picked.map((k) => lesson1.keyPoints.indexOf(k));
      assert.deepStrictEqual(order, [...order].sort((a, b) => a - b));
    }
  }
});

test('different tries pick different key points (fresh quizzes)', () => {
  const sets = new Set();
  for (let s = 1; s <= 20; s++) sets.add(selectKeyPoints(lesson1, 'video', 3, seeded(s)).map((k) => k.id).join());
  assert.ok(sets.size > 3);
});

test('a good AI quiz is accepted: source ai, one question per picked key point', async () => {
  const ai = goodAi();
  const quiz = await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'video', askAi: ai, rng: seeded(3) });
  assert.strictEqual(quiz.source, 'ai');
  assert.strictEqual(quiz.questions.length, 3);
  assert.strictEqual(ai.calls, 1);
  const covered = new Set(kpsFor('video').map((k) => k.id));
  quiz.questions.forEach((q) => assert.ok(covered.has(q.keyPoint)));
  assert.strictEqual(new Set(quiz.questions.map((q) => q.keyPoint)).size, 3);
});

test('shuffling keeps the correct option correct', async () => {
  const quiz = await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'video', askAi: goodAi(), rng: seeded(9) });
  quiz.questions.forEach((q) => assert.match(q.options[q.answerIndex], /^Right answer/));
  const positions = new Set();
  const rng = seeded(12345); // one random stream, many shuffles
  for (let i = 0; i < 200; i++) {
    const r = shuffleOptions({ options: ['a', 'b', 'c', 'd'], answerIndex: 0 }, rng);
    assert.strictEqual(r.options[r.answerIndex], 'a');
    positions.add(r.answerIndex);
  }
  assert.strictEqual(positions.size, 4); // the right answer lands in every position
});

const BAD = {
  'unknown key point': (q) => ({ ...q, keyPoint: 'not-a-point' }),
  'a key point outside the three picked': (q) => ({ ...q, keyPoint: '999' }),
  'only 3 options': (q) => ({ ...q, options: q.options.slice(0, 3) }),
  'repeated options': (q) => ({ ...q, options: ['x', 'X', 'y', 'z'] }),
  'answerIndex out of range': (q) => ({ ...q, answerIndex: 4 }),
  'answerIndex as text': (q) => ({ ...q, answerIndex: '0' }),
  'all of the above': (q) => ({ ...q, options: [q.options[0], q.options[1], q.options[2], 'All of the above'] }),
  'empty question': (q) => ({ ...q, question: '  ' }),
  'missing explanation': (q) => ({ ...q, explanation: '' }),
};
for (const [name, mutate] of Object.entries(BAD)) {
  test(`an AI answer with ${name} is rejected, retried once, then reviewed questions are used`, async () => {
    const ai = goodAi(mutate);
    const quiz = await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'video', askAi: ai, rng: seeded(5) });
    assert.strictEqual(ai.calls, 2);
    assert.strictEqual(quiz.source, 'catalog');
    assert.strictEqual(quiz.questions.length, 3);
    assert.match(quiz.notes.join(' '), /rejected/);
    quiz.questions.forEach((q) => assert.ok(q.sourceQuestionId));
  });
}

test('wrong number of questions, duplicates and non-JSON are rejected', () => {
  const sel = selectKeyPoints(lesson1, 'video', 3, seeded(2));
  const q = (id) => ({ keyPoint: id, question: 'A long enough question?', options: ['a', 'b', 'c', 'd'], answerIndex: 1, explanation: 'Because of it.' });
  assert.strictEqual(validateAiQuiz({ questions: [q(sel[0].id)] }, sel).ok, false);
  assert.strictEqual(validateAiQuiz({ questions: [q(sel[0].id), q(sel[0].id), q(sel[1].id)] }, sel).ok, false);
  assert.strictEqual(validateAiQuiz('```json nope', sel).ok, false);
  assert.strictEqual(validateAiQuiz({}, sel).ok, false);
  assert.strictEqual(validateAiQuiz({ questions: sel.map((k) => q(k.id)) }, sel).ok, true);
  // key point ids may arrive as numbers
  assert.strictEqual(validateAiQuiz({ questions: sel.map((k) => ({ ...q(k.id), keyPoint: Number(k.id) })) }, sel).ok, true);
});

test('a rescued retry: first answer bad, second good -> source ai', async () => {
  let n = 0;
  const inner = goodAi();
  const ai = async (s, u) => (++n === 1 ? 'not json' : inner(s, u));
  const quiz = await generateQuiz({ catalog, lessonId: 'frontend-1-2', variantId: 'task', askAi: ai, rng: seeded(4) });
  assert.strictEqual(quiz.source, 'ai');
  assert.strictEqual(n, 2);
});

test('an AI error (timeout, 429) falls back to reviewed questions', async () => {
  const quiz = await generateQuiz({ catalog, lessonId: 'frontend-1-3', variantId: 'video', askAi: async () => { throw new Error('Groq timed out'); }, rng: seeded(6) });
  assert.strictEqual(quiz.source, 'catalog');
  assert.strictEqual(quiz.questions.length, 3);
});

test('no AI configured: reviewed questions, and each one maps to a key point its variant teaches', async () => {
  for (const lessonId of ['frontend-1-1', 'frontend-1-2', 'frontend-1-3']) {
    const lesson = catalog.getLesson(lessonId);
    for (const variant of lesson.variants) {
      for (let s = 1; s <= 10; s++) {
        const quiz = await generateQuiz({ catalog, lessonId, variantId: variant.id, askAi: null, rng: seeded(s) });
        assert.strictEqual(quiz.source, 'catalog');
        assert.strictEqual(quiz.questions.length, 3, `${lessonId}/${variant.id}`);
        quiz.questions.forEach((q) => {
          const kp = lesson.keyPoints.find((k) => k.id === q.keyPoint);
          assert.ok(kp && kp.coveredBy.includes(variant.id), `${lessonId}/${variant.id}: ${q.keyPoint} not taught here`);
          assert.ok(q.answerIndex >= 0 && q.answerIndex < q.options.length);
        });
      }
    }
  }
});

test('the browser copy has no answers, explanations, evidence or notes', async () => {
  const quiz = await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'task', askAi: null, rng: seeded(8) });
  const text = JSON.stringify(toClientQuiz(quiz));
  for (const banned of ['answerIndex', 'explanation', 'evidence', 'sourceQuestionId', 'notes', 'startSec']) {
    assert.ok(!text.includes(banned), `client quiz leaks "${banned}"`);
  }
  const client = toClientQuiz(quiz);
  assert.deepStrictEqual(Object.keys(client).sort(), ['expiresAt', 'lessonId', 'questions', 'quizId', 'source', 'variantId']);
  client.questions.forEach((q) => assert.deepStrictEqual(Object.keys(q).sort(), ['id', 'keyPoint', 'options', 'question']));
});

test('quiz has an id and expires after two hours', async () => {
  const now = new Date('2026-12-25T10:00:00Z');
  const a = await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'video', askAi: null, now });
  const b = await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'video', askAi: null, now });
  assert.notStrictEqual(a.quizId, b.quizId);
  assert.strictEqual(a.expiresAt.getTime() - now.getTime(), QUIZ_TTL_MS);
});

test('unknown lesson or format is refused', async () => {
  await assert.rejects(generateQuiz({ catalog, lessonId: 'nope', variantId: 'video', askAi: null }), (e) => e instanceof QuizError && e.code === 'LESSON_NOT_FOUND');
  await assert.rejects(generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'hologram', askAi: null }), (e) => e instanceof QuizError && e.code === 'VARIANT_NOT_FOUND');
});

test('fewer than three question sources still gives a smaller quiz instead of failing', () => {
  const variant = { quizPool: { fallbackQuestions: lesson1.variants[0].quizPool.fallbackQuestions.slice(0, 2) } };
  const sel = lesson1.keyPoints.filter((k) => variant.quizPool.fallbackQuestions.some((q) => q.keyPoint === k.id)).slice(0, 2);
  const extra = lesson1.keyPoints.find((k) => !sel.includes(k));
  assert.strictEqual(pickFallbackQuestions(variant, [...sel, extra], seeded(1)).length, 2);
});

test('generating a quiz does not change the catalog', async () => {
  const before = JSON.stringify(catalog.data);
  await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'video', askAi: goodAi(), rng: seeded(2) });
  assert.strictEqual(JSON.stringify(catalog.data), before);
});