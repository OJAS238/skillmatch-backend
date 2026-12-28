// Run:  npm test
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCatalog } from '../catalog/validateCatalog.js';
import { loadCatalog, CatalogError } from '../catalog/catalogLoader.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FILE = path.join(__dirname, '../catalog/catalog.json');
const real = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
// Most tests only need node 1, so later nodes are reset to empty 'planned' ones.
const fresh = () => {
  const d = real();
  d.nodes = d.nodes.map((n, i) => (i === 0 ? n : { ...n, status: 'planned', lessons: [] }));
  return d;
};
const lesson = (d, i = 0) => d.nodes[0].lessons[i];
const errorsOf = (d) => validateCatalog(d).errors.join('\n');

test('the real catalog passes', () => {
  assert.deepStrictEqual(validateCatalog(real()).errors, []);
});

test('duplicate lesson id is rejected', () => {
  const d = fresh(); lesson(d, 1).id = lesson(d, 0).id;
  assert.match(errorsOf(d), /duplicate lesson id/);
});

test('duplicate question id is rejected', () => {
  const d = fresh();
  lesson(d, 0).variants[0].quizPool.fallbackQuestions[1].id = lesson(d, 0).variants[0].quizPool.fallbackQuestions[0].id;
  assert.match(errorsOf(d), /duplicate question id/);
});

test('reviewed lesson with no key points is rejected', () => {
  const d = fresh(); lesson(d).keyPoints = [];
  assert.match(errorsOf(d), /needs key points/);
});

test('key point that no variant covers is rejected', () => {
  const d = fresh(); lesson(d).keyPoints[0].coveredBy = [];
  assert.match(errorsOf(d), /coveredBy must list at least one variant/);
});

test('question about a key point that does not exist is rejected', () => {
  const d = fresh(); lesson(d).variants[0].quizPool.fallbackQuestions[0].keyPoint = 99;
  assert.match(errorsOf(d), /keyPoint 99 does not exist/);
});

test('question about a point its variant does not teach is rejected', () => {
  const d = fresh(); // key point 11 is task-only; point a video question at it
  lesson(d).variants[0].quizPool.fallbackQuestions[0].keyPoint = 11;
  assert.match(errorsOf(d), /does not cover/);
});

test('answerIndex out of range is rejected', () => {
  const d = fresh(); lesson(d).variants[0].quizPool.fallbackQuestions[0].answerIndex = 7;
  assert.match(errorsOf(d), /answerIndex/);
});

test('bad video id is rejected', () => {
  const d = fresh(); lesson(d).variants[0].source.videoId = 'short';
  assert.match(errorsOf(d), /videoId must be 11 characters/);
});

test('durationMin must be rounded up from the watched time', () => {
  const d = fresh(); lesson(d).variants[0].durationMin = 3;
  assert.match(errorsOf(d), /rounds up to 8 min/);
});

test('segment past the end of the video is rejected', () => {
  const d = fresh(); lesson(d).variants[0].segments[0].endSec = 99999;
  assert.match(errorsOf(d), /past the end of the video/);
});

test('quiz evidence outside the watched segments is rejected', () => {
  const d = fresh(); // lesson 2 skips 1288-1622
  const q = lesson(d, 1).variants[0].quizPool.fallbackQuestions[0];
  q.evidence.startSec = 1400; q.evidence.endSec = 1410;
  assert.match(errorsOf(d), /outside the watched segments/);
});

test('reviewed lesson needs reviewedOn and reviewedBy', () => {
  const d = fresh(); delete lesson(d).reviewedOn; delete lesson(d).reviewedBy;
  const e = errorsOf(d);
  assert.match(e, /reviewedOn/); assert.match(e, /reviewedBy/);
});

test('an available node with no reviewed lessons is rejected', () => {
  const d = fresh(); d.nodes[0].lessons.forEach((l) => { l.reviewed = false; });
  assert.match(errorsOf(d), /no reviewed lessons/);
});

test('missing format with no fallback is rejected', () => {
  const d = fresh(); lesson(d, 1).formatFallbacks = {}; lesson(d, 1).formatComingSoon = [];
  assert.match(errorsOf(d), /format "auditory" has no variant and no formatFallbacks/);
});

test('guide clip step outside the task is rejected', () => {
  const d = fresh();
  const task = lesson(d, 1).variants.find((v) => v.type === 'task');
  task.guideClips[0].forSteps = '1-40';
  assert.match(errorsOf(d), /outside steps/);
});

test('loader serves reviewed lessons only', () => {
  const d = fresh(); lesson(d, 2).reviewed = false;
  const c = loadCatalog({ data: d, quiet: true });
  assert.strictEqual(c.hasLesson('frontend-1-1'), true);
  assert.strictEqual(c.hasLesson('frontend-1-3'), false);
  assert.deepStrictEqual(c.lessonIds(), ['frontend-1-1', 'frontend-1-2']);
});

test('loader rejects unknown ids (for /generate on Day 10)', () => {
  const c = loadCatalog({ data: fresh(), quiet: true });
  assert.strictEqual(c.hasLesson('made-up-lesson'), false);
  assert.strictEqual(c.getLesson('made-up-lesson'), undefined);
});

test('loader throws CatalogError on an invalid catalog', () => {
  const d = fresh(); lesson(d).keyPoints = [];
  assert.throws(() => loadCatalog({ data: d, quiet: true }), CatalogError);
});

test('loader converts key point ids to strings and freezes data', () => {
  const c = loadCatalog({ data: fresh(), quiet: true });
  const l = c.getLesson('frontend-1-1');
  assert.strictEqual(typeof l.keyPoints[0].id, 'string');
  assert.strictEqual(typeof l.variants[0].quizPool.fallbackQuestions[0].keyPoint, 'string');
  assert.throws(() => { 'use strict'; l.title = 'x'; }, TypeError);
});

test('loader does not change the data you pass in', () => {
  const d = fresh(); const before = JSON.stringify(d);
  loadCatalog({ data: d, quiet: true });
  assert.strictEqual(JSON.stringify(d), before);
});