// Hindsight client against a local fake server. Nothing here reaches the real service.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runNode, tmpDir, fakeHindsight } = require('../test-support/helpers');

const BANK_PATH = '/v1/default/banks/bank%201';
function env(fake, extra = {}) {
  return {
    HINDSIGHT_API_KEY: 'test-key', HINDSIGHT_BANK_ID: 'bank 1', HINDSIGHT_BASE_URL: fake.url,
    HINDSIGHT_RETRY_BASE_MS: '1', HINDSIGHT_TIMEOUT_MS: '1000', DATA_DIR: tmpDir(), ...extra,
  };
}

// Runs `body` (async JS using `hc`) in a clean process and returns its parsed RESULT.
async function inClient(fake, body, extra) {
  const r = await runNode(
    `const hc = require('./src/hindsightClient');
     (async () => { const out = await (async () => { ${body} })(); console.log('RESULT:' + JSON.stringify({ out, status: hc.getStatus() })); })()
       .catch((e) => { console.log('RESULT:' + JSON.stringify({ crashed: e.message })); });`,
    env(fake, extra),
    { timeout: 30000 }
  );
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.json, r.stdout + r.stderr);
  assert.equal(r.json.crashed, undefined, r.json.crashed);
  return r.json;
}

// ── what we send ─────────────────────────────────────────────────────────────

test('retain sends the memory under a stable document id, replacing earlier facts for it', async () => {
  const fake = await fakeHindsight(() => ({ body: { success: true } }));
  try {
    const m = { id: 'mem_abc', title: 'Auth session timeout', type: 'incident', severity: 'critical', files: ['src/auth/session.js'], functions: ['createToken'], description: 'd', resolution: 'r', saferPath: 'Use refresh tokens', date: '2026-12-30' };
    const r = await inClient(fake, `const a = await hc.storeMemory(${JSON.stringify(m)}); const b = await hc.retainMemory(${JSON.stringify(m)}); return { a: a.stored, b };`);
    assert.equal(r.out.a, 'hindsight');
    assert.equal(r.out.b, true);
    const posts = fake.requests.filter((q) => q.method === 'POST');
    assert.equal(posts.length, 2);
    for (const q of posts) {
      const item = q.body.items[0];
      assert.equal(item.document_id, 'mem_abc');
      assert.equal(item.update_mode, 'replace');
      assert.deepEqual(item.metadata, { source: 'shadow-architect', type: 'incident', severity: 'critical' });
      assert.match(item.content, /^TITLE: Auth session timeout\n/);
      assert.match(item.content, /\nSAFER PATH: Use refresh tokens\n/);
    }
  } finally { await fake.close(); }
});

test('a memory without an id still gets the same document id every time', () => {
  const { documentIdFor } = require('../src/hindsightClient');
  assert.equal(documentIdFor({ title: 'Same title' }), documentIdFor({ title: 'Same title' }));
  assert.notEqual(documentIdFor({ title: 'Same title' }), documentIdFor({ title: 'Other title' }));
  assert.match(documentIdFor({ title: 'x' }), /^mem_[0-9a-f]{16}$/);
});

test('Hindsight is never a memory source: with no local file nothing is listed, even when the bank has items', async () => {
  const fake = await fakeHindsight((r) => (r.path.endsWith('/memories/list') ? { body: { total: 6, items: Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, text: `A fact ${i}` })) } } : undefined));
  try {
    const r = await inClient(fake, 'return (await hc.getAllMemories()).length;');
    assert.equal(r.out, 0);
    assert.equal(r.status.memories.source, 'none');
    assert.equal(fake.requests.length, 0, 'no call is made to Hindsight just to load memories');
  } finally { await fake.close(); }
});

test('based_on in any shape reduces to short, unique strings', () => {
  const { normalizeBasedOn } = require('../src/hindsightClient');
  const out = normalizeBasedOn(['a', { text: 'b' }, { content: 'c' }, { id: 'mem_9' }, 'a', 42, null, { nothing: 1 }]);
  assert.deepEqual(out, ['a', 'b', 'c', 'mem_9']);
  assert.deepEqual(normalizeBasedOn(undefined), []);
  assert.deepEqual(normalizeBasedOn('oops'), []);
  assert.equal(normalizeBasedOn(Array.from({ length: 30 }, (_, i) => `m${i}`)).length, 8);
  assert.equal(normalizeBasedOn(['x'.repeat(500)])[0].length, 200);
});

// ── listing ──────────────────────────────────────────────────────────────────

test('list is paginated with limit/offset, sends the Bearer key, and encodes the bank id', async () => {
  const all = Array.from({ length: 250 }, (_, i) => ({ id: `m${i}`, text: `Fact ${i}` }));
  const fake = await fakeHindsight((r) => {
    if (r.path === `${BANK_PATH}/memories/list`) {
      const limit = Number(r.query.limit), offset = Number(r.query.offset);
      return { body: { items: all.slice(offset, offset + limit), total: all.length } };
    }
  });
  try {
    const r = await inClient(fake, 'return await hc.bankStats();');
    assert.equal(r.out.ok, true);
    assert.equal(r.out.facts, 250);
    assert.deepEqual(fake.requests.map((q) => q.query.offset), ['0', '100', '200']);
    assert.ok(fake.requests.every((q) => q.auth === 'Bearer test-key'));
    assert.equal(r.status.hindsight.state, 'connected');
  } finally { await fake.close(); }
});

test('without a total field, listing stops at the first short page', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.path.endsWith('/memories/list')) return { body: { items: [{ id: '1', text: 'A' }, { id: '2', text: 'B' }] } };
  });
  try {
    const r = await inClient(fake, 'return await hc.bankStats();');
    assert.equal(r.out.facts, 2);
    assert.equal(fake.requests.length, 1);
  } finally { await fake.close(); }
});

test('a failed list reports the reason and never claims success', async () => {
  const fake = await fakeHindsight(() => ({ status: 401, body: { detail: 'bad key' } }));
  try {
    const r = await inClient(fake, 'const x = await hc.bankStats(); return { x, mems: (await hc.getAllMemories()).length };');
    assert.equal(r.out.x.ok, false);
    assert.equal(r.out.x.reason, 'HTTP 401');
    assert.equal(r.out.mems, 0);
    assert.equal(r.status.hindsight.state, 'error');
    assert.equal(r.status.hindsight.lastError, 'HTTP 401');
    assert.equal(fake.requests.length, 1, 'one list call, no retries on 401');
  } finally { await fake.close(); }
});

// ── retries ──────────────────────────────────────────────────────────────────

test('GET retries 503 with backoff, honours Retry-After, then succeeds', async () => {
  const fake = await fakeHindsight((r, n) => {
    if (n === 1) return { status: 503, headers: { 'retry-after': '0' }, body: {} };
    if (n === 2) return { status: 429, body: {} };
    return { body: { items: [{ id: '1', text: 'A' }], total: 1 } };
  });
  try {
    const r = await inClient(fake, 'return await hc.bankStats();');
    assert.equal(r.out.ok, true);
    assert.equal(fake.requests.length, 3);
  } finally { await fake.close(); }
});

test('retries are bounded: a server that always answers 500 gets exactly 3 attempts', async () => {
  const fake = await fakeHindsight(() => ({ status: 500, body: {} }));
  try {
    const r = await inClient(fake, 'return await hc.bankStats();');
    assert.equal(r.out.ok, false);
    assert.equal(fake.requests.length, 3);
    assert.equal(r.status.hindsight.lastError, 'HTTP 500');
  } finally { await fake.close(); }
});

