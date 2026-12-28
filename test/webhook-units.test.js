const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifySignature, parsePullRequest, isRepoAllowed, createDeliveryTracker } = require('../src/webhook');
const { createCoalescingQueue } = require('../src/queue');
const { buildConfig } = require('../src/config');

const sig = (body, secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

test('verifySignature accepts only the exact HMAC', () => {
  const body = Buffer.from('{"a":1}');
  assert.equal(verifySignature('s', body, sig(body, 's')), true);
  assert.equal(verifySignature('s', body, sig(body, 'other')), false);
  assert.equal(verifySignature('s', Buffer.from('{"a":2}'), sig(body, 's')), false);
});

test('verifySignature rejects malformed headers without throwing', () => {
  const body = Buffer.from('x');
  const good = sig(body, 's');
  for (const h of [undefined, '', 'sha256=', 'sha256=zz', good.slice(0, -2), good + '00', good.toUpperCase(), 'sha1=' + good.slice(7), 42, null]) {
    assert.equal(verifySignature('s', body, h), false, String(h));
  }
  assert.equal(verifySignature('', body, good), false);
  assert.equal(verifySignature('s', 'not a buffer', good), false);
});

test('parsePullRequest extracts what the agent needs and rejects bad shapes', () => {
  const ok = parsePullRequest({
    pull_request: { number: 5, title: 'T', user: { login: 'dev' }, head: { sha: 'abc1234' } },
    repository: { name: 'api', owner: { login: 'acme' } },
  });
  assert.deepEqual(ok, { owner: 'acme', repo: 'api', number: 5, headSha: 'abc1234', author: 'dev', title: 'T' });
  assert.equal(parsePullRequest(null), null);
  assert.equal(parsePullRequest({}), null);
  assert.equal(parsePullRequest({ pull_request: { number: 0 } }), null);
});

test('isRepoAllowed: open when unset, strict when both set, open when only one is set', () => {
  assert.equal(isRepoAllowed(buildConfig({}), 'a', 'b'), true);
  assert.equal(isRepoAllowed(buildConfig({ GITHUB_OWNER: 'a' }), 'x', 'y'), true);
  const strict = buildConfig({ GITHUB_OWNER: 'Acme', GITHUB_REPO: 'Api' });
  assert.equal(isRepoAllowed(strict, 'acme', 'api'), true);
  assert.equal(isRepoAllowed(strict, 'acme', 'other'), false);
  assert.equal(isRepoAllowed(strict, 'other', 'api'), false);
});

test('delivery tracker expires old ids and caps its size', () => {
  let t = 0;
  const tr = createDeliveryTracker({ ttlMs: 1000, max: 3, now: () => t });
  tr.add('a');
  assert.equal(tr.has('a'), true);
  t = 1500;
  assert.equal(tr.has('a'), false);
  for (const id of ['1', '2', '3', '4']) tr.add(id);
  assert.equal(tr.size(), 3);
  assert.equal(tr.has('1'), false);
  assert.equal(tr.has('4'), true);
  tr.forget('4');
  assert.equal(tr.has('4'), false);
});

test('queue: concurrency bound, newest payload wins, errors do not stop the queue', async () => {
  const ran = [];
  let active = 0;
  let peak = 0;
  const errors = [];
  const q = createCoalescingQueue({
    concurrency: 2,
    run: async (payload) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      if (payload === 'bad') throw new Error('x');
      ran.push(payload);
    },
    onError: (e) => errors.push(e.message),
  });
  assert.equal(q.push('k1', 'v1'), 'queued');
  assert.equal(q.push('k1', 'v2'), 'coalesced');
  q.push('k2', 'bad');
  q.push('k3', 'v3');
  q.push('k4', 'v4');
  await q.idle();
  assert.equal(peak, 2);
  assert.deepEqual(errors, ['x']);
  assert.ok(ran.includes('v3') && ran.includes('v4'));
  assert.equal(q.size(), 0);
});

test('queue.idle resolves immediately when empty', async () => {
  const q = createCoalescingQueue({ run: async () => {} });
  await q.idle();
});
