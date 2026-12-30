const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runNode, tmpDir, fakeHindsight } = require('../test-support/helpers');

const TOKEN = 'a-long-admin-token-123';
const GOOD = {
  title: 'Session cache stampede', type: 'incident', severity: 'critical',
  files: ['src/cache/session.js'], functions: ['getSession'],
  description: 'Cache expiry caused a stampede against the database.',
  resolution: 'Added request coalescing and jittered expiry.',
  saferPath: 'Use the shared cache wrapper.',
};

// Boots the real app in a child process (own data dir, own config) and runs `body`
// with: base, call(method, path, {token, body}) -> {status, json}.
async function inApp(body, env = {}) {
  const dir = tmpDir();
  const code = `
    const { createApp } = require('./src/app');
    const app = createApp();
    const server = app.listen(0, '127.0.0.1', async () => {
      const base = 'http://127.0.0.1:' + server.address().port;
      const call = async (method, p, { token, body } = {}) => {
        const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
        let json = null; try { json = await r.json(); } catch (_) {}
        return { status: r.status, json, retryAfter: r.headers.get('retry-after') };
      };
      try {
        const out = await (async () => { ${body} })();
        console.log('RESULT:' + JSON.stringify(out));
      } catch (e) { console.log('RESULT:' + JSON.stringify({ crashed: e.message })); }
      server.close(); setTimeout(() => process.exit(0), 50);
    });`;
  const r = await runNode(code, { DATA_DIR: dir, ADMIN_TOKEN: TOKEN, ...env });
  return { ...r, dir };
}

const GOODJ = JSON.stringify(GOOD);

test('POST /api/memories: 503 when ADMIN_TOKEN is unset, 401 without or with a wrong token', async () => {
  const off = await inApp(`return (await call('POST', '/api/memories', { token: 'x', body: ${GOODJ} })).status;`, { ADMIN_TOKEN: '' });
  assert.equal(off.json, 503);
  const r = await inApp(`
    const a = await call('POST', '/api/memories', { body: ${GOODJ} });
    const b = await call('POST', '/api/memories', { token: 'wrong-token', body: ${GOODJ} });
    return [a.status, b.status, JSON.stringify(b.json)];`);
  assert.deepEqual(r.json.slice(0, 2), [401, 401]);
  assert.doesNotMatch(r.json[2], /wrong-token|a-long-admin/);
});

test('POST /api/memories: valid memory is created, persisted, and listed; sample data is not written', async () => {
  const r = await inApp(`
    const c = await call('POST', '/api/memories', { token: '${TOKEN}', body: ${GOODJ} });
    const list = await call('GET', '/api/memories');
    return { status: c.status, stored: c.json.stored, id: c.json.memory.id, sample: c.json.memory.sample, titles: list.json.map((m) => m.title) };`);
  assert.equal(r.json.status, 201);
  assert.equal(r.json.stored, 'local');
  assert.equal(r.json.sample, false);
  assert.ok(r.json.titles.includes('Session cache stampede'));
  const saved = JSON.parse(fs.readFileSync(path.join(r.dir, 'memories.json'), 'utf8'));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, 'Session cache stampede');
  assert.ok(saved.every((m) => !m.sample));
});

test('POST /api/memories: in demo mode the 12 sample memories are shown but never written to disk', async () => {
  const r = await inApp(`
    const c = await call('POST', '/api/memories', { token: '${TOKEN}', body: ${GOODJ} });
    const list = await call('GET', '/api/memories');
    return { status: c.status, shown: list.json.length, samples: list.json.filter((m) => m.sample).length };`, { DEMO_MODE: '1' });
  assert.equal(r.json.status, 201);
  assert.ok(r.json.samples >= 12);
  const saved = JSON.parse(fs.readFileSync(path.join(r.dir, 'memories.json'), 'utf8'));
  assert.deepEqual(saved.map((m) => m.title), ['Session cache stampede']);
});

test('POST /api/memories: invalid input is a 422 with reasons; secrets are refused without being echoed', async () => {
  const r = await inApp(`
    const t = '${TOKEN}';
    const short = await call('POST', '/api/memories', { token: t, body: { ...${GOODJ}, title: 'x' } });
    const badType = await call('POST', '/api/memories', { token: t, body: { ...${GOODJ}, type: 'nope' } });
    const traversal = await call('POST', '/api/memories', { token: t, body: { ...${GOODJ}, files: ['../etc/passwd'] } });
    const noRes = await call('POST', '/api/memories', { token: t, body: { ...${GOODJ}, resolution: '' } });
    const noWhere = await call('POST', '/api/memories', { token: t, body: { ...${GOODJ}, files: [], functions: [] } });
    const secret = await call('POST', '/api/memories', { token: t, body: { ...${GOODJ}, description: 'The key was ghp_abcdefghijklmnopqrstuvwxyz0123456789 in prod.' } });
    return { s: [short.status, badType.status, traversal.status, noRes.status, noWhere.status, secret.status], secretBody: JSON.stringify(secret.json) };`);
  assert.deepEqual(r.json.s, [422, 422, 422, 422, 422, 422]);
  assert.doesNotMatch(r.json.secretBody, /ghp_abcdef/);
});

