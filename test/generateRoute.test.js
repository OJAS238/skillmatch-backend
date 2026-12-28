// Route-level test: the real Express route and the real planner, with the database calls replaced.
import test from 'node:test';
import assert from 'node:assert';
import express from 'express';
import User from '../models/User.js';
import quizRoutes from '../routes/quiz.js';

delete process.env.GROQ_API_KEY; // no AI: the route must still work (rules-only path)

const saved = [];
User.exists = async () => ({ _id: 'x' });
User.findByIdAndUpdate = async (id, update) => { saved.push({ id, update }); return { learningPath: update.learningPath }; };
User.findById = () => ({ select: () => ({ lean: async () => ({ completedLessons: [] }) }) });

const app = express();
app.use(express.json());
app.use('/api/quiz', quizRoutes);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/quiz/generate`;
test.after(() => server.close());

const USER = '64b7f0f2a1b2c3d4e5f60718';
const good = { course_track: 'frontend', level: 'beginner', primary_goal: 'career', commitment: 'casual', learning_style: 'visual' };
const post = (body) => fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('bad userId -> 400', async () => {
  assert.strictEqual((await post({ userId: 'nope', answers: good })).status, 400);
});

test('unknown option id -> 400 and nothing saved', async () => {
  saved.length = 0;
  const r = await post({ userId: USER, answers: { ...good, level: 'wizard' } });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(saved.length, 0);
});

test('backend track -> 422 TRACK_COMING_SOON and nothing saved', async () => {
  saved.length = 0;
  const r = await post({ userId: USER, answers: { ...good, course_track: 'backend' } });
  const body = await r.json();
  assert.strictEqual(r.status, 422);
  assert.strictEqual(body.code, 'TRACK_COMING_SOON');
  assert.match(body.message, /Backend Engineering is coming soon/);
  assert.strictEqual(saved.length, 0);
});

test('frontend beginner -> 200, path saved with real lesson ids', async () => {
  saved.length = 0;
  const r = await post({ userId: USER, answers: good });
  const body = await r.json();
  assert.strictEqual(r.status, 200);
  assert.strictEqual(body.success, true);
  assert.deepStrictEqual(body.curriculum.lessons.map((l) => l.lessonId), ['frontend-1-1', 'frontend-1-2', 'frontend-1-3', 'frontend-2-1', 'frontend-2-2', 'frontend-2-3', 'frontend-3-1', 'frontend-3-2', 'frontend-3-3']);
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].update.assessment.level, 'beginner');
  assert.strictEqual(saved[0].update.learningStyle, 'visual');
});

test('different answers give different id lists', async () => {
  const a = await (await post({ userId: USER, answers: good })).json();
  const b = await (await post({ userId: USER, answers: { ...good, level: 'intermediate', learning_style: 'kinesthetic' } })).json();
  assert.notDeepStrictEqual(a.curriculum.lessons.map((l) => l.lessonId), b.curriculum.lessons.map((l) => l.lessonId));
});