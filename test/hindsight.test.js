const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runNode, tmpDir, fakeServer } = require('../test-support/helpers');

const SCRIPT = `
const hc = require('./src/hindsightClient');
(async () => {
  const count = (await hc.getAllMemories()).length;
  const afterLoad = hc.getStatus();
  const stored = await hc.storeMemory({ title: 'T', type: 'incident', severity: 'info', description: 'd' });
  const reflection = await hc.reflectOnPR({ files: ['src/auth/x.js'], functions: [], description: 'x' });
  console.log('RESULT:' + JSON.stringify({
    count, afterLoad, stored: stored.stored, source: reflection.source, status: hc.getStatus(),
  }));
})();
`;

test('local-only mode makes zero network calls, even if a base URL is set', async () => {
  const fake = await fakeServer((req, res) => res.end('{}'));
  const dir = tmpDir();
  try {
    const r = await runNode(SCRIPT, { DATA_DIR: dir, HINDSIGHT_BASE_URL: fake.url });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fake.requests.length, 0);
    assert.equal(r.json.status.hindsight.state, 'disabled');
    assert.equal(r.json.stored, 'local');
    assert.equal(r.json.count, 0);
    assert.equal(r.json.status.memories.source, 'none');
  } finally {
    await fake.close();
  }
});

test('a key without a bank id stays disabled and never sends "Bearer" requests', async () => {
  const fake = await fakeServer((req, res) => res.end('{}'));
  const dir = tmpDir();
  try {
    const r = await runNode(SCRIPT, { DATA_DIR: dir, HINDSIGHT_API_KEY: 'k', HINDSIGHT_BASE_URL: fake.url });
    assert.equal(fake.requests.length, 0);
    assert.equal(r.json.status.hindsight.state, 'disabled');
  } finally {
    await fake.close();
  }
});

test('the old bug is gone: a 401 is reported as an error, never as success, and the URL has a real bank id', async () => {
  const fake = await fakeServer((req, res) => {
    res.statusCode = 401;
    res.end(JSON.stringify({ detail: 'Invalid API key format' }));
  });
  const dir = tmpDir();
  try {
    const r = await runNode(SCRIPT, {
      DATA_DIR: dir, HINDSIGHT_API_KEY: 'test-key', HINDSIGHT_BANK_ID: 'my-bank', HINDSIGHT_BASE_URL: fake.url,
    });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.status.hindsight.state, 'error');
    assert.equal(r.json.status.hindsight.lastError, 'HTTP 401');
    assert.equal(r.json.afterLoad.memories.count, 0);
    assert.equal(r.json.stored, 'local'); // Hindsight rejected it, so it is local only
    assert.ok(fake.requests.length >= 1);
    for (const q of fake.requests) {
      assert.ok(q.url.includes('/banks/my-bank/'), q.url);
      assert.ok(!q.url.includes('undefined'), q.url);
      assert.equal(q.auth, 'Bearer test-key');
    }
  } finally {
    await fake.close();
  }
});

test('a working Hindsight is listed as the memory source and marked connected', async () => {
  const fake = await fakeServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET') {
      res.end(JSON.stringify({ items: [{ id: 'm1', content: 'TITLE: Old outage\nTYPE: incident\nSEVERITY: critical\nFILES: a.js, b.js' }] }));
    } else {
      res.end('{}');
    }
  });
  const dir = tmpDir();
  try {
    const r = await runNode(SCRIPT, {
      DATA_DIR: dir, HINDSIGHT_API_KEY: 'k', HINDSIGHT_BANK_ID: 'b', HINDSIGHT_BASE_URL: fake.url,
    });
    assert.equal(r.json.count >= 1, true);
    assert.equal(r.json.status.memories.source, 'hindsight');
    assert.equal(r.json.status.hindsight.state, 'connected');
    assert.equal(r.json.stored, 'hindsight');
  } finally {
    await fake.close();
  }
});

test('legacy HINDSIGHT_PIPELINE_ID is used as the bank id', async () => {
  const fake = await fakeServer((req, res) => res.end('{"items":[]}'));
  const dir = tmpDir();
  try {
    await runNode(SCRIPT, {
      DATA_DIR: dir, HINDSIGHT_API_KEY: 'k', HINDSIGHT_PIPELINE_ID: 'legacy-bank', HINDSIGHT_BASE_URL: fake.url,
    });
    assert.ok(fake.requests.some((q) => q.url.includes('/banks/legacy-bank/')));
  } finally {
    await fake.close();
  }
});

test('data/memories.json is loaded as source "file"', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'memories.json'), JSON.stringify([{ id: 1, title: 'Real', type: 'incident', severity: 'info' }]));
  const r = await runNode(SCRIPT, { DATA_DIR: dir });
  assert.equal(r.json.status.memories.source, 'file');
  assert.equal(r.json.status.memories.sample, false);
});

test('DEMO_MODE loads labelled sample memories in memory and writes nothing to disk', async () => {
  const dir = tmpDir();
  const r = await runNode(SCRIPT, { DATA_DIR: dir, DEMO_MODE: '1' });
  assert.equal(r.json.status.memories.source, 'sample');
  assert.equal(r.json.status.memories.count >= 12, true);
  assert.equal(r.json.status.memories.sample, true);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('without DEMO_MODE and without data, memories stay empty (no silent fake data)', async () => {
  const r = await runNode(SCRIPT, { DATA_DIR: tmpDir() });
  assert.equal(r.json.afterLoad.memories.count, 0);
  assert.equal(r.json.afterLoad.memories.source, 'none');
});

test('a corrupt memories.json is not treated as loaded', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'memories.json'), '{not json');
  const r = await runNode(SCRIPT, { DATA_DIR: dir });
  assert.equal(r.json.status.memories.source, 'none');
});

test('npm run seed writes 12 sample-labelled memories and stays local without Hindsight', async () => {
  const fake = await fakeServer((req, res) => res.end('{}'));
  const dir = tmpDir();
  try {
    const r = await runNode(
      `require('./src/seed').seed().then(() => console.log('RESULT:{}'))`,
      { DATA_DIR: dir, HINDSIGHT_BASE_URL: fake.url }
    );
    assert.equal(r.code, 0, r.stderr);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'memories.json'), 'utf8'));
    assert.equal(saved.length, 12);
    assert.ok(saved.every((m) => m.sample === true));
    assert.equal(fake.requests.length, 0);
    assert.match(r.stdout, /local file only/);
  } finally {
    await fake.close();
  }
});
