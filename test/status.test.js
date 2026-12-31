const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConfig } = require('../src/config');
const { buildStatus, describeStartup } = require('../src/status');
const { createApp } = require('../src/app');

const st = (over = {}) => ({
  hindsight: { state: 'disabled', lastError: null, lastOkAt: null },
  memories: { source: 'none', count: 0, sample: false },
  ...over,
});

test('buildStatus reports local-only Hindsight honestly', () => {
  const s = buildStatus(buildConfig({}), st());
  assert.equal(s.hindsight.configured, false);
  assert.equal(s.hindsight.mode, 'local-only');
  assert.equal(s.memories.count, 0);
  assert.equal(s.groq.configured, false);
});

test('buildStatus shows an error state with its reason', () => {
  const cfg = buildConfig({ HINDSIGHT_API_KEY: 'k', HINDSIGHT_BANK_ID: 'b' });
  const s = buildStatus(cfg, st({ hindsight: { state: 'error', lastError: 'HTTP 401', lastOkAt: null } }));
  assert.equal(s.hindsight.mode, 'error');
  assert.equal(s.hindsight.lastError, 'HTTP 401');
});

test('startup report: local-only, zero memories, nothing claims success', () => {
  const text = describeStartup(buildConfig({}), st()).join('\n');
  assert.match(text, /Hindsight: not connected \(local-only mode/);
  assert.match(text, /Memories: 0 loaded/);
  assert.match(text, /GROQ_API_KEY not set/);
  assert.match(text, /GITHUB_WEBHOOK_SECRET not set/);
  assert.doesNotMatch(text, /preloaded/i);
});

test('startup report: a failed Hindsight call is shown as a warning with the reason', () => {
  const cfg = buildConfig({ HINDSIGHT_API_KEY: 'k', HINDSIGHT_BANK_ID: 'b' });
  const text = describeStartup(cfg, st({ hindsight: { state: 'error', lastError: 'HTTP 401', lastOkAt: null } })).join('\n');
  assert.match(text, /Hindsight: configured but the last call failed \(HTTP 401\)/);
  assert.match(text, /Memories: 0 loaded/);
});

test('startup report names the memory source and marks sample data', () => {
  const cfg = buildConfig({});
  assert.match(describeStartup(cfg, st({ memories: { source: 'file', count: 12, sample: true } })).join('\n'), /12 loaded from data\/memories\.json \(sample data\)/);
  assert.match(describeStartup(cfg, st({ memories: { source: 'sample', count: 12, sample: true } })).join('\n'), /sample memories in memory \(DEMO_MODE/);
  assert.doesNotMatch(describeStartup(cfg, st({ memories: { source: 'none', count: 0, sample: false } })).join('\n'), /loaded from Hindsight/);
});

async function withApp(cfg, fn) {
  const app = createApp({ config: cfg, processPR: async () => {} });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('GET /api/status returns the status JSON and never a secret', async () => {
  const secrets = ['gsk_TOPSECRET', 'ghp_TOPSECRET', 'whsec_TOPSECRET', 'hs_TOPSECRET', 'admin_TOPSECRET'];
  const cfg = buildConfig({
    GROQ_API_KEY: secrets[0], GITHUB_TOKEN: secrets[1], GITHUB_WEBHOOK_SECRET: secrets[2],
    HINDSIGHT_API_KEY: secrets[3], HINDSIGHT_BANK_ID: 'private-bank-name', ADMIN_TOKEN: secrets[4],
  });
  await withApp(cfg, async (base) => {
    const res = await fetch(`${base}/api/status`);
    assert.equal(res.status, 200);
    const body = await res.text();
    for (const s of secrets) assert.ok(!body.includes(s), `leaked ${s}`);
    assert.ok(!body.includes('private-bank-name'));
    const json = JSON.parse(body);
    assert.equal(json.app, 'shadow-architect');
    assert.equal(json.groq.configured, true);
    assert.equal(json.github.webhookConfigured, true);
  });
});

test('GET /health, /api/reviews and /api/memories respond with JSON', async () => {
  await withApp(buildConfig({}), async (base) => {
    assert.equal((await (await fetch(`${base}/health`)).json()).status, 'ok');
    assert.ok(Array.isArray(await (await fetch(`${base}/api/reviews`)).json()));
    assert.ok(Array.isArray(await (await fetch(`${base}/api/memories`)).json()));
  });
});

test('startup report states whether the webhook is limited to one repository', () => {
  const open = describeStartup(buildConfig({}), st()).join('\n');
  assert.match(open, /any repository that signs with the webhook secret is reviewed/);
  const strict = describeStartup(buildConfig({ GITHUB_OWNER: 'me', GITHUB_REPO: 'demo' }), st()).join('\n');
  assert.match(strict, /reviewing me\/demo only/);
});
