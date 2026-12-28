import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../catalog/catalogLoader.js';
import { generateQuiz, selectKeyPoints } from '../utils/quizBuilder.js';
import { createQuizBank, bankKey, MAX_PER_POINT } from '../utils/quizCache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const catalog = loadCatalog({ data: JSON.parse(fs.readFileSync(path.join(__dirname, '../catalog/catalog.json'), 'utf8')), quiet: true });
const seeded = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const lesson = catalog.getLesson('frontend-1-1');

// A fake AI that writes a different, valid question every call
function countingAi() {
  const fn = async (_s, user) => {
    fn.calls++;
    const kps = JSON.parse(user.slice(user.indexOf('[')));
    return JSON.stringify({ questions: kps.map((kp) => ({
      keyPoint: kp.id,
      question: `Version ${fn.calls}: which statement matches key point ${kp.id}?`,
      options: [`Right ${kp.id}`, `Wrong A ${kp.id}`, `Wrong B ${kp.id}`, `Wrong C ${kp.id}`],
      answerIndex: 0,
      explanation: `Key point ${kp.id} says this.`,
    })) });
  };
  fn.calls = 0;
  return fn;
}
const q = (text) => ({ keyPoint: '1', question: text, options: ['a', 'b', 'c', 'd'], answerIndex: 0, explanation: 'because' });
const run = (askAi, bank, rng = () => 0) => generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'video', askAi, bank, rng });

test('bank: not ready until it holds MAX_PER_POINT questions, then picks one', () => {
  const bank = createQuizBank();
  for (let i = 1; i < MAX_PER_POINT; i++) { assert.ok(bank.add('k', q(`question number ${i}`))); assert.strictEqual(bank.pick('k'), null); }
  assert.ok(bank.add('k', q('the last question')));
  assert.ok(bank.pick('k'));
  assert.strictEqual(bank.add('k', q('one too many')), false); // full
});

test('bank: duplicates are ignored, expired questions disappear, the size is capped', () => {
  let t = 0;
  const bank = createQuizBank({ ttlMs: 1000, maxPoints: 2, now: () => t });
  assert.ok(bank.add('k', q('Same question here')));
  assert.strictEqual(bank.add('k', q('  same QUESTION here ')), false);
  t = 2000;
  assert.strictEqual(bank.size('k'), 0);
  bank.add('a', q('question a')); bank.add('b', q('question b')); bank.add('c', q('question c'));
  assert.strictEqual(bank.size('a'), 0); // oldest key point dropped
  assert.strictEqual(bank.size('c'), 1);
});

test('bank: a stored question is a copy, so callers cannot change it', () => {
  const bank = createQuizBank({ maxPerPoint: 1 });
  const original = q('copy test question');
  bank.add('k', original);
  original.options[0] = 'changed';
  const got = bank.pick('k');
  assert.strictEqual(got.options[0], 'a');
  got.options[0] = 'changed again';
  assert.strictEqual(bank.pick('k').options[0], 'a');
});

test('bank key changes when the key point text changes, so edited lessons start fresh', () => {
  const kp = lesson.keyPoints[0];
  assert.notStrictEqual(bankKey('l', 'video', kp), bankKey('l', 'video', { ...kp, text: kp.text + ' (edited)' }));
  assert.notStrictEqual(bankKey('l', 'video', kp), bankKey('l', 'task', kp));
});

test('quiz: the AI is called until each key point has a full bank, then not at all', async () => {
  const bank = createQuizBank();
  const ai = countingAi();
  for (let i = 0; i < MAX_PER_POINT; i++) await run(ai, bank); // same rng -> same 3 key points every time
  assert.strictEqual(ai.calls, MAX_PER_POINT);

  const reused = await run(ai, bank);
  assert.strictEqual(ai.calls, MAX_PER_POINT, 'a full bank costs no AI call');
  assert.strictEqual(reused.reusedFromBank, 3);
  assert.strictEqual(reused.source, 'ai');
  assert.strictEqual(reused.questions.length, 3);
  reused.questions.forEach((x) => assert.ok(/Version \d/.test(x.question)));
});

test('quiz: retries still get different questions from the bank', async () => {
  const bank = createQuizBank();
  const ai = countingAi();
  for (let i = 0; i < MAX_PER_POINT; i++) await run(ai, bank);
  const seen = new Set();
  for (let s = 1; s <= 20; s++) seen.add((await run(ai, bank, seeded(s))).questions[0].question);
  assert.ok(seen.size > 1, 'the bank should not always return the same question');
});

test('quiz: only the key points missing from the bank are sent to the AI', async () => {
  const bank = createQuizBank();
  const seedAi = countingAi();
  for (let i = 0; i < MAX_PER_POINT; i++) await run(seedAi, bank); // fill the bank for one set of key points
  const filled = selectKeyPoints(lesson, 'video', 3, () => 0).map((k) => k.id);

  const prompts = [];
  const spy = async (_s, user) => { prompts.push(user); return countingAi()(_s, user); };
  const quiz = await run(spy, bank, seeded(11)); // a different pick: some points are new
  const asked = prompts.length ? JSON.parse(prompts[0].slice(prompts[0].indexOf('['))).map((k) => k.id) : [];
  asked.forEach((id) => assert.ok(!filled.includes(id), `key point ${id} was already banked`));
  assert.strictEqual(quiz.questions.length, 3);
});

test('quiz: a failing AI stores nothing in the bank and still falls back to reviewed questions', async () => {
  const bank = createQuizBank();
  const quiz = await run(async () => { throw new Error('Groq timed out'); }, bank);
  assert.strictEqual(quiz.source, 'catalog');
  assert.ok(quiz.questions.length > 0);
  for (const kp of selectKeyPoints(lesson, 'video', 3, () => 0)) assert.strictEqual(bank.size(bankKey('frontend-1-1', 'video', kp)), 0);
});

test('quiz: a rejected AI answer (wrong shape) is not stored', async () => {
  const bank = createQuizBank();
  await run(async () => '{"questions":[]}', bank);
  for (const kp of selectKeyPoints(lesson, 'video', 3, () => 0)) assert.strictEqual(bank.size(bankKey('frontend-1-1', 'video', kp)), 0);
});

test('quiz: banks are separate per format', async () => {
  const bank = createQuizBank();
  const ai = countingAi();
  for (let i = 0; i < MAX_PER_POINT; i++) await run(ai, bank);
  const before = ai.calls;
  await generateQuiz({ catalog, lessonId: 'frontend-1-1', variantId: 'task', askAi: ai, bank, rng: () => 0 });
  assert.ok(ai.calls > before, 'task questions must not come from the video bank');
});