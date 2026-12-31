const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runNode, tmpDir } = require('../test-support/helpers');

test('requiring agentCore no longer starts a server (the old circular import)', async () => {
  const r = await runNode(`require('./src/agentCore'); console.log('RESULT:{"ok":true}')`, { PORT: '39871' }, { timeout: 8000 });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.json && r.json.ok);
  assert.doesNotMatch(r.stdout, /listening/);
});

test('requiring llmClient without GROQ_API_KEY does not throw', async () => {
  const r = await runNode(`require('./src/llmClient'); console.log('RESULT:{"ok":true}')`);
  assert.equal(r.code, 0, r.stderr);
});

const LLM = (ctx) => `
const llm = require('./src/llmClient');
llm.generateWarning(${JSON.stringify(ctx)}).then((t) => console.log('RESULT:' + JSON.stringify({ t })));
`;

const EMPTY = { severity: 'clear', matches: [], directives: [], annotations: [], stats: { filesWithoutPatch: 0 } };

test('no memory loaded: the comment says the PR was NOT checked, never "looks safe"', async () => {
  const r = await runNode(LLM({ prTitle: 'x', analysis: EMPTY, memoryCount: 0 }));
  assert.match(r.json.t, /not\*\* checked/);
  assert.doesNotMatch(r.json.t, /looks safe/i);
});

test('memories exist but nothing matched: states what was checked, claims no safety', async () => {
  const r = await runNode(LLM({ prTitle: 'x', analysis: EMPTY, memoryCount: 12 }));
  assert.match(r.json.t, /checked against 12 memories/);
  assert.match(r.json.t, /not that the change is risk-free/);
  assert.doesNotMatch(r.json.t, /looks safe/i);
});

test('files without a text diff are mentioned in a no-match comment', async () => {
  const r = await runNode(LLM({ prTitle: 'x', analysis: { ...EMPTY, stats: { filesWithoutPatch: 2 } }, memoryCount: 12 }));
  assert.match(r.json.t, /2 changed file\(s\) had no text diff and were checked by path only/);
});

const MATCHED = {
  severity: 'critical',
  matches: [{ memory: { id: 'm1', title: 'Payment retry cap', type: 'hotfix', date: '2023-11-10', resolution: 'Keep MAX_RETRIES at 3', saferPath: 'Queue retries instead of looping', sample: true }, effectiveSeverity: 'warning', confidence: 'high' }],
  directives: [{ id: 'rate-limit', text: 'Rate limiting must never be removed', severity: 'critical', hits: [{ file: 'src/api/routes.js', line: 12, side: 'old', reason: 'A line that applies rate limiting was removed.' }] }],
  annotations: [{ kind: 'memory', refId: 'm1', file: 'src/payments/retry.js', line: 8, side: 'new' }],
  stats: { filesWithoutPatch: 0 },
};

test('without GROQ_API_KEY a match produces a deterministic comment with file and line', async () => {
  const r = await runNode(LLM({ prTitle: 'x', analysis: MATCHED, memoryCount: 12 }));
  assert.match(r.json.t, /Payment retry cap/);
  assert.match(r.json.t, /sample data/);
  assert.match(r.json.t, /src\/payments\/retry\.js line 8/);
  assert.match(r.json.t, /Rate limiting must never be removed/);
  assert.match(r.json.t, /src\/api\/routes\.js line 12 \(removed\)/);
  assert.match(r.json.t, /Resolution: Keep MAX_RETRIES at 3/);
  assert.match(r.json.t, /Safer path: Queue retries instead of looping/);
  assert.doesNotMatch(r.json.t, /Safer path: Keep MAX_RETRIES/);
  assert.match(r.json.t, /Critical\./);
});

test('reviewStore keeps the newest 20 and persists to DATA_DIR', async () => {
  const dir = tmpDir();
  const r = await runNode(`
    const rs = require('./src/reviewStore');
    for (let i = 1; i <= 25; i++) rs.addReview({ prNumber: i });
    console.log('RESULT:' + JSON.stringify({ n: rs.getReviews().length, first: rs.getReviews()[0].prNumber }));
  `, { DATA_DIR: dir });
  assert.equal(r.json.n, 20);
  assert.equal(r.json.first, 25);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'reviews.json'), 'utf8'));
  assert.equal(onDisk.length, 20);
});
