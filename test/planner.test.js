import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../catalog/catalogLoader.js';
import { generatePath } from '../utils/pathGenerator.js';
import { eligibleLessons, finaliseOrder, validateAiPlan, TrackUnavailableError } from '../utils/planner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// These tests are written for node 1 only, so later nodes are reset to empty 'planned' ones.
const raw = () => {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, '../catalog/catalog.json'), 'utf8'));
  d.nodes = d.nodes.map((n, i) => (i === 0 ? n : { ...n, status: 'planned', lessons: [] }));
  return d;
};
const catalog = loadCatalog({ data: raw(), quiet: true });

const learner = (o = {}) => ({
  course_track: 'frontend', level: 'beginner', primary_goal: 'career',
  commitment: 'casual', learning_style: 'visual', ...o,
});
const ids = (p) => p.lessons.map((l) => l.lessonId);

// a fake AI that answers with whatever the test hands it
const aiSays = (...answers) => {
  let i = 0;
  const fn = async () => { fn.calls++; const a = answers[Math.min(i++, answers.length - 1)]; if (a instanceof Error) throw a; return typeof a === 'string' ? a : JSON.stringify(a); };
  fn.calls = 0;
  return fn;
};
const goodAnswer = (order, reason = 'Because it fits you.') => ({ lessons: order.map((id) => ({ id, reason })) });

// A second node, made by renaming the first, so between-node ordering can be tested
function twoNodeCatalog() {
  const d = raw();
  const copy = JSON.parse(JSON.stringify(d.nodes[0]).replaceAll('frontend-1', 'frontend-2'));
  copy.title = 'Second node';
  d.nodes.splice(1, 1, copy); // replaces the empty planned frontend-2
  return loadCatalog({ data: d, quiet: true });
}

test('beginner gets all three frontend lessons in catalog order', async () => {
  const p = await generatePath({ catalog, assessment: learner() });
  assert.deepStrictEqual(ids(p), ['frontend-1-1', 'frontend-1-2', 'frontend-1-3']);
  assert.deepStrictEqual(p.skipped, []);
});

test('intermediate learner skips beginner lessons but never gets an empty path', async () => {
  const p = await generatePath({ catalog, assessment: learner({ level: 'intermediate' }) });
  assert.strictEqual(p.lessons.length, 1);
  assert.match(p.levelNote, /no intermediate-level lessons/);
  assert.strictEqual(p.skipped.length, 2);
});

test('backend track has no lessons yet: TrackUnavailableError', async () => {
  await assert.rejects(generatePath({ catalog, assessment: learner({ course_track: 'backend' }) }), TrackUnavailableError);
});

test('format changes the variant and the minutes; time changes the pacing', async () => {
  const visual = await generatePath({ catalog, assessment: learner() });
  const hands = await generatePath({ catalog, assessment: learner({ learning_style: 'kinesthetic' }) });
  assert.strictEqual(visual.lessons[0].variantId, 'video');
  assert.strictEqual(hands.lessons[0].variantId, 'task');
  assert.notStrictEqual(visual.pacing.estimatedMinutes, hands.pacing.estimatedMinutes);

  const intense = await generatePath({ catalog, assessment: learner({ commitment: 'intense' }) });
  assert.ok(intense.pacing.estimatedDays < visual.pacing.estimatedDays);
});

test('five test profiles give visibly different paths (Day 14 preview)', async () => {
  const profiles = [
    learner(),
    learner({ level: 'intermediate', learning_style: 'kinesthetic', commitment: 'intense' }),
    learner({ learning_style: 'kinesthetic', commitment: 'focused', primary_goal: 'hobby' }),
    learner({ level: 'advanced', learning_style: 'auditory', commitment: 'casual', primary_goal: 'mastery' }),
    learner({ learning_style: 'auditory', commitment: 'intense', primary_goal: 'mastery' }),
  ];
  const fingerprints = new Set();
  for (const a of profiles) {
    const p = await generatePath({ catalog, assessment: a });
    fingerprints.add(JSON.stringify([ids(p), p.lessons.map((l) => l.variantId), p.pacing.estimatedDays]));
  }
  assert.ok(fingerprints.size >= 4, `only ${fingerprints.size} different paths out of 5`);
});

test('a good AI answer is used: reasons come from the AI', async () => {
  const ai = aiSays(goodAnswer(['frontend-1-1', 'frontend-1-2', 'frontend-1-3'], 'You said you want a career in this.'));
  const p = await generatePath({ catalog, assessment: learner(), askAi: ai });
  assert.strictEqual(p.plan.source, 'ai');
  assert.strictEqual(p.lessons[0].reason, 'You said you want a career in this.');
  assert.strictEqual(ai.calls, 1);
});

