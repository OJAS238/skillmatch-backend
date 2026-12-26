import test from 'node:test';
import assert from 'node:assert';
import { parseAnswers, checkAgainstQuiz, gradeQuiz, passMark } from '../utils/quizGrader.js';
import { computeRank, computeStreak, lessonXp } from '../utils/progress.js';

const quiz = {
  questions: [
    { id: 'q1', keyPoint: '1', options: ['a', 'b', 'c', 'd'], answerIndex: 2, explanation: 'E1' },
    { id: 'q2', keyPoint: '2', options: ['a', 'b', 'c', 'd'], answerIndex: 0, explanation: 'E2' },
    { id: 'q3', keyPoint: '3', options: ['a', 'b', 'c', 'd'], answerIndex: 3, explanation: 'E3' },
  ],
};
const lesson = { keyPoints: [{ id: '1', text: 'Point one' }, { id: '2', text: 'Point two' }, { id: '3', text: 'Point three' }] };
const sheet = (c1, c2, c3) => new Map([['q1', c1], ['q2', c2], ['q3', c3]]);

test('pass mark is 2 correct answers', () => {
  assert.strictEqual(passMark(3), 2);
  assert.strictEqual(passMark(2), 2);
  assert.strictEqual(passMark(1), 1);
});

test('3 of 3 and 2 of 3 pass; 1 of 3 and 0 of 3 fail', () => {
  assert.deepStrictEqual(['passed', 'score'].map((k) => gradeQuiz(quiz, sheet(2, 0, 3), lesson)[k]), [true, 3]);
  assert.deepStrictEqual(['passed', 'score'].map((k) => gradeQuiz(quiz, sheet(2, 0, 0), lesson)[k]), [true, 2]);
  assert.deepStrictEqual(['passed', 'score'].map((k) => gradeQuiz(quiz, sheet(2, 1, 0), lesson)[k]), [false, 1]);
  assert.deepStrictEqual(['passed', 'score'].map((k) => gradeQuiz(quiz, sheet(0, 1, 0), lesson)[k]), [false, 0]);
});

test('the review shows each answer, the right option, the explanation and the key point text', () => {
  const g = gradeQuiz(quiz, sheet(2, 1, 3), lesson);
  assert.deepStrictEqual(g.review.map((r) => r.correct), [true, false, true]);
  assert.strictEqual(g.review[1].yourChoice, 1);
  assert.strictEqual(g.review[1].correctIndex, 0);
  assert.strictEqual(g.review[1].explanation, 'E2');
  assert.deepStrictEqual(g.review[1].keyPoint, { id: '2', text: 'Point two' });
});

test('a one-question quiz needs that question right', () => {
  const one = { questions: [quiz.questions[0]] };
  assert.strictEqual(gradeQuiz(one, new Map([['q1', 2]]), lesson).passed, true);
  assert.strictEqual(gradeQuiz(one, new Map([['q1', 1]]), lesson).passed, false);
});

test('answer sheets of the wrong shape are rejected', () => {
  const bad = [
    undefined, null, 'q1', {}, [], Array.from({ length: 11 }, (_, i) => ({ id: `q${i}`, choice: 0 })),
    [{ id: 'q1' }], [{ choice: 1 }], [{ id: 'q1', choice: '1' }], [{ id: 'q1', choice: 1.5 }],
    [{ id: 'q1', choice: -1 }], [{ id: 'q1', choice: 10 }], [{ id: 5, choice: 1 }], [{ id: '', choice: 1 }],
    [{ id: 'q1', choice: 1 }, { id: 'q1', choice: 2 }], [{ id: { $ne: 1 }, choice: 1 }],
  ];
  bad.forEach((b) => assert.strictEqual(parseAnswers(b).ok, false, JSON.stringify(b)));
  const good = parseAnswers([{ id: 'q1', choice: 2 }, { id: 'q2', choice: 0 }, { id: 'q3', choice: 3 }]);
  assert.strictEqual(good.ok, true);
  assert.strictEqual(good.answers.get('q3'), 3);
});

test('answers must match this quiz exactly', () => {
  assert.strictEqual(checkAgainstQuiz(quiz, sheet(0, 0, 0)).ok, true);
  assert.strictEqual(checkAgainstQuiz(quiz, new Map([['q1', 0], ['q2', 0]])).ok, false);                                    // one missing
  assert.strictEqual(checkAgainstQuiz(quiz, new Map([['q1', 0], ['q2', 0], ['q3', 0], ['q4', 0]])).ok, false);              // an extra one
  assert.strictEqual(checkAgainstQuiz(quiz, new Map([['q1', 0], ['q2', 0], ['x9', 0]])).ok, false);                         // wrong id
  assert.strictEqual(checkAgainstQuiz({ questions: [{ id: 'q1', options: ['a', 'b'] }] }, new Map([['q1', 2]])).ok, false); // option does not exist
});

test('rank thresholds', () => {
  assert.deepStrictEqual([0, 299, 300, 799, 800, 1999, 2000].map(computeRank),
    ['Novice', 'Novice', 'Adept', 'Adept', 'Pro Architect', 'Pro Architect', 'Master Architect']);
});

test('streak: first activity, same day, next day, missed day', () => {
  const day = (d, h = 12) => new Date(2026, 11, d, h);
  assert.strictEqual(computeStreak({ streak: 0, lastActiveDate: null }, day(10)), 1);
  assert.strictEqual(computeStreak({ streak: 3, lastActiveDate: day(10, 8) }, day(10, 20)), 3);
  assert.strictEqual(computeStreak({ streak: 3, lastActiveDate: day(10, 20) }, day(11, 7)), 4);
  assert.strictEqual(computeStreak({ streak: 3, lastActiveDate: day(10) }, day(13)), 1);
});

test('lesson XP comes from the saved path and has sane limits', () => {
  assert.strictEqual(lessonXp({ xp: 75 }), 75);
  for (const bad of [undefined, {}, { xp: -5 }, { xp: 0 }, { xp: 'lots' }, { xp: 99999 }, { xp: NaN }]) assert.strictEqual(lessonXp(bad), 50);
});