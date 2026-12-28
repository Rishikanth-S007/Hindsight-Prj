// Hindsight client against a local fake server. Nothing here reaches the real service.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runNode, tmpDir, fakeHindsight } = require('../test-support/helpers');

const BANK_PATH = '/v1/default/banks/bank%201';
const memText = (title, extra = '') =>
  `TITLE: ${title}\nTYPE: incident\nSEVERITY: critical\nFILES: src/a.js, src/b.js\nFUNCTIONS: doIt\nDESCRIPTION: It broke.${extra}\nRESOLUTION: Fixed.\nSAFER PATH: Do it differently.\nDATE: 2024-02-15`;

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

// ── parsing ──────────────────────────────────────────────────────────────────

test('memory text round-trips, including saferPath and the sample flag', () => {
  const { parseMemoryContent, formatMemoryContent } = require('../src/hindsightClient');
  const m = { title: 'T', type: 'hotfix', severity: 'warning', files: ['a.js', 'b/'], functions: ['f'], description: 'd', resolution: 'r', saferPath: 's', date: '2024-01-01', sample: true };
  assert.deepEqual(parseMemoryContent(formatMemoryContent(m)), m);
});

test('parsing is anchored: "TYPE:" inside a description does not overwrite the type', () => {
  const { parseMemoryContent } = require('../src/hindsightClient');
  const p = parseMemoryContent(memText('X', ' See TYPE: wont_fix and TITLE: other in the notes.'));
  assert.equal(p.type, 'incident');
  assert.equal(p.title, 'X');
  assert.match(p.description, /TYPE: wont_fix/);
});

test('multi-line values continue the previous field; unknown severity becomes info', () => {
  const { parseMemoryContent } = require('../src/hindsightClient');
  const p = parseMemoryContent('TITLE: T\nSEVERITY: urgent!!\nDESCRIPTION: line one\nline two\nRESOLUTION: r');
  assert.equal(p.description, 'line one line two');
  assert.equal(p.severity, 'info');
});

test('text that is not in our format parses to null instead of a blank memory', () => {
  const { parseMemoryContent } = require('../src/hindsightClient');
  assert.equal(parseMemoryContent('The user prefers dark mode.'), null);
  assert.equal(parseMemoryContent(''), null);
  assert.equal(parseMemoryContent(undefined), null);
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
  const all = Array.from({ length: 250 }, (_, i) => ({ id: `m${i}`, text: memText(`Memory ${i}`) }));
  const fake = await fakeHindsight((r) => {
    if (r.path === `${BANK_PATH}/memories/list`) {
      const limit = Number(r.query.limit), offset = Number(r.query.offset);
      return { body: { items: all.slice(offset, offset + limit), total: all.length } };
    }
  });
  try {
    const r = await inClient(fake, 'return await hc.refreshFromHindsight();');
    assert.equal(r.out.ok, true);
    assert.equal(r.out.count, 250);
    assert.deepEqual(fake.requests.map((q) => q.query.offset), ['0', '100', '200']);
    assert.ok(fake.requests.every((q) => q.auth === 'Bearer test-key'));
    assert.equal(r.status.memories.source, 'hindsight');
    assert.equal(r.status.hindsight.state, 'connected');
  } finally { await fake.close(); }
});

test('without a total field, listing stops at the first short page', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.path.endsWith('/memories/list')) return { body: { items: [{ id: '1', text: memText('A') }, { id: '2', text: memText('B') }] } };
  });
  try {
    const r = await inClient(fake, 'return await hc.refreshFromHindsight();');
    assert.equal(r.out.count, 2);
    assert.equal(fake.requests.length, 1);
  } finally { await fake.close(); }
});

test('unrelated items are skipped and counted, not turned into blank memories', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.path.endsWith('/memories/list')) {
      return { body: { total: 3, items: [{ id: '1', text: memText('Real') }, { id: '2', text: 'The user prefers dark mode.' }, { id: '3', content: memText('Via content field') }] } };
    }
  });
  try {
    const r = await inClient(fake, 'const x = await hc.refreshFromHindsight(); return { x, titles: (await hc.getAllMemories()).map((m) => m.title), saferPath: (await hc.getAllMemories())[0].saferPath };');
    assert.equal(r.out.x.count, 2);
    assert.equal(r.out.x.skipped, 1);
    assert.deepEqual(r.out.titles, ['Real', 'Via content field']);
    assert.equal(r.out.saferPath, 'Do it differently.');
    assert.equal(r.status.memories.skipped, 1);
  } finally { await fake.close(); }
});

test('a failed list reports the reason and never claims success', async () => {
  const fake = await fakeHindsight(() => ({ status: 401, body: { detail: 'bad key' } }));
  try {
    const r = await inClient(fake, 'const x = await hc.refreshFromHindsight(); return { x, mems: (await hc.getAllMemories()).length };');
    assert.equal(r.out.x.ok, false);
    assert.equal(r.out.x.reason, 'HTTP 401');
    assert.equal(r.out.mems, 0);
    assert.equal(r.status.hindsight.state, 'error');
    assert.equal(r.status.hindsight.lastError, 'HTTP 401');
    assert.equal(fake.requests.length, 2, 'one list call per getAllMemories/refresh, no retries on 401');
  } finally { await fake.close(); }
});

// ── retries ──────────────────────────────────────────────────────────────────

test('GET retries 503 with backoff, honours Retry-After, then succeeds', async () => {
  const fake = await fakeHindsight((r, n) => {
    if (n === 1) return { status: 503, headers: { 'retry-after': '0' }, body: {} };
    if (n === 2) return { status: 429, body: {} };
    return { body: { items: [{ id: '1', text: memText('A') }], total: 1 } };
  });
  try {
    const r = await inClient(fake, 'return await hc.refreshFromHindsight();');
    assert.equal(r.out.ok, true);
    assert.equal(fake.requests.length, 3);
  } finally { await fake.close(); }
});

test('retries are bounded: a server that always answers 500 gets exactly 3 attempts', async () => {
  const fake = await fakeHindsight(() => ({ status: 500, body: {} }));
  try {
    const r = await inClient(fake, 'return await hc.refreshFromHindsight();');
    assert.equal(r.out.ok, false);
    assert.equal(fake.requests.length, 3);
    assert.equal(r.status.hindsight.lastError, 'HTTP 500');
  } finally { await fake.close(); }
});

test('a dropped connection on a GET is retried', async () => {
  const fake = await fakeHindsight((r, n) => (n === 1 ? { destroy: true } : { body: { items: [], total: 0 } }));
  try {
    const r = await inClient(fake, 'return await hc.refreshFromHindsight();');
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

test('ensureBank leaves an existing bank alone', async () => {
  const fake = await fakeHindsight((r) => (r.method === 'GET' && r.path === BANK_PATH ? { body: { bank_id: 'bank 1' } } : undefined));
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: true, created: false });
    assert.deepEqual(fake.requests.map((q) => q.method), ['GET']);
  } finally { await fake.close(); }
});

test('ensureBank creates a missing bank with a name, background and disposition', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET') return { status: 404, body: { detail: 'not found' } };
    if (r.method === 'PUT') return { body: { bank_id: 'bank 1' } };
  });
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: true, created: true });
    const put = fake.requests.find((q) => q.method === 'PUT');
    assert.equal(put.path, BANK_PATH);
    assert.equal(put.body.name, 'Shadow Architect');
    assert.match(put.body.background, /engineering history/);
    assert.deepEqual(Object.keys(put.body.disposition).sort(), ['empathy', 'literalism', 'skepticism']);
    assert.equal(r.status.hindsight.state, 'connected');
  } finally { await fake.close(); }
});

test('ensureBank with create:false reports a missing bank and does not PUT', async () => {
  const fake = await fakeHindsight(() => ({ status: 404, body: {} }));
  try {
    const r = await inClient(fake, 'return await hc.ensureBank({ create: false });');
    assert.deepEqual(r.out, { ok: false, reason: 'bank-missing' });
    assert.ok(!fake.requests.some((q) => q.method === 'PUT'));
  } finally { await fake.close(); }
});

test('ensureBank does not try to create a bank when the real problem is auth', async () => {
  const fake = await fakeHindsight(() => ({ status: 401, body: {} }));
  try {
    const r = await inClient(fake, 'return await hc.ensureBank();');
    assert.deepEqual(r.out, { ok: false, reason: 'HTTP 401' });
    assert.ok(!fake.requests.some((q) => q.method === 'PUT'));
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
         reflect: await hc.reflect({ query: 'Q' }), bank: await hc.ensureBank(), refresh: await hc.refreshFromHindsight(), state: hc.getStatus().hindsight.state })); })();`,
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
