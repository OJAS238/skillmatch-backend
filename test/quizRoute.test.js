// The real Express route and the real quiz builder, with the database calls replaced.
import test from 'node:test';
import assert from 'node:assert';
import express from 'express';
import User from '../models/User.js';
import quizRoutes from '../routes/quiz.js';

delete process.env.GROQ_API_KEY; // reviewed questions are used; the AI path is tested in quiz.test.js

const USER = '64b7f0f2a1b2c3d4e5f60718';
let stored = null; // what the route saved as pendingQuiz
let learningPath = { lessons: [{ lessonId: 'frontend-1-1', variantId: 'video' }, { lessonId: 'frontend-1-2', variantId: 'video' }] };
let userExists = true;

User.findById = () => ({ select: () => ({ lean: async () => (userExists ? { learningPath } : null) }) });
User.findByIdAndUpdate = async (id, update) => { stored = { id, ...update }; return {}; };

const app = express();
app.use(express.json());
app.use('/api/quiz', quizRoutes);
const server = app.listen(0);
const url = `http://127.0.0.1:${server.address().port}/api/quiz/lesson/quiz`;
test.after(() => server.close());
const post = (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('valid request -> 3 questions, answers stay on the server and are stored as pendingQuiz', async () => {
  stored = null;
  const r = await post({ userId: USER, lessonId: 'frontend-1-1' });
  const body = await r.json();
  assert.strictEqual(r.status, 200);
  assert.strictEqual(body.success, true);
  assert.strictEqual(body.quiz.questions.length, 3);
  assert.strictEqual(body.quiz.variantId, 'video');                      // taken from the learner's path
  const text = JSON.stringify(body);
  for (const banned of ['answerIndex', 'explanation', 'evidence', 'sourceQuestionId']) assert.ok(!text.includes(banned), `response leaks ${banned}`);

  // stored copy has the answers and matches what the browser saw
  assert.strictEqual(stored.id, USER);
  const pq = stored.pendingQuiz;
  assert.strictEqual(pq.quizId, body.quiz.quizId);
  assert.strictEqual(pq.questions.length, 3);
  pq.questions.forEach((q, i) => {
    assert.ok(Number.isInteger(q.answerIndex) && q.explanation);
    assert.deepStrictEqual(q.options, body.quiz.questions[i].options);
    assert.strictEqual(q.keyPoint, body.quiz.questions[i].keyPoint);
  });
});

test('a second request builds a different quiz id (retry gives a new quiz)', async () => {
  const a = await (await post({ userId: USER, lessonId: 'frontend-1-1' })).json();
  const b = await (await post({ userId: USER, lessonId: 'frontend-1-1' })).json();
  assert.notStrictEqual(a.quiz.quizId, b.quiz.quizId);
});

test('the learner can choose the other format of a lesson in their path', async () => {
  const r = await post({ userId: USER, lessonId: 'frontend-1-2', variantId: 'task' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).quiz.variantId, 'task');
});

test('bad input -> 400', async () => {
  for (const body of [
    { userId: 'nope', lessonId: 'frontend-1-1' },
    { userId: USER },
    { userId: USER, lessonId: 12 },
    { userId: USER, lessonId: 'x'.repeat(200) },
    { userId: USER, lessonId: 'frontend-1-1', variantId: { $ne: 1 } },
    { userId: { $ne: null }, lessonId: 'frontend-1-1' },
  ]) {
    assert.strictEqual((await post(body)).status, 400, JSON.stringify(body));
  }
});

test('unknown format of a real lesson -> 400, nothing stored', async () => {
  stored = null;
  const r = await post({ userId: USER, lessonId: 'frontend-1-1', variantId: 'hologram' });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(stored, null);
});

test('a lesson that is not in this learner\'s path -> 404, nothing stored', async () => {
  stored = null;
  const r = await post({ userId: USER, lessonId: 'frontend-1-3' });
  assert.strictEqual(r.status, 404);
  assert.strictEqual(stored, null);
});

test('a learner with no saved path -> 404', async () => {
  const keep = learningPath; learningPath = null;
  assert.strictEqual((await post({ userId: USER, lessonId: 'frontend-1-1' })).status, 404);
  learningPath = keep;
});

test('unknown user -> 404', async () => {
  userExists = false;
  assert.strictEqual((await post({ userId: USER, lessonId: 'frontend-1-1' })).status, 404);
  userExists = true;
});

test('the old route that let the AI invent lesson text is gone', async () => {
  const r = await fetch(url.replace('/lesson/quiz', '/lesson'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ moduleTitle: 'x' }) });
  assert.strictEqual(r.status, 404);
});

test('the User model never puts pendingQuiz or answers into JSON', () => {
  const doc = new User({ name: 'T', pendingQuiz: { questions: [{ answerIndex: 2, explanation: 'secret' }] } });
  assert.deepStrictEqual(doc.toObject().pendingQuiz.questions[0].answerIndex, 2); // it is stored...
  const text = JSON.stringify(doc);                                              // ...but never sent
  assert.ok(!text.includes('pendingQuiz') && !text.includes('answerIndex') && !text.includes('secret'));
});
test('opening the same quiz again returns the saved one', async () => {
  const original = User.findById;
  const saved = { quizId: 'saved-quiz', lessonId: 'frontend-1-1', variantId: 'video', source: 'ai', expiresAt: new Date(Date.now() + 60000), questions: [] };
  User.findById = () => ({ select: () => ({ lean: async () => ({ learningPath, pendingQuiz: saved }) }) });
  stored = null;
  try {
    const body = await (await post({ userId: USER, lessonId: 'frontend-1-1' })).json();
    assert.strictEqual(body.quiz.quizId, 'saved-quiz');
    assert.strictEqual(stored, null); // nothing new was built or saved
  } finally {
    User.findById = original;
  }
});