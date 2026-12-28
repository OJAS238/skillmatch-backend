import test from 'node:test';
import assert from 'node:assert';
import { rateLimit } from '../utils/rateLimit.js';

const run = (limit, key) => {
  const out = { passed: false, status: 200 };
  const res = { set() {}, status(s) { out.status = s; return this; }, json() {} };
  limit({ ip: key }, res, () => { out.passed = true; });
  return out;
};

test('blocks after max, separates keys and resets after the window', () => {
  let time = 0;
  const limit = rateLimit({ windowMs: 1000, max: 2, now: () => time });
  assert.ok(run(limit, 'a').passed);
  assert.ok(run(limit, 'a').passed);
  assert.strictEqual(run(limit, 'a').status, 429);
  assert.ok(run(limit, 'b').passed);
  time = 1000;
  assert.ok(run(limit, 'a').passed);
});