test('POST /api/memories: a duplicate title is a 409, and client-set id/sample are ignored', async () => {
  const r = await inApp(`
    const t = '${TOKEN}';
    const a = await call('POST', '/api/memories', { token: t, body: { ...${GOODJ}, id: 'evil', sample: true } });
    const b = await call('POST', '/api/memories', { token: t, body: ${GOODJ} });
    return { a: a.status, id: a.json.memory.id, sample: a.json.memory.sample, b: b.status };`);
  assert.equal(r.json.a, 201);
  assert.notEqual(r.json.id, 'evil');
  assert.equal(r.json.sample, false);
  assert.equal(r.json.b, 409);
});

test('POST /api/memories: with Hindsight connected the memory is retained there', async () => {
  const hs = await fakeHindsight((q) => {
    if (q.method === 'PUT' || (q.method === 'GET' && !q.path.endsWith('/list'))) return { status: 200, body: {} };
    if (q.path.endsWith('/memories') && q.method === 'POST') return { status: 200, body: { success: true } };
    if (q.path.endsWith('/list')) return { status: 200, body: { items: [], total: 0 } };
    return { status: 200, body: {} };
  });
  try {
    const r = await inApp(`return (await call('POST', '/api/memories', { token: '${TOKEN}', body: ${GOODJ} })).json.stored;`,
      { HINDSIGHT_API_KEY: 'hs_test_key', HINDSIGHT_BANK_ID: 'bank1', HINDSIGHT_BASE_URL: hs.url });
    assert.equal(r.json, 'hindsight');
    const retain = hs.requests.find((q) => q.method === 'POST' && q.path.endsWith('/memories'));
    assert.ok(retain, 'a retain call was made');
    assert.match(JSON.stringify(retain.body), /Session cache stampede/);
  } finally { await hs.close(); }
});

test('admin guard: ten wrong tokens lock the caller out with 429, even for the right token', async () => {
  const r = await inApp(`
    let last;
    for (let i = 0; i < 10; i++) last = await call('POST', '/api/memories', { token: 'bad' + i, body: ${GOODJ} });
    const locked = await call('POST', '/api/memories', { token: '${TOKEN}', body: ${GOODJ} });
    return { last: last.status, locked: locked.status, retry: locked.retryAfter };`);
  assert.equal(r.json.last, 401);
  assert.equal(r.json.locked, 429);
  assert.ok(Number(r.json.retry) > 0);
});

test('admin guard unit: window expiry resets the failure count; wrong length tokens do not throw', () => {
  const { createAdminGuard, tokensMatch } = require('../src/admin');
  assert.equal(tokensMatch('short', 'a-much-longer-token'), false);
  assert.equal(tokensMatch('same', 'same'), true);
  let t = 0;
  const guard = createAdminGuard(() => 'secret-token-value-1', { maxFailures: 2, windowMs: 1000, now: () => t });
  const res = () => { const o = { code: null, setHeader() {}, status(c) { o.code = c; return o; }, json() { return o; } }; return o; };
  const hit = (auth) => { const rs = res(); let nexted = false; guard({ ip: '1.1.1.1', headers: { authorization: auth } }, rs, () => { nexted = true; }); return { code: rs.code, nexted }; };
  assert.equal(hit('Bearer nope').code, 401);
  assert.equal(hit('Bearer nope').code, 401);
  assert.equal(hit('Bearer secret-token-value-1').code, 429);
  t = 5000;
  assert.equal(hit('Bearer secret-token-value-1').nexted, true);
});

test('reads stay public and /api/status reports the admin token and queue counts without the token', async () => {
  const r = await inApp(`
    const s = await call('GET', '/api/status');
    const c = await call('GET', '/api/candidates');
    return { admin: s.json.admin, cand: s.json.candidates, list: c.status, text: JSON.stringify(s.json) };`);
  assert.equal(r.json.admin.tokenConfigured, true);
  assert.equal(r.json.list, 200);
  assert.doesNotMatch(r.json.text, new RegExp(TOKEN));
  assert.deepEqual(Object.keys(r.json.cand).sort(), ['approved', 'pending', 'rejected']);
});
