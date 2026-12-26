#!/usr/bin/env node
// Day 14: sends five different learner profiles to /api/quiz/generate and checks that
// different answers give visibly different paths. Writes day14-test-log.md for your report.
//
//   node scripts/profileTest.js <userId> [baseUrl]
//
// Use a TEST user in the skillmatch_dev database: each run overwrites that user's saved path
// (the last profile stays saved).
import fs from 'node:fs';

const [userId, baseUrl = 'http://localhost:5001'] = process.argv.slice(2);
if (!userId) {
  console.error('Usage: node scripts/profileTest.js <userId> [baseUrl]');
  process.exit(1);
}
if (!/^[a-f0-9]{24}$/i.test(userId)) {
  console.error(`"${userId}" is not a real user id. It must be 24 letters/digits, like 64b7f0f2a1b2c3d4e5f60718.`);
  console.error('In the app (signed in as your test user), open the browser console and run: localStorage.getItem("skillmatch_userId")');
  process.exit(1);
}

const PROFILES = [
  { name: 'P1 beginner / visual / casual', a: { course_track: 'frontend', level: 'beginner', primary_goal: 'career', commitment: 'casual', learning_style: 'visual' } },
  { name: 'P2 intermediate / kinesthetic / intense', a: { course_track: 'frontend', level: 'intermediate', primary_goal: 'mastery', commitment: 'intense', learning_style: 'kinesthetic' } },
  { name: 'P3 beginner / kinesthetic / focused', a: { course_track: 'frontend', level: 'beginner', primary_goal: 'hobby', commitment: 'focused', learning_style: 'kinesthetic' } },
  { name: 'P4 advanced / auditory / casual', a: { course_track: 'frontend', level: 'advanced', primary_goal: 'mastery', commitment: 'casual', learning_style: 'auditory' } },
  { name: 'P5 beginner / auditory / intense', a: { course_track: 'frontend', level: 'beginner', primary_goal: 'career', commitment: 'intense', learning_style: 'auditory' } },
];

const post = async (answers) => {
  let res;
  try {
    res = await fetch(`${baseUrl}/api/quiz/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, answers }),
    });
  } catch {
    console.error(`Cannot reach ${baseUrl}. Is the backend running (npm start)?`);
    process.exit(1);
  }
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

const checks = [];
const check = (ok, text) => { checks.push({ ok, text }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); };

const rows = [];
for (const p of PROFILES) {
  const { status, body } = await post(p.a);
  const c = body.curriculum;
  if (status !== 200 || !body.success || !c) {
    check(false, `${p.name}: expected 200 with a path, got ${status} ${body.message || ''}`);
    continue;
  }
  const lessons = c.lessons || [];
  const text = JSON.stringify(c);
  check(lessons.length >= 1, `${p.name}: has ${lessons.length} lesson(s)`);
  check(lessons.every((l) => Array.isArray(l.variants) && l.variants.length > 0), `${p.name}: every lesson has its video or task attached`);
  check(!/answerIndex|quizPool|fallbackQuestions/.test(text), `${p.name}: no quiz answers in the saved path`);
  rows.push({
    name: p.name,
    answers: p.a,
    ids: lessons.map((l) => l.lessonId),
    formats: lessons.map((l) => `${l.variantId}${l.formatMatched ? '' : '*'}`),
    minutes: c.pacing?.estimatedMinutes,
    days: c.pacing?.estimatedDays,
    source: c.plan?.source,
    notes: c.plan?.notes || [],
    levelNote: c.levelNote,
    skipped: (c.skipped || []).length,
  });
}

const fingerprints = new Set(rows.map((r) => JSON.stringify([r.ids, r.formats, r.days])));
check(fingerprints.size >= 4, `at least 4 of 5 profiles give a different path (got ${fingerprints.size})`);

const coming = await post({ course_track: 'backend', level: 'beginner', primary_goal: 'career', commitment: 'casual', learning_style: 'visual' });
check(coming.status === 422 && coming.body.code === 'TRACK_COMING_SOON', `backend track answers "coming soon" (got ${coming.status})`);

const bad = await post({ course_track: 'frontend', level: 'wizard', primary_goal: 'career', commitment: 'casual', learning_style: 'visual' });
check(bad.status === 400 && !/userId/i.test(bad.body.message || ''), `an unknown answer is rejected for the right reason (got ${bad.status}: ${bad.body.message || ''})`);

// ---- log ----
const failed = checks.filter((c) => !c.ok).length;
const md = [
  `# Day 14 test log`,
  ``,
  `Date: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Server: ${baseUrl}. Result: **${failed === 0 ? 'all checks passed' : failed + ' check(s) failed'}**.`,
  ``,
  `| Profile | Lessons in path | Format per lesson | Minutes | Days | Reasons by |`,
  `|---|---|---|---|---|---|`,
  ...rows.map((r) => `| ${r.name} | ${r.ids.map((i) => i.replace('frontend-', '')).join(', ')} | ${r.formats.join(', ')} | ${r.minutes} | ${r.days} | ${r.source} |`),
  ``,
  `\`*\` = the learner's format does not exist for that lesson yet, so the closest one was used.`,
  ``,
  `## Checks`,
  ...checks.map((c) => `- ${c.ok ? 'PASS' : 'FAIL'}: ${c.text}`),
  ``,
  `## Notes (fill in by hand)`,
  `- Bugs found:`,
  `- Fixed:`,
  `- Still open:`,
  ``,
].join('\n');
fs.writeFileSync('day14-test-log.md', md);
console.log(`\nWrote day14-test-log.md (${failed === 0 ? 'all passed' : failed + ' failed'})`);
process.exit(failed === 0 ? 0 : 1);