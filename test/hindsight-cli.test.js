// scripts/hindsight.js against a fake Hindsight server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { ROOT, tmpDir, fakeHindsight } = require('../test-support/helpers');

const item = (i, extra = '') => ({ id: `m${i}`, text: `TITLE: Memory ${i}\nTYPE: incident\nSEVERITY: critical\nFILES: src/a.js\nFUNCTIONS: \nDESCRIPTION: d${extra}\nRESOLUTION: r\nSAFER PATH: s\nDATE: 2024-01-01` });

function cli(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['scripts/hindsight.js', ...args], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, HINDSIGHT_API_KEY: '', HINDSIGHT_BANK_ID: '', HINDSIGHT_BASE_URL: '', DEMO_MODE: '', DATA_DIR: '', ...env },
      timeout: 20000,
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}

const base = (fake, dir) => ({ HINDSIGHT_API_KEY: 'k', HINDSIGHT_BANK_ID: 'b', HINDSIGHT_BASE_URL: fake.url, HINDSIGHT_RETRY_BASE_MS: '1', DATA_DIR: dir });

test('without credentials every command says so and contacts nothing', async () => {
  const fake = await fakeHindsight(() => ({ body: {} }));
  try {
    for (const cmd of ['check', 'bootstrap', 'sync']) {
      const r = await cli([cmd], { HINDSIGHT_BASE_URL: fake.url });
      assert.equal(r.code, 1);
      assert.match(r.stdout, /not configured/);
    }
    assert.equal(fake.requests.length, 0);
  } finally { await fake.close(); }
});

test('check reports the bank and how many extracted facts it holds, and says memories come from the local file', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET' && r.path === '/v1/default/banks') return { body: { banks: [{ bank_id: 'b' }], total: 1 } };
    if (r.path.endsWith('/memories/list')) return { body: { total: 3, items: [item(1), item(2), { id: 'x', text: 'unrelated' }] } };
  });
  try {
    const r = await cli(['check'], base(fake, tmpDir()));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /The bank holds 3 extracted facts/);
    assert.match(r.stdout, /memories are read from data\/memories\.json/);
  } finally { await fake.close(); }
});

test('check on a missing bank points at bootstrap', async () => {
  const fake = await fakeHindsight(() => ({ body: { banks: [{ bank_id: 'someone-else' }], total: 1 } }));
  try {
    const r = await cli(['check'], base(fake, tmpDir()));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /npm run hindsight:bootstrap/);
  } finally { await fake.close(); }
});

test('bootstrap creates a missing bank; run again it leaves the bank alone', async () => {
  let exists = false;
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET') return { body: { banks: exists ? [{ bank_id: 'b' }] : [], total: exists ? 1 : 0 } };
    if (r.method === 'PUT') { exists = true; return { body: {} }; }
  });
  try {
    const first = await cli(['bootstrap'], base(fake, tmpDir()));
    assert.equal(first.code, 0);
    assert.match(first.stdout, /Created bank "b"/);
    const second = await cli(['bootstrap'], base(fake, tmpDir()));
    assert.match(second.stdout, /already exists; left unchanged/);
    assert.equal(fake.requests.filter((q) => q.method === 'PUT').length, 1);
  } finally { await fake.close(); }
});

test('--seed-sample refuses without --yes, and refuses a bank that already has facts', async () => {
  const retained = [];
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET' && r.path === '/v1/default/banks') return { body: { banks: [{ bank_id: 'b' }], total: 1 } };
    if (r.path.endsWith('/memories/list')) return { body: { total: 1, items: [item(1)] } };
    if (r.method === 'POST') { retained.push(r.body); return { body: {} }; }
  });
  try {
    const noYes = await cli(['bootstrap', '--seed-sample'], base(fake, tmpDir()));
    assert.equal(noYes.code, 1);
    assert.match(noYes.stdout, /FICTIONAL/);
    const full = await cli(['bootstrap', '--seed-sample', '--yes'], base(fake, tmpDir()));
    assert.equal(full.code, 1);
    assert.match(full.stdout, /already holds 1 facts; not seeding/);
    assert.equal(retained.length, 0);
  } finally { await fake.close(); }
});

test('--seed-sample --yes on an empty bank retains the 12 samples marked SAMPLE', async () => {
  const retained = [];
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET' && r.path === '/v1/default/banks') return { body: { banks: [{ bank_id: 'b' }], total: 1 } };
    if (r.path.endsWith('/memories/list')) return { body: { total: 0, items: [] } };
    if (r.method === 'POST') { retained.push(r.body.items[0].content); return { body: {} }; }
  });
  try {
    const r = await cli(['bootstrap', '--seed-sample', '--yes'], base(fake, tmpDir()));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Retained 12 of 12 sample memories/);
    assert.equal(retained.length, 12);
    assert.ok(retained.every((c) => /\nSAMPLE: yes$/.test(c)));
  } finally { await fake.close(); }
});

test('sync sends real memories under their own ids, never the samples, and says how many went', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'memories.json'), JSON.stringify([
    { id: 'mem_1', title: 'Real one', type: 'incident', severity: 'critical', files: ['a.js'], functions: [], description: 'd', resolution: 'r', saferPath: 's', date: '2026-01-01' },
    { id: 'mem_2', title: 'Real two', type: 'hotfix', severity: 'warning', files: ['b.js'], functions: [], description: 'd', resolution: 'r', date: '2026-01-02' },
    { id: 'smp_1', title: 'Sample', type: 'incident', severity: 'info', files: ['c.js'], functions: [], description: 'd', resolution: 'r', date: '2026-01-03', sample: true },
  ]));
  const retained = [];
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET' && r.path === '/v1/default/banks') return { body: { banks: [{ bank_id: 'b' }], total: 1 } };
    if (r.method === 'POST') { retained.push(r.body.items[0]); return { body: {} }; }
  });
  try {
    const r = await cli(['sync'], base(fake, dir));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Sent 2 of 2 memories to Hindsight/);
    assert.deepEqual(retained.map((i) => i.document_id), ['mem_1', 'mem_2']);
    assert.ok(retained.every((i) => i.update_mode === 'replace'));
    const again = await cli(['sync'], base(fake, dir));
    assert.deepEqual(retained.slice(2).map((i) => i.document_id), ['mem_1', 'mem_2'], 'a second run reuses the same ids');
    assert.equal(again.code, 0);
  } finally { await fake.close(); }
});

test('sync with nothing to send, or a failing retain, exits 1 and leaves data/memories.json alone', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'memories.json');
  const none = await fakeHindsight((r) => (r.method === 'GET' ? { body: { banks: [{ bank_id: 'b' }], total: 1 } } : undefined));
  try {
    const r = await cli(['sync'], base(none, dir));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /no real memories/);
  } finally { await none.close(); }
  fs.writeFileSync(file, JSON.stringify([{ id: 'mem_1', title: 'Keep me', type: 'incident', severity: 'info', files: ['a.js'], functions: [], description: 'd', resolution: 'r', date: '2026-01-01' }]));
  const before = fs.readFileSync(file, 'utf8');
  const failing = await fakeHindsight((r) => (r.method === 'GET' ? { body: { banks: [{ bank_id: 'b' }], total: 1 } } : { status: 401, body: {} }));
  try {
    const r = await cli(['sync'], base(failing, dir));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /Sent 0 of 1/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  } finally { await failing.close(); }
});
