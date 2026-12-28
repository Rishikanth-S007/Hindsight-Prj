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

test('check reports the bank, how many memories parse, and how many items were skipped', async () => {
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET' && r.path === '/v1/default/banks/b') return { body: {} };
    if (r.path.endsWith('/memories/list')) return { body: { total: 3, items: [item(1), item(2), { id: 'x', text: 'unrelated' }] } };
  });
  try {
    const r = await cli(['check'], base(fake, tmpDir()));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /2 memories in Shadow Architect format, 1 other items skipped/);
  } finally { await fake.close(); }
});

test('check on a missing bank points at bootstrap', async () => {
  const fake = await fakeHindsight(() => ({ status: 404, body: {} }));
  try {
    const r = await cli(['check'], base(fake, tmpDir()));
    assert.equal(r.code, 1);
    assert.match(r.stdout, /npm run hindsight:bootstrap/);
  } finally { await fake.close(); }
});

test('bootstrap creates a missing bank; run again it leaves the bank alone', async () => {
  let exists = false;
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET') return exists ? { body: {} } : { status: 404, body: {} };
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

test('--seed-sample refuses without --yes, and refuses a bank that already has memories', async () => {
  const retained = [];
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET' && r.path === '/v1/default/banks/b') return { body: {} };
    if (r.path.endsWith('/memories/list')) return { body: { total: 1, items: [item(1)] } };
    if (r.method === 'POST') { retained.push(r.body); return { body: {} }; }
  });
  try {
    const noYes = await cli(['bootstrap', '--seed-sample'], base(fake, tmpDir()));
    assert.equal(noYes.code, 1);
    assert.match(noYes.stdout, /FICTIONAL/);
    const full = await cli(['bootstrap', '--seed-sample', '--yes'], base(fake, tmpDir()));
    assert.equal(full.code, 1);
    assert.match(full.stdout, /already holds 1 memories; not seeding/);
    assert.equal(retained.length, 0);
  } finally { await fake.close(); }
});

test('--seed-sample --yes on an empty bank retains the 12 samples marked SAMPLE', async () => {
  const retained = [];
  const fake = await fakeHindsight((r) => {
    if (r.method === 'GET' && r.path === '/v1/default/banks/b') return { body: {} };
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

test('sync writes data/memories.json, and never overwrites it with nothing', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'memories.json');
  fs.writeFileSync(file, JSON.stringify([{ title: 'keep me' }]));

  const empty = await fakeHindsight((r) => (r.path.endsWith('/memories/list') ? { body: { total: 1, items: [{ id: 'x', text: 'unrelated' }] } } : undefined));
  try {
    const r = await cli(['sync'], base(empty, dir));
    assert.equal(r.code, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ title: 'keep me' }]);
  } finally { await empty.close(); }

  const full = await fakeHindsight((r) => (r.path.endsWith('/memories/list') ? { body: { total: 2, items: [item(1), item(2)] } } : undefined));
  try {
    const r = await cli(['sync'], base(full, dir));
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(written.map((m) => m.title), ['Memory 1', 'Memory 2']);
    assert.equal(written[0].saferPath, 's');
  } finally { await full.close(); }
});