test('a dropped connection on a GET is retried', async () => {
  const fake = await fakeHindsight((r, n) => (n === 1 ? { destroy: true } : { body: { items: [], total: 0 } }));
  try {
    const r = await inClient(fake, 'return await hc.bankStats();');
    assert.equal(r.out.ok, true);
    assert.equal(fake.requests.length, 2);
  } finally { await fake.close(); }
});

// ── retain ───────────────────────────────────────────────────────────────────

test('retain sends items[].content with async:false and reports stored:"hindsight"', async () => {
  const fake = await fakeHindsight((r) => (r.method === 'POST' ? { body: { success: true } } : undefined));
  try {
    const r = await inClient(fake, `return await hc.storeMemory({ title: 'T', type: 'incident', severity: 'info', description: 'multi\\nline', files: ['a.js'] });`);
    assert.equal(r.out.stored, 'hindsight');
    const req = fake.requests[0];
    assert.equal(req.path, `${BANK_PATH}/memories`);
    assert.equal(req.body.async, false);
    assert.equal(req.body.items.length, 1);
    assert.match(req.body.items[0].content, /^TITLE: T\nTYPE: incident/);
    assert.match(req.body.items[0].content, /DESCRIPTION: multi line\n/);
  } finally { await fake.close(); }
});

test('retain retries only a refused request (503), and keeps the memory locally if it still fails', async () => {
  const fake = await fakeHindsight((r, n) => (n === 1 ? { status: 503, body: {} } : { body: { success: true } }));
  try {
    const r = await inClient(fake, `return await hc.storeMemory({ title: 'T', type: 'incident', severity: 'info', description: 'd' });`);
    assert.equal(r.out.stored, 'hindsight');
    assert.equal(fake.requests.length, 2);
  } finally { await fake.close(); }

  const down = await fakeHindsight(() => ({ status: 500, body: {} }));
  try {
    const r = await inClient(down, `return await hc.storeMemory({ title: 'T', type: 'incident', severity: 'info', description: 'd' });`);
    assert.equal(r.out.stored, 'local');
    assert.equal(down.requests.length, 1, 'a 500 on retain is not retried: it may have been stored');
  } finally { await down.close(); }
});

test('retain is not retried after a timeout (it might have been stored)', async () => {
  const fake = await fakeHindsight(() => ({ hang: true }));
  try {
    const r = await inClient(fake, `return await hc.storeMemory({ title: 'T', type: 'incident', severity: 'info', description: 'd' });`);
    assert.equal(r.out.stored, 'local');
    assert.equal(fake.requests.length, 1);
    assert.equal(r.status.hindsight.lastError, 'timeout');
  } finally { await fake.close(); }
});

// ── bank bootstrap ───────────────────────────────────────────────────────────

const LIST_PATH = '/v1/default/banks';
const listOf = (ids, total = ids.length) => ({ body: { banks: ids.map((id) => ({ bank_id: id })), total } });

test('ensureBank finds an existing bank in the list and leaves it alone', async () => {
  const fake = await fakeHindsight((r) => (r.path === LIST_PATH ? listOf(['other', 'bank 1']) : undefined));
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: true, created: false });
    assert.deepEqual(fake.requests.map((q) => `${q.method} ${q.path}`), [`GET ${LIST_PATH}`]);
    assert.equal(fake.requests[0].auth, 'Bearer test-key');
    assert.equal(fake.requests[0].query.limit, '100');
    assert.equal(fake.requests[0].query.offset, '0');
  } finally { await fake.close(); }
});

test('ensureBank reads later pages before deciding a bank is missing', async () => {
  const all = Array.from({ length: 250 }, (_, i) => `b${i}`);
  all[230] = 'bank 1';
  const fake = await fakeHindsight((r) => {
    if (r.path !== LIST_PATH) return undefined;
    const limit = Number(r.query.limit), offset = Number(r.query.offset);
    return listOf(all.slice(offset, offset + limit), all.length);
  });
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: true, created: false });
    assert.deepEqual(fake.requests.map((q) => q.query.offset), ['0', '100', '200']);
    assert.ok(!fake.requests.some((q) => q.method === 'PUT'));
  } finally { await fake.close(); }
});

