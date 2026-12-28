// Integration tests for /lesson/quiz and /lesson/submit against a REAL MongoDB.
// They only run when TEST_MONGODB_URI is set, and they only touch users they create themselves.
//   TEST_MONGODB_URI="mongodb://127.0.0.1:27017/skillmatch_test" npm test
// Use a scratch database. Do NOT point this at your live data.
import test from 'node:test';
import assert from 'node:assert';
import express from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import quizRoutes from '../routes/quiz.js';

const URI = process.env.TEST_MONGODB_URI;
const skip = URI ? false : 'set TEST_MONGODB_URI to run the database tests';
delete process.env.GROQ_API_KEY; // reviewed questions: no network needed

let server, base;
const created = [];

test.before(async () => {
  if (!URI) return;
  await mongoose.connect(URI);
  const app = express();
  app.use(express.json());
  app.use('/api/quiz', quizRoutes);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/quiz`;
});
test.after(async () => {
  if (!URI) return;
  if (created.length) await User.deleteMany({ _id: { $in: created } });
  server.close();
  await mongoose.disconnect();
});

const post = async (p, body) => {
  const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

async function makeUser({ xp = 50, extra = {} } = {}) {
  const u = await User.create({
    name: '__skillmatch_test__',
    learningPath: { lessons: [
      { lessonId: 'frontend-1-1', variantId: 'video', xp },
      { lessonId: 'frontend-1-2', variantId: 'video', xp: xp + 25 },
    ] },
    ...extra,
  });
  created.push(u._id);
  return String(u._id);
}
async function startQuiz(userId, lessonId = 'frontend-1-1', variantId) {
  const r = await post('/lesson/quiz', { userId, lessonId, variantId });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const stored = (await User.findById(userId).lean()).pendingQuiz;
  return { client: r.body.quiz, stored };
}
// answers with `wrong` questions answered incorrectly
const answerSheet = (stored, wrong = 0) =>
  stored.questions.map((q, i) => ({ id: q.id, choice: i < wrong ? (q.answerIndex + 1) % q.options.length : q.answerIndex }));
const submit = (userId, quiz, answers, extra = {}) => post('/lesson/submit', { userId, quizId: quiz.quizId, answers, ...extra });
const dbUser = (id) => User.findById(id).lean();

test('passing: XP from the saved path, lesson recorded, quiz used up, streak starts', { skip }, async () => {
  const id = await makeUser({ xp: 50 });
  const { client, stored } = await startQuiz(id);
  const r = await submit(id, client, answerSheet(stored));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const res = r.body.result;
  assert.deepStrictEqual([res.passed, res.score, res.total, res.passMark, res.xpAwarded, res.alreadyCompleted], [true, 3, 3, 2, 50, false]);
  assert.strictEqual(res.totalXp, 50);
  assert.strictEqual(res.streak, 1);
  assert.strictEqual(res.review.length, 3);
  const u = await dbUser(id);
  assert.strictEqual(u.xp, 50);
  assert.strictEqual(u.nodesVisited, 1);
  assert.strictEqual(u.pendingQuiz, null);
  assert.strictEqual(u.completedLessons.length, 1);
  assert.deepStrictEqual([u.completedLessons[0].lessonId, u.completedLessons[0].score, u.completedLessons[0].xp, u.completedLessons[0].quizSource], ['frontend-1-1', 3, 50, 'catalog']);
});

test('a different lesson in the path is worth its own XP (75)', { skip }, async () => {
  const id = await makeUser({ xp: 50 });
  const { client, stored } = await startQuiz(id, 'frontend-1-2');
  const r = await submit(id, client, answerSheet(stored));
  assert.strictEqual(r.body.result.xpAwarded, 75);
  assert.strictEqual((await dbUser(id)).xp, 75);
});

test('2 of 3 passes, 1 of 3 fails', { skip }, async () => {
  const a = await makeUser();
  let q = await startQuiz(a);
  const pass = (await submit(a, q.client, answerSheet(q.stored, 1))).body.result;
  assert.deepStrictEqual([pass.passed, pass.score, pass.xpAwarded], [true, 2, 50]);

  const b = await makeUser();
  q = await startQuiz(b);
  const fail = (await submit(b, q.client, answerSheet(q.stored, 2))).body.result;
  assert.deepStrictEqual([fail.passed, fail.score, fail.xpAwarded], [false, 1, 0]);
  const u = await dbUser(b);
  assert.deepStrictEqual([u.xp, u.completedLessons.length, u.pendingQuiz, u.streak], [0, 0, null, 0]); // quiz used up, nothing earned
});

test('a failed quiz cannot be retried with new answers (it is used up)', { skip }, async () => {
  const id = await makeUser();
  const { client, stored } = await startQuiz(id);
  assert.strictEqual((await submit(id, client, answerSheet(stored, 3))).body.result.passed, false);
  const again = await submit(id, client, answerSheet(stored, 0)); // now sends the right answers
  assert.strictEqual(again.status, 409);
  assert.strictEqual((await dbUser(id)).xp, 0);
});

test('submitting the same quiz twice gives no extra XP', { skip }, async () => {
  const id = await makeUser();
  const { client, stored } = await startQuiz(id);
  const sheet = answerSheet(stored);
  assert.strictEqual((await submit(id, client, sheet)).status, 200);
  const second = await submit(id, client, sheet);
  assert.strictEqual(second.status, 409);
  assert.strictEqual(second.body.code, 'QUIZ_NOT_ACTIVE');
  assert.strictEqual((await dbUser(id)).xp, 50);
});

test('six identical submits at the same moment: one wins, XP awarded once', { skip }, async () => {
  const id = await makeUser();
  const { client, stored } = await startQuiz(id);
  const sheet = answerSheet(stored);
  const results = await Promise.all(Array.from({ length: 6 }, () => submit(id, client, sheet)));
  assert.deepStrictEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
  const u = await dbUser(id);
  assert.deepStrictEqual([u.xp, u.completedLessons.length, u.nodesVisited], [50, 1, 1]);
});

test('passing the same lesson again with a new quiz gives no XP', { skip }, async () => {
  const id = await makeUser();
  let q = await startQuiz(id);
  assert.strictEqual((await submit(id, q.client, answerSheet(q.stored))).body.result.xpAwarded, 50);
  q = await startQuiz(id);
  const again = (await submit(id, q.client, answerSheet(q.stored))).body.result;
  assert.deepStrictEqual([again.passed, again.xpAwarded, again.alreadyCompleted, again.totalXp], [true, 0, true, 50]);
  const u = await dbUser(id);
  assert.deepStrictEqual([u.xp, u.completedLessons.length, u.nodesVisited], [50, 1, 1]);
});

test('XP or other numbers sent by the browser are ignored', { skip }, async () => {
  const id = await makeUser({ xp: 50 });
  const { client, stored } = await startQuiz(id);
  const r = await submit(id, client, answerSheet(stored), { xp: 99999, xpEarned: 99999, score: 3, passed: true });
  assert.strictEqual(r.body.result.xpAwarded, 50);
  assert.strictEqual((await dbUser(id)).xp, 50);
});

test('a malformed answer sheet is refused without using up the quiz', { skip }, async () => {
  const id = await makeUser();
  const { client, stored } = await startQuiz(id);
  const good = answerSheet(stored);
  const bads = [
    good.slice(0, 2),                                     // a question missing
    [...good, { id: 'q9', choice: 0 }],                   // an extra question
    good.map((a, i) => (i === 0 ? { ...a, id: 'zz' } : a)), // wrong id
    good.map((a, i) => (i === 0 ? { ...a, choice: '1' } : a)), // choice as text
    good.map((a, i) => (i === 0 ? { ...a, choice: 7 } : a)),   // option that does not exist
    'q1=1',
  ];
  for (const bad of bads) assert.strictEqual((await submit(id, client, bad)).status, 400, JSON.stringify(bad));
  assert.strictEqual((await submit(id, client, good)).status, 200); // the quiz was still there
});

test('an expired quiz is refused', { skip }, async () => {
  const id = await makeUser();
  const { client, stored } = await startQuiz(id);
  await User.updateOne({ _id: id }, { $set: { 'pendingQuiz.expiresAt': new Date(Date.now() - 1000) } });
  const r = await submit(id, client, answerSheet(stored));
  assert.deepStrictEqual([r.status, r.body.code], [410, 'QUIZ_EXPIRED']);
  assert.strictEqual((await dbUser(id)).xp, 0);
});

test('a quiz id from someone else, or an old one, is refused', { skip }, async () => {
  const alice = await makeUser(); const bob = await makeUser();
  const a = await startQuiz(alice); const b = await startQuiz(bob);
  assert.strictEqual((await submit(bob, a.client, answerSheet(a.stored))).status, 409);  // Alice's quiz id, Bob's account
  assert.strictEqual((await dbUser(bob)).xp, 0);
  assert.notStrictEqual((await dbUser(bob)).pendingQuiz, null);                           // Bob's own quiz is untouched
  const old = a.client; const fresh = await startQuiz(alice);                              // Alice asks for a new quiz
  assert.strictEqual((await submit(alice, old, answerSheet(a.stored))).status, 409);     // the old one no longer counts
  assert.strictEqual((await submit(alice, fresh.client, answerSheet(fresh.stored))).status, 200);
  assert.strictEqual((await submit(bob, b.client, answerSheet(b.stored))).status, 200);
});

test('if the lesson left the learner\'s path, nothing is awarded and the quiz is kept', { skip }, async () => {
  const id = await makeUser();
  const { client, stored } = await startQuiz(id);
  await User.updateOne({ _id: id }, { $set: { learningPath: { lessons: [{ lessonId: 'frontend-1-2', variantId: 'video', xp: 75 }] } } });
  const r = await submit(id, client, answerSheet(stored));
  assert.deepStrictEqual([r.status, r.body.code], [409, 'LESSON_NOT_IN_PATH']);
  assert.strictEqual((await dbUser(id)).xp, 0);
});

test('an account created before completedLessons existed still works', { skip }, async () => {
  const { insertedId } = await User.collection.insertOne({
    name: '__skillmatch_test__', xp: 0, streak: 0, rank: 'Novice', nodesVisited: 0, focusTime: 0, pendingQuiz: null,
    learningPath: { lessons: [{ lessonId: 'frontend-1-1', variantId: 'video', xp: 50 }] },
  });
  created.push(insertedId);
  const id = String(insertedId);
  const { client, stored } = await startQuiz(id);
  assert.strictEqual((await submit(id, client, answerSheet(stored))).body.result.xpAwarded, 50);
  assert.strictEqual((await dbUser(id)).completedLessons.length, 1);
});

test('rank rises when XP crosses a threshold', { skip }, async () => {
  const id = await makeUser({ xp: 50, extra: { xp: 280, rank: 'Novice' } });  // 280 + 50 = 330 -> Adept
  const { client, stored } = await startQuiz(id);
  const r = (await submit(id, client, answerSheet(stored))).body.result;
  assert.deepStrictEqual([r.totalXp, r.rank], [330, 'Adept']);
  assert.strictEqual((await dbUser(id)).rank, 'Adept');
});

test('streak continues on the next day and resets after a missed day', { skip }, async () => {
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
  const a = await makeUser({ extra: { streak: 4, lastActiveDate: yesterday } });
  let q = await startQuiz(a);
  assert.strictEqual((await submit(a, q.client, answerSheet(q.stored))).body.result.streak, 5);
  const longAgo = new Date(Date.now() - 5 * 24 * 3600 * 1000);
  const b = await makeUser({ extra: { streak: 9, lastActiveDate: longAgo } });
  q = await startQuiz(b);
  assert.strictEqual((await submit(b, q.client, answerSheet(q.stored))).body.result.streak, 1);
});

test('the browser never sees answers while a quiz is open, and the user object hides pendingQuiz', { skip }, async () => {
  const id = await makeUser();
  const { client } = await startQuiz(id);
  assert.ok(!/answerIndex|explanation/.test(JSON.stringify(client)));
  const asJson = JSON.stringify(await User.findById(id));   // what auth.js sends back
  assert.ok(!/pendingQuiz|answerIndex/.test(asJson));
  assert.ok(asJson.includes('completedLessons'));           // progress is safe to show
});

test('the old route that trusted browser-sent XP is gone', { skip }, async () => {
  const id = await makeUser();
  const r = await fetch(`${base}/complete-lesson`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: id, xpEarned: 99999 }) });
  assert.strictEqual(r.status, 404);
  assert.strictEqual((await dbUser(id)).xp, 0);
});

test('bad input to submit -> 400, unknown user -> 404', { skip }, async () => {
  const id = await makeUser();
  const ok = [{ id: 'q1', choice: 0 }];
  assert.strictEqual((await post('/lesson/submit', { userId: 'nope', quizId: 'x', answers: ok })).status, 400);
  assert.strictEqual((await post('/lesson/submit', { userId: id, answers: ok })).status, 400);
  assert.strictEqual((await post('/lesson/submit', { userId: id, quizId: 'x'.repeat(100), answers: ok })).status, 400);
  assert.strictEqual((await post('/lesson/submit', { userId: id, quizId: 'x' })).status, 400);
  assert.strictEqual((await post('/lesson/submit', { userId: { $ne: null }, quizId: 'x', answers: ok })).status, 400);
  assert.strictEqual((await post('/lesson/submit', { userId: '64b7f0f2a1b2c3d4e5f60718', quizId: 'x', answers: ok })).status, 404);
});

test('whole journey: assessment -> path -> quiz -> pass -> XP, saved in the real database', { skip }, async () => {
  const u = await User.create({ name: '__skillmatch_test__' });
  created.push(u._id);
  const id = String(u._id);

  const gen = await post('/generate', { userId: id, answers: { course_track: 'frontend', level: 'beginner', primary_goal: 'career', commitment: 'casual', learning_style: 'kinesthetic' } });
  assert.strictEqual(gen.status, 200, JSON.stringify(gen.body));
  const first = gen.body.curriculum.lessons[0];
  assert.strictEqual(first.variantId, 'task');                       // kinesthetic learner gets the hands-on task

  const { client, stored } = await startQuiz(id, first.lessonId);    // variant comes from the saved path
  assert.strictEqual(client.variantId, 'task');
  const r = await submit(id, client, answerSheet(stored));
  assert.deepStrictEqual([r.body.result.passed, r.body.result.xpAwarded], [true, first.xp]);

  const saved = await dbUser(id);
  assert.strictEqual(saved.xp, first.xp);
  assert.strictEqual(saved.assessment.level, 'beginner');
  assert.strictEqual(saved.learningPath.lessons.length, 3);
  assert.strictEqual(saved.completedLessons[0].lessonId, first.lessonId);
});

// ---------------- Day 20: progress belongs to the current path, XP is paid once ever ----------------
const ASSESSMENT = { course_track: 'frontend', level: 'beginner', primary_goal: 'career', commitment: 'casual', learning_style: 'visual' };
const regenerate = (id, a = ASSESSMENT) => post('/generate', { userId: id, answers: a });
async function passLesson(id, lessonId) {
  const q = await startQuiz(id, lessonId);
  return (await submit(id, q.client, answerSheet(q.stored))).body.result;
}
const newUser = async () => { const u = await User.create({ name: '__skillmatch_test__' }); created.push(u._id); return String(u._id); };

test('a new path clears progress but keeps XP, and passing the same lessons again pays nothing', { skip }, async () => {
  const id = await newUser();
  await regenerate(id);
  const first = await passLesson(id, 'frontend-1-1');
  const second = await passLesson(id, 'frontend-1-2');
  assert.deepStrictEqual([first.xpAwarded, second.xpAwarded], [50, 75]);
  let u = await dbUser(id);
  assert.deepStrictEqual([u.xp, u.completedLessons.length, u.nodesVisited], [125, 2, 2]);

  await startQuiz(id, 'frontend-1-3');                       // leave a quiz open too
  const gen = await regenerate(id, { ...ASSESSMENT, learning_style: 'kinesthetic' });
  assert.strictEqual(gen.status, 200);
  u = await dbUser(id);
  assert.deepStrictEqual([u.xp, u.completedLessons.length, u.nodesVisited, u.pendingQuiz], [125, 0, 0, null]); // progress reset, XP kept
  assert.deepStrictEqual([...u.xpAwardedFor].sort(), ['frontend-1-1', 'frontend-1-2']);

  const again = await passLesson(id, 'frontend-1-1');       // the farming attempt
  assert.deepStrictEqual([again.passed, again.xpAwarded, again.alreadyCompleted, again.totalXp], [true, 0, false, 125]);
  u = await dbUser(id);
  assert.deepStrictEqual([u.xp, u.completedLessons.length], [125, 1]);                 // progress counts on the new path...
  assert.strictEqual(u.completedLessons[0].xp, 0);                                     // ...but it paid nothing
  const fresh = await passLesson(id, 'frontend-1-3');       // a lesson never passed before still pays
  assert.strictEqual(fresh.xpAwarded, 100);
  assert.strictEqual((await dbUser(id)).xp, 225);
});

test('XP cannot be farmed by regenerating and re-passing in a loop', { skip }, async () => {
  const id = await newUser();
  for (let round = 0; round < 4; round++) {
    await regenerate(id);
    await passLesson(id, 'frontend-1-1');
  }
  const u = await dbUser(id);
  assert.strictEqual(u.xp, 50);                              // paid once, in round one
  assert.deepStrictEqual(u.xpAwardedFor, ['frontend-1-1']);
});

test('an account that finished lessons before the XP record existed is not paid again', { skip }, async () => {
  const { insertedId } = await User.collection.insertOne({
    name: '__skillmatch_test__', xp: 50, streak: 1, rank: 'Novice', nodesVisited: 1, focusTime: 0, pendingQuiz: null,
    completedLessons: [{ lessonId: 'frontend-1-1', xp: 50, score: 3, total: 3 }],   // old shape: no xpAwardedFor field at all
    learningPath: { lessons: [{ lessonId: 'frontend-1-1', variantId: 'video', xp: 50 }] },
  });
  created.push(insertedId);
  const id = String(insertedId);

  const same = await passLesson(id, 'frontend-1-1');         // before any regeneration
  assert.deepStrictEqual([same.xpAwarded, same.alreadyCompleted], [0, true]);

  await regenerate(id);                                      // the regeneration saves their paid lessons first
  assert.ok((await dbUser(id)).xpAwardedFor.includes('frontend-1-1'));
  const after = await passLesson(id, 'frontend-1-1');
  assert.strictEqual(after.xpAwarded, 0);
  assert.strictEqual((await dbUser(id)).xp, 50);
});

test('completedLessons is visible in the user object the app loads, the XP ledger is harmless', { skip }, async () => {
  const id = await newUser();
  await regenerate(id);
  await passLesson(id, 'frontend-1-1');
  const json = JSON.parse(JSON.stringify(await User.findById(id)));
  assert.deepStrictEqual(json.completedLessons.map((c) => c.lessonId), ['frontend-1-1']);
  assert.ok(!('pendingQuiz' in json));
});