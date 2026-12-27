const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { buildConfig } = require('../src/config');
const { createApp } = require('../src/app');

const SECRET = 'test-webhook-secret';
const sign = (body, secret = SECRET) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

async function withApp(env, fn) {
  const calls = [];
  const app = createApp({ config: buildConfig(env), processPR: async (p) => { calls.push(p); } });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, calls);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function post(base, body, { event = 'pull_request', signature, headers = {} } = {}) {
  return fetch(`${base}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': signature ?? sign(body), ...headers },
    body,
  });
}

test('rejects every request when GITHUB_WEBHOOK_SECRET is not configured', async () => {
  await withApp({}, async (base, calls) => {
    const res = await post(base, '{}');
    assert.equal(res.status, 401);
    assert.equal(calls.length, 0);
  });
});

test('rejects a bad signature and a missing signature', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    const body = JSON.stringify({ action: 'opened' });
    assert.equal((await post(base, body, { signature: sign(body, 'wrong') })).status, 401);
    assert.equal((await post(base, body, { signature: 'sha256=00' })).status, 401);
    const noSig = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' }, body });
    assert.equal(noSig.status, 401);
    assert.equal(calls.length, 0);
  });
});

test('valid signature with invalid JSON is a 400', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base) => {
    assert.equal((await post(base, '{nope')).status, 400);
  });
});

test('non-PR events and other PR actions are acknowledged but not processed', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    assert.equal((await post(base, '{}', { event: 'push' })).status, 200);
    assert.equal((await post(base, JSON.stringify({ action: 'closed' }))).status, 200);
    assert.equal(calls.length, 0);
  });
});

test('opened and synchronize are processed', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    for (const action of ['opened', 'synchronize']) {
      const res = await post(base, JSON.stringify({ action, number: 7 }));
      assert.equal(res.status, 200);
    }
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].number, 7);
  });
});

test('a processPR failure does not break the response', async () => {
  const app = createApp({ config: buildConfig({ GITHUB_WEBHOOK_SECRET: SECRET }), processPR: async () => { throw new Error('boom'); } });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const res = await post(`http://127.0.0.1:${server.address().port}`, JSON.stringify({ action: 'opened' }));
    assert.equal(res.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
