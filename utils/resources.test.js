import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../catalog/catalogLoader.js';
import { generatePath } from '../utils/pathGenerator.js';
import { planSession, pickVariant } from '../utils/planner.js';
import User from '../models/User.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rawText = fs.readFileSync(path.join(__dirname, '../catalog/catalog.json'), 'utf8');
// These tests are written for node 1 only, so later nodes are reset to empty 'planned' ones.
const node1Only = JSON.parse(rawText);
node1Only.nodes = node1Only.nodes.map((n, i) => (i === 0 ? n : { ...n, status: 'planned', lessons: [] }));
const catalog = loadCatalog({ data: node1Only, quiet: true });
const learner = (o = {}) => ({
  course_track: 'frontend', level: 'beginner', primary_goal: 'career',
  commitment: 'casual', learning_style: 'visual', ...o,
});

// every video id that exists anywhere in the reviewed catalog
const catalogVideoIds = new Set(rawText.match(/"videoId":\s*"([A-Za-z0-9_-]{11})"/g).map((m) => m.slice(-12, -1)));

function collectVideoIds(path_) {
  const found = [];
  for (const l of path_.lessons) {
    for (const v of l.variants) {
      if (v.video) found.push(v.video.videoId);
      (v.guideClips || []).forEach((c) => found.push(c.videoId));
    }
    l.furtherWatching.forEach((f) => found.push(f.videoId));
  }
  return found;
}

test('visual learner gets the real video for lesson 1; kinesthetic gets the task', async () => {
  const v = await generatePath({ catalog, assessment: learner() });
  const first = v.lessons[0];
  const chosen = first.variants.find((x) => x.id === first.variantId);
  assert.strictEqual(chosen.type, 'video');
  assert.strictEqual(chosen.video.videoId, 'kBXQZMmiA4s');
  assert.deepStrictEqual(chosen.segments, [{ label: 'Full video', startSec: 0, endSec: 426 }]);
  assert.strictEqual(first.formatMatched, true);

  const k = await generatePath({ catalog, assessment: learner({ learning_style: 'kinesthetic' }) });
  const t = k.lessons[0].variants.find((x) => x.id === k.lessons[0].variantId);
  assert.strictEqual(t.type, 'task');
  assert.ok(t.steps.length > 0);
});

test('every video in a saved path really is in the reviewed catalog', async () => {
  for (const style of ['visual', 'auditory', 'kinesthetic']) {
    const p = await generatePath({ catalog, assessment: learner({ learning_style: style }) });
    const ids = collectVideoIds(p);
    assert.ok(ids.length > 0);
    ids.forEach((id) => assert.ok(catalogVideoIds.has(id), `${id} is not in the catalog`));
  }
});

test('no quiz questions, answers or review notes reach the learner', async () => {
  const p = await generatePath({ catalog, assessment: learner() });
  const text = JSON.stringify(p);
  for (const banned of ['quizPool', 'fallbackQuestions', 'answerIndex', 'keyPointsAuthorship', 'formatTests', 'openItems']) {
    assert.ok(!text.includes(banned), `path leaks "${banned}"`);
  }
});

test('a missing format falls back and is flagged (lesson 2 has no auditory variant)', async () => {
  const p = await generatePath({ catalog, assessment: learner({ learning_style: 'auditory' }) });
  const l2 = p.lessons.find((l) => l.lessonId === 'frontend-1-2');
  assert.strictEqual(l2.formatMatched, false);
  assert.strictEqual(l2.variants.find((x) => x.id === l2.variantId).type, 'video');
  assert.ok(l2.formatComingSoon.includes('auditory'));
  const l1 = p.lessons.find((l) => l.lessonId === 'frontend-1-1');
  assert.strictEqual(l1.formatMatched, true);
});

test('pickVariant prefers a matching format, then the declared fallback', () => {
  const l2 = catalog.getLesson('frontend-1-2');
  assert.strictEqual(pickVariant(l2, 'kinesthetic').type, 'task');
  assert.strictEqual(pickVariant(l2, 'visual').type, 'video');
  assert.strictEqual(pickVariant(l2, 'auditory').id, l2.formatFallbacks.auditory);
});