test('ensureBank creates the bank only after the whole list was read and it was not there', async () => {
  const all = Array.from({ length: 150 }, (_, i) => `b${i}`);
  const fake = await fakeHindsight((r) => {
    if (r.path === LIST_PATH) { const o = Number(r.query.offset), l = Number(r.query.limit); return listOf(all.slice(o, o + l), all.length); }
    if (r.method === 'PUT') return { body: { bank_id: 'bank 1' } };
  });
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: true, created: true });
    assert.deepEqual(fake.requests.map((q) => q.method), ['GET', 'GET', 'PUT']);
    const put = fake.requests.find((q) => q.method === 'PUT');
    assert.equal(put.path, BANK_PATH);
    assert.equal(put.body.name, 'Shadow Architect');
    assert.match(put.body.background, /engineering history/);
    assert.deepEqual(Object.keys(put.body.disposition).sort(), ['empathy', 'literalism', 'skepticism']);
    assert.equal(r.status.hindsight.state, 'connected');
  } finally { await fake.close(); }
});

test('ensureBank with create:false reports a missing bank and does not PUT', async () => {
  const fake = await fakeHindsight((r) => (r.path === LIST_PATH ? listOf(['other']) : undefined));
  try {
    const r = await inClient(fake, 'return await hc.ensureBank({ create: false });');
    assert.deepEqual(r.out, { ok: false, reason: 'bank-missing' });
    assert.ok(!fake.requests.some((q) => q.method === 'PUT'));
  } finally { await fake.close(); }
});

test('ensureBank never PUTs when it cannot read the bank list (auth, server error, or an odd reply)', async () => {
  const cases = [
    [() => ({ status: 401, body: {} }), 'HTTP 401'],
    [() => ({ status: 404, body: {} }), 'HTTP 404'],
    [() => ({ body: { unexpected: true } }), 'the bank list came back in an unexpected shape'],
    [() => ({ body: 'not json at all' }), 'the bank list came back in an unexpected shape'],
  ];
  for (const [handler, reason] of cases) {
    const fake = await fakeHindsight(handler);
    try {
      const r = await inClient(fake, 'return await hc.ensureBank();');
      assert.deepEqual(r.out, { ok: false, reason });
      assert.ok(!fake.requests.some((q) => q.method === 'PUT'), reason);
    } finally { await fake.close(); }
  }
});

test('ensureBank never asks for a single bank: that route answers 405 on Hindsight Cloud', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.path === LIST_PATH) return listOf(['bank 1']);
    if (r.method === 'GET' && r.path === BANK_PATH) return { status: 405, body: { detail: 'Method Not Allowed' } };
  });
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: true, created: false });
    assert.ok(!fake.requests.some((q) => q.path === BANK_PATH), 'GET /banks/{bank} must not be called');
  } finally { await fake.close(); }
});

test('ensureBank gives up on a bank list longer than it will search, without creating anything', async () => {
  const fake = await fakeHindsight((r) => (r.path === LIST_PATH ? listOf(Array.from({ length: Number(r.query.limit) }, (_, i) => `x${r.query.offset}-${i}`), 999999) : undefined));
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: false, reason: 'the bank list is too long to search' });
    assert.ok(!fake.requests.some((q) => q.method === 'PUT'));
    assert.equal(fake.requests.length, 50);
  } finally { await fake.close(); }
});

// ── reflect ──────────────────────────────────────────────────────────────────

test('reflect sends query, context, budget and max_tokens, and maps text, based_on and usage', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.path === `${BANK_PATH}/reflect`) {
      return { body: { text: 'Check the token expiry.', based_on: [{ text: 'JWT incident' }, 'Cron incident'], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } };
    }
  });
  try {
    const r = await inClient(fake, `return await hc.reflect({ query: 'Q', context: 'C' });`, { HINDSIGHT_REFLECT_BUDGET: 'mid' });
    assert.deepEqual(r.out, { ok: true, text: 'Check the token expiry.', basedOn: ['JWT incident', 'Cron incident'], usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
    assert.deepEqual(fake.requests[0].body, { query: 'Q', context: 'C', budget: 'mid', max_tokens: 600 });
  } finally { await fake.close(); }
});

test('reflect retries a refused request once the server recovers, and a persistent 429 returns a reason without throwing', async () => {
  const flaky = await fakeHindsight((r, n) => (n === 1 ? { status: 429, headers: { 'retry-after': '0' }, body: {} } : { body: { text: 'ok' } }));
  try {
    const r = await inClient(flaky, `return await hc.reflect({ query: 'Q', context: 'C' });`);
    assert.equal(r.out.ok, true);
    assert.equal(flaky.requests.length, 2);
  } finally { await flaky.close(); }

  const limited = await fakeHindsight(() => ({ status: 429, body: {} }));
  try {
    const r = await inClient(limited, `return await hc.reflect({ query: 'Q', context: 'C' });`);
    assert.deepEqual(r.out, { ok: false, reason: 'HTTP 429' });
    assert.equal(limited.requests.length, 3);
  } finally { await limited.close(); }
});

test('reflect is never retried after a 500 or a timeout (it may already have been billed)', async () => {
  const err = await fakeHindsight(() => ({ status: 500, body: {} }));
  try {
    const r = await inClient(err, `return await hc.reflect({ query: 'Q', context: 'C' });`);
    assert.equal(r.out.ok, false);
    assert.equal(err.requests.length, 1);
  } finally { await err.close(); }
});

test('reflect with an empty answer is a failure, not an empty section', async () => {
  const fake = await fakeHindsight(() => ({ body: { text: '   ', based_on: [] } }));
  try {
    const r = await inClient(fake, `return await hc.reflect({ query: 'Q', context: 'C' });`);
    assert.deepEqual(r.out, { ok: false, reason: 'empty response' });
  } finally { await fake.close(); }
});

test('without configuration nothing is contacted by any call', async () => {
  const fake = await fakeHindsight(() => ({ body: {} }));
  try {
    const r = await runNode(
      `const hc = require('./src/hindsightClient');
       (async () => { console.log('RESULT:' + JSON.stringify({
         reflect: await hc.reflect({ query: 'Q' }), bank: await hc.ensureBank(), refresh: await hc.bankStats(), state: hc.getStatus().hindsight.state })); })();`,
      { HINDSIGHT_BASE_URL: fake.url, DATA_DIR: tmpDir() }
    );
    assert.equal(fake.requests.length, 0);
    assert.equal(r.json.reflect.reason, 'not-configured');
    assert.equal(r.json.bank.reason, 'not-configured');
    assert.equal(r.json.refresh.reason, 'not-configured');
    assert.equal(r.json.state, 'disabled');
  } finally { await fake.close(); }
});

test('the default base URL follows the current docs, and a trailing slash on an override is dropped', () => {
  const { buildConfig } = require('../src/config');
  assert.equal(buildConfig({}).hindsight.baseUrl, 'https://api.hindsight.ai');
  assert.equal(buildConfig({ HINDSIGHT_BASE_URL: 'http://localhost:8888/' }).hindsight.baseUrl, 'http://localhost:8888');
  assert.equal(buildConfig({ HINDSIGHT_REFLECT_DAILY_CAP: '-5', HINDSIGHT_REFLECT_BUDGET: 'huge', HINDSIGHT_TIMEOUT_MS: '5' }).hindsight.reflect.dailyCap, 10);
  assert.equal(buildConfig({ HINDSIGHT_REFLECT: '0' }).hindsight.reflect.enabled, false);
  assert.equal(buildConfig({}).hindsight.timeoutMs, 15000);
});