test('an unknown lesson id is rejected, retried once, then rules-only is used', async () => {
  const bad = goodAnswer(['frontend-1-1', 'made-up-lesson']);
  const ai = aiSays(bad, bad);
  const p = await generatePath({ catalog, assessment: learner(), askAi: ai });
  assert.strictEqual(ai.calls, 2);
  assert.strictEqual(p.plan.source, 'rules');
  assert.deepStrictEqual(ids(p), ['frontend-1-1', 'frontend-1-2', 'frontend-1-3']);
  assert.match(p.plan.notes.join(' '), /unknown lesson id "made-up-lesson"/);
});

test('retry can rescue a bad first answer', async () => {
  const ai = aiSays('not json at all', goodAnswer(['frontend-1-1', 'frontend-1-2', 'frontend-1-3']));
  const p = await generatePath({ catalog, assessment: learner(), askAi: ai });
  assert.strictEqual(p.plan.source, 'ai');
  assert.strictEqual(ai.calls, 2);
});

test('an AI error (timeout, 429) falls back instead of crashing', async () => {
  const ai = aiSays(new Error('Groq timed out'));
  const p = await generatePath({ catalog, assessment: learner(), askAi: ai });
  assert.strictEqual(p.plan.source, 'rules');
  assert.strictEqual(p.lessons.length, 3);
});

test('the AI cannot drop a lesson, and duplicates are ignored', async () => {
  const ai = aiSays(goodAnswer(['frontend-1-1', 'frontend-1-1']));
  const p = await generatePath({ catalog, assessment: learner(), askAi: ai });
  assert.deepStrictEqual(ids(p), ['frontend-1-1', 'frontend-1-2', 'frontend-1-3']);
  assert.match(p.plan.notes.join(' '), /left out frontend-1-2/);
});

test('inside a node the catalog order wins over the AI order', async () => {
  const ai = aiSays(goodAnswer(['frontend-1-3', 'frontend-1-1', 'frontend-1-2']));
  const p = await generatePath({ catalog, assessment: learner(), askAi: ai });
  assert.deepStrictEqual(ids(p), ['frontend-1-1', 'frontend-1-2', 'frontend-1-3']);
  assert.strictEqual(p.plan.repaired, true);
  // reasons stay with their lessons
  const reasons = Object.fromEntries(p.lessons.map((l) => [l.lessonId, l.reason]));
  assert.ok(reasons['frontend-1-1']);
});

test('between nodes the AI order is respected', async () => {
  const c = twoNodeCatalog();
  const order = ['frontend-2-1', 'frontend-2-2', 'frontend-2-3', 'frontend-1-1', 'frontend-1-2', 'frontend-1-3'];
  const p = await generatePath({ catalog: c, assessment: learner(), askAi: aiSays(goodAnswer(order)) });
  assert.deepStrictEqual(ids(p), order);
  assert.strictEqual(p.milestones.length, 2);
  assert.match(p.milestones[0].title, /Second node/);
});

test('reasons are cleaned and long ones are shortened', () => {
  const r = validateAiPlan({ lessons: [{ id: 'a', reason: '  x  '.repeat(200) }] }, ['a']);
  assert.ok(r.ok); assert.ok(r.items[0].reason.length <= 200);
  assert.strictEqual(validateAiPlan({ lessons: [{ id: 'a', reason: '' }] }, ['a']).ok, false);
  assert.strictEqual(validateAiPlan({ lessons: [] }, ['a']).ok, false);
  assert.strictEqual(validateAiPlan('{oops', ['a']).ok, false);
  assert.strictEqual(validateAiPlan({ lessons: [{ id: { x: 1 }, reason: 'r' }] }, ['a']).ok, false);
});

test('the saved path keeps the fields the current dashboard reads', async () => {
  const p = await generatePath({ catalog, assessment: learner() });
  assert.strictEqual(p.topic, 'Frontend');
  assert.ok(p.learningArchetype && p.targetTrajectory && p.pacingLabel);
  assert.strictEqual(p.modules.length, p.lessons.length);
  assert.deepStrictEqual(p.modules.map((m) => m.status), ['unlocked', 'locked', 'locked']);
  assert.ok(p.milestones.length >= 1);
  JSON.stringify(p); // must be storable
});

test('generatePath does not change the catalog', async () => {
  const before = JSON.stringify(catalog.data);
  await generatePath({ catalog, assessment: learner({ level: 'advanced' }), askAi: aiSays(goodAnswer(['frontend-1-3'])) });
  assert.strictEqual(JSON.stringify(catalog.data), before);
});