test('guide clips keep parsed step numbers', async () => {
  const p = await generatePath({ catalog, assessment: learner({ learning_style: 'kinesthetic' }) });
  const l2 = p.lessons.find((l) => l.lessonId === 'frontend-1-2');
  const task = l2.variants.find((x) => x.type === 'task');
  assert.ok(task.guideClips.length > 0);
  task.guideClips.forEach((c) => assert.ok(Array.isArray(c.stepNumbers) && c.stepNumbers.length));
});

// ---- planSession ----
const items = [
  { lessonId: 'a', title: 'A', minutes: 8 },
  { lessonId: 'b', title: 'B', minutes: 21 },
  { lessonId: 'c', title: 'C', minutes: 33 },
];
const totalOf = (days) => days.reduce((s, d) => s + d.minutes, 0);

test('casual: one lesson a day, long lessons split into parts that fit 15 minutes', () => {
  const days = planSession(items, 'casual');
  assert.strictEqual(totalOf(days), 62);                       // nothing lost
  days.forEach((d) => { assert.ok(d.minutes <= 15); assert.strictEqual(d.items.length, 1); });
  const b = days.flatMap((d) => d.items).filter((i) => i.lessonId === 'b');
  assert.deepStrictEqual(b.map((i) => i.minutes), [11, 10]);
  assert.deepStrictEqual(b.map((i) => `${i.part}/${i.ofParts}`), ['1/2', '2/2']);
  assert.deepStrictEqual(days.map((d) => d.day), [1, 2, 3, 4, 5, 6]);
});

test('focused: up to three lessons a day within 45 minutes', () => {
  const days = planSession(items, 'focused');
  assert.strictEqual(totalOf(days), 62);
  assert.deepStrictEqual(days.map((d) => d.items.map((i) => i.lessonId)), [['a', 'b'], ['c']]);
});

test('intense: everything that fits goes in one day', () => {
  const days = planSession(items, 'intense');
  assert.strictEqual(days.length, 1);
  assert.strictEqual(days[0].minutes, 62);
});

test('lesson order is never changed by the day plan', () => {
  for (const c of ['casual', 'focused', 'intense']) {
    const order = planSession(items, c).flatMap((d) => d.items.map((i) => i.lessonId));
    assert.deepStrictEqual([...new Set(order)], ['a', 'b', 'c']);
  }
});

test('path pacing matches its sessions', async () => {
  const p = await generatePath({ catalog, assessment: learner() });
  assert.strictEqual(p.pacing.estimatedDays, p.sessions.length);
  assert.strictEqual(p.pacing.estimatedMinutes, p.lessons.reduce((s, l) => s + l.durationMin, 0));
  assert.match(p.pacingLabel, /6 days/);
});

// ---- the real User model ----
test('the User model accepts the path and keeps every field', async () => {
  const p = await generatePath({ catalog, assessment: learner() });
  const doc = new User({ name: 'Test Learner', learningStyle: 'visual', learningPath: p });
  assert.strictEqual(doc.validateSync(), undefined);
  const stored = JSON.parse(JSON.stringify(doc.toObject().learningPath));
  assert.strictEqual(stored.lessons[0].variants[0].video.videoId, 'kBXQZMmiA4s');
  assert.deepStrictEqual(stored.lessons.map((l) => l.lessonId), p.lessons.map((l) => l.lessonId));
  assert.ok(stored.sessions.length === p.sessions.length);
  const bytes = Buffer.byteLength(JSON.stringify(p));
  assert.ok(bytes < 100_000, `path is ${bytes} bytes`);
});

test('planned nodes of the learner\'s track are listed as upcoming, built ones are not', async () => {
  const p = await generatePath({ catalog, assessment: learner() });
  assert.deepStrictEqual(p.upcomingNodes.map((n) => n.id), ['frontend-2', 'frontend-3', 'frontend-4']);
  assert.deepStrictEqual(p.upcomingNodes.map((n) => n.title), ['HTML/CSS Essentials', 'JavaScript Basics', 'DOM Manipulation']);
  const built = new Set(p.lessons.map((l) => l.nodeId));
  p.upcomingNodes.forEach((n) => assert.ok(!built.has(n.id)));
});