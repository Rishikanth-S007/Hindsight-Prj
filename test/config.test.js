const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConfig, publicSummary } = require('../src/config');

test('empty env gives safe defaults and everything disabled', () => {
  const c = buildConfig({}, { envFileFound: true });
  assert.equal(c.port, 3000);
  assert.equal(c.demoMode, false);
  assert.equal(c.groq.model, 'openai/gpt-oss-120b');
  assert.equal(c.groq.configured, false);
  assert.equal(c.github.webhookConfigured, false);
  assert.equal(c.hindsight.configured, false);
  assert.deepEqual(c.warnings, []);
});

test('placeholder values from .env.example count as unset', () => {
  const c = buildConfig({
    GROQ_API_KEY: 'your_groq_api_key',
    GITHUB_TOKEN: 'your_github_personal_access_token',
    HINDSIGHT_API_KEY: '<paste key>',
    HINDSIGHT_BANK_ID: 'changeme',
  });
  assert.equal(c.groq.configured, false);
  assert.equal(c.github.tokenConfigured, false);
  assert.equal(c.hindsight.configured, false);
});

test('Hindsight needs both key and bank id', () => {
  assert.equal(buildConfig({ HINDSIGHT_API_KEY: 'k' }).hindsight.configured, false);
  assert.equal(buildConfig({ HINDSIGHT_BANK_ID: 'b' }).hindsight.configured, false);
  const ok = buildConfig({ HINDSIGHT_API_KEY: 'k', HINDSIGHT_BANK_ID: 'b' });
  assert.equal(ok.hindsight.configured, true);
  assert.equal(ok.hindsight.bankIdSource, 'HINDSIGHT_BANK_ID');
});

test('a half-configured Hindsight produces a warning', () => {
  assert.match(buildConfig({ HINDSIGHT_API_KEY: 'k' }).warnings.join('\n'), /HINDSIGHT_BANK_ID is missing/);
  assert.match(buildConfig({ HINDSIGHT_BANK_ID: 'b' }).warnings.join('\n'), /HINDSIGHT_API_KEY is missing/);
});

test('legacy HINDSIGHT_PIPELINE_ID still works, with a rename warning', () => {
  const c = buildConfig({ HINDSIGHT_API_KEY: 'k', HINDSIGHT_PIPELINE_ID: 'old-bank' });
  assert.equal(c.hindsight.configured, true);
  assert.equal(c.hindsight.bankId, 'old-bank');
  assert.equal(c.hindsight.bankIdSource, 'HINDSIGHT_PIPELINE_ID');
  assert.match(c.warnings.join('\n'), /legacy/);
});

test('HINDSIGHT_BANK_ID wins over the legacy name', () => {
  const c = buildConfig({ HINDSIGHT_API_KEY: 'k', HINDSIGHT_BANK_ID: 'new', HINDSIGHT_PIPELINE_ID: 'old' });
  assert.equal(c.hindsight.bankId, 'new');
  assert.deepEqual(c.warnings, []);
});

test('missing .env file is reported', () => {
  assert.match(buildConfig({}, { envFileFound: false }).warnings.join('\n'), /No \.env file/);
});

test('PORT falls back to 3000 when invalid', () => {
  assert.equal(buildConfig({ PORT: 'abc' }).port, 3000);
  assert.equal(buildConfig({ PORT: '70000' }).port, 3000);
  assert.equal(buildConfig({ PORT: '8080' }).port, 8080);
});

test('DEMO_MODE accepts 1/true/yes/on only', () => {
  for (const v of ['1', 'true', 'YES', 'on']) assert.equal(buildConfig({ DEMO_MODE: v }).demoMode, true);
  for (const v of ['0', 'false', '', 'no', undefined]) assert.equal(buildConfig({ DEMO_MODE: v }).demoMode, false);
});

test('GROQ_MODEL overrides the default', () => {
  assert.equal(buildConfig({ GROQ_MODEL: 'some/model' }).groq.model, 'some/model');
});

test('publicSummary never contains secret values', () => {
  const secrets = ['gsk_SECRET_123', 'ghp_SECRET_456', 'whsec_SECRET_789', 'hs_SECRET_000', 'admin_SECRET_111'];
  const c = buildConfig({
    GROQ_API_KEY: secrets[0], GITHUB_TOKEN: secrets[1], GITHUB_WEBHOOK_SECRET: secrets[2],
    HINDSIGHT_API_KEY: secrets[3], HINDSIGHT_BANK_ID: 'my-bank', ADMIN_TOKEN: secrets[4],
    GITHUB_OWNER: 'me', GITHUB_REPO: 'demo',
  });
  const text = JSON.stringify(publicSummary(c));
  for (const s of secrets) assert.ok(!text.includes(s), `leaked ${s}`);
  assert.ok(!text.includes('my-bank'));
  assert.equal(publicSummary(c).github.repo, 'me/demo');
});

test('webhook concurrency defaults to 2 and is bounded to 1..10', () => {
  assert.equal(buildConfig({}).webhook.concurrency, 2);
  assert.equal(buildConfig({ WEBHOOK_CONCURRENCY: '5' }).webhook.concurrency, 5);
  for (const v of ['0', '11', 'x', '-1']) assert.equal(buildConfig({ WEBHOOK_CONCURRENCY: v }).webhook.concurrency, 2);
});

test('GITHUB_API_URL defaults to api.github.com and can be overridden', () => {
  assert.equal(buildConfig({}).github.apiUrl, 'https://api.github.com');
  assert.equal(buildConfig({ GITHUB_API_URL: 'http://localhost:9' }).github.apiUrl, 'http://localhost:9');
});

test('setting only one of GITHUB_OWNER / GITHUB_REPO warns that no restriction applies', () => {
  assert.match(buildConfig({ GITHUB_OWNER: 'me' }).warnings.join('\n'), /no restriction applies/);
  assert.match(buildConfig({ GITHUB_REPO: 'r' }).warnings.join('\n'), /no restriction applies/);
  assert.deepEqual(buildConfig({ GITHUB_OWNER: 'me', GITHUB_REPO: 'r' }).warnings, []);
});
