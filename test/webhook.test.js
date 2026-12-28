const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { buildConfig } = require('../src/config');
const { createApp } = require('../src/app');

const SECRET = 'test-webhook-secret';

function prPayload({ action = 'opened', number = 7, owner = 'acme', repo = 'api', sha = 'a'.repeat(40) } = {}) {
  return {
    action,
    number,
    pull_request: { number, title: 'Change things', user: { login: 'dev' }, head: { sha } },
    repository: { name: repo, owner: { login: owner } },
  };
}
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
    assert.equal((await post(base, JSON.stringify(prPayload({ action: 'closed' })))).status, 200);
    assert.equal((await post(base, JSON.stringify(prPayload({ action: 'labeled' })))).status, 200);
    assert.equal(calls.length, 0);
  });
});

test('opened and synchronize are processed', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    for (const action of ['opened', 'synchronize']) {
      const res = await post(base, JSON.stringify(prPayload({ action, number: 7, sha: action === 'opened' ? 'a'.repeat(40) : 'b'.repeat(40) })));
      assert.equal(res.status, 202);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[0].pull_request.number, 7);
  });
});

test('a processPR failure does not break the response', async () => {
  const app = createApp({ config: buildConfig({ GITHUB_WEBHOOK_SECRET: SECRET }), processPR: async () => { throw new Error('boom'); } });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const res = await post(`http://127.0.0.1:${server.address().port}`, JSON.stringify(prPayload({})));
    assert.equal(res.status, 202);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

const tick = () => new Promise((r) => setImmediate(r));
const body = (o) => JSON.stringify(o);

test('ping is acknowledged with pong after the signature check', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    const res = await post(base, '{"zen":"x"}', { event: 'ping' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).message, 'pong');
    const bad = await post(base, '{"zen":"x"}', { event: 'ping', signature: sign('{"zen":"x"}', 'nope') });
    assert.equal(bad.status, 401);
    assert.equal(calls.length, 0);
  });
});

test('reopened and ready_for_review are processed too', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    for (const [i, action] of ['reopened', 'ready_for_review'].entries()) {
      assert.equal((await post(base, body(prPayload({ action, number: 10 + i })))).status, 202);
    }
    await tick();
    assert.equal(calls.length, 2);
  });
});

test('a malformed pull_request payload with a valid signature is a 400', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    const bad = [
      { action: 'opened' },
      prPayload({ owner: '../etc' }),
      prPayload({ repo: 'a/b' }),
      prPayload({ sha: 'not-a-sha' }),
      { ...prPayload({}), pull_request: { ...prPayload({}).pull_request, number: 'seven' } },
    ];
    for (const p of bad) assert.equal((await post(base, body(p))).status, 400, body(p));
    assert.equal(calls.length, 0);
  });
});

test('the repository comes from the payload, not from env', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    await post(base, body(prPayload({ owner: 'someone', repo: 'else' })));
    await tick();
    assert.equal(calls[0].repository.owner.login, 'someone');
    assert.equal(calls[0].repository.name, 'else');
  });
});

test('with GITHUB_OWNER and GITHUB_REPO set, other repositories are ignored (case-insensitive match)', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET, GITHUB_OWNER: 'Acme', GITHUB_REPO: 'API' }, async (base, calls) => {
    const other = await post(base, body(prPayload({ owner: 'evil', repo: 'api' })));
    assert.equal(other.status, 200);
    assert.match((await other.json()).message, /repository not allowed/);
    const ok = await post(base, body(prPayload({ owner: 'acme', repo: 'api', number: 3 })));
    assert.equal(ok.status, 202);
    await tick();
    assert.equal(calls.length, 1);
  });
});

test('a replayed delivery id is ignored', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    const b = body(prPayload({}));
    const h = { 'x-github-delivery': 'delivery-1' };
    assert.equal((await post(base, b, { headers: h })).status, 202);
    await tick();
    const again = await post(base, b, { headers: h });
    assert.equal(again.status, 200);
    assert.match((await again.json()).message, /duplicate/);
    await tick();
    assert.equal(calls.length, 1);
  });
});

test('a delivery whose processing failed can be redelivered', async () => {
  let attempts = 0;
  const app = createApp({
    config: buildConfig({ GITHUB_WEBHOOK_SECRET: SECRET }),
    processPR: async () => { attempts++; if (attempts === 1) throw new Error('GitHub was down'); },
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const b = body(prPayload({}));
    const h = { 'x-github-delivery': 'delivery-2' };
    assert.equal((await post(base, b, { headers: h })).status, 202);
    await app.locals.queue.idle();
    assert.equal((await post(base, b, { headers: h })).status, 202); // accepted again
    await app.locals.queue.idle();
    assert.equal(attempts, 2);
    // a successful one is then remembered
    assert.equal((await post(base, b, { headers: h })).status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('a burst of pushes to one PR is coalesced: first run plus one run on the newest commit', async () => {
  const started = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const app = createApp({
    config: buildConfig({ GITHUB_WEBHOOK_SECRET: SECRET }),
    processPR: async (p) => { started.push(p.pull_request.head.sha); await gate; },
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const shas = ['1', '2', '3', '4'].map((c) => c.repeat(40));
    const states = [];
    for (const sha of shas) {
      const res = await post(base, body(prPayload({ action: 'synchronize', number: 9, sha })));
      states.push((await res.json()).queue);
      await tick();
    }
    assert.deepEqual(states, ['queued', 'coalesced', 'coalesced', 'coalesced']);
    release();
    await app.locals.queue.idle();
    assert.deepEqual(started, [shas[0], shas[3]]);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('different PRs run in parallel but never above WEBHOOK_CONCURRENCY', async () => {
  let active = 0;
  let peak = 0;
  const app = createApp({
    config: buildConfig({ GITHUB_WEBHOOK_SECRET: SECRET, WEBHOOK_CONCURRENCY: '2' }),
    processPR: async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 30));
      active--;
    },
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (let n = 1; n <= 6; n++) await post(base, body(prPayload({ number: n })));
    await app.locals.queue.idle();
    assert.equal(peak, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('an oversized body is a 413 and a non-JSON content type is a 415', async () => {
  await withApp({ GITHUB_WEBHOOK_SECRET: SECRET }, async (base, calls) => {
    const big = JSON.stringify({ filler: 'x'.repeat(1.5 * 1024 * 1024) });
    const res = await post(base, big);
    assert.equal(res.status, 413);
    const text = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-github-event': 'pull_request' }, body: 'hello' });
    assert.equal(text.status, 415);
    assert.equal(calls.length, 0);
  });
});

test('responses do not advertise Express and carry nosniff', async () => {
  await withApp({}, async (base) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });
});
