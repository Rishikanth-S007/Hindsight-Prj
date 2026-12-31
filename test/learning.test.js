const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runNode, tmpDir, fakeGithub } = require('../test-support/helpers');
const { classifyMergedPR, buildCandidate, processMerged, candidateId, draftTitle } = require('../src/learning');
const { parseMergedPullRequest } = require('../src/webhook');

const TOKEN = 'a-long-admin-token-123';
const mergedPayload = (o = {}) => ({
  action: 'closed',
  pull_request: {
    number: 218, merged: true, title: 'Revert "Cache user sessions in memory"', body: 'Reverts acme/api#201.\n\nMemory doubled.',
    user: { login: 'priya-n' }, head: { ref: 'revert-201-cache', sha: 'd'.repeat(40) }, labels: [], merged_at: '2026-12-23T08:40:00Z',
    html_url: 'https://github.com/acme/api/pull/218', ...o,
  },
  repository: { name: 'api', owner: { login: 'acme' } },
});

test('classifier: incident wins over revert and hotfix; all matched reasons are about the winner', () => {
  const c = classifyMergedPR({ title: 'Revert "x"', body: 'See incident #41', headRef: 'hotfix/x', labels: ['sev1'] });
  assert.equal(c.signal, 'incident');
  assert.ok(c.reasons.length >= 2);
});

test('classifier: reverts, hotfixes and incident fixes are found; ordinary and look-alike PRs are not', () => {
  assert.equal(classifyMergedPR({ title: 'Revert "Add cache"', body: 'Reverts acme/api#201.' }).revertsPr, 201);
  assert.equal(classifyMergedPR({ title: 'x', headRef: 'revert-9-foo' }).signal, 'revert');
  assert.equal(classifyMergedPR({ title: 'x', labels: ['Hotfix'] }).signal, 'hotfix');
  assert.equal(classifyMergedPR({ title: 'Hotfix: null check' }).signal, 'hotfix');
  assert.equal(classifyMergedPR({ title: 'x', labels: ['outage'] }).signal, 'incident');
  for (const t of ['Fix hotfixes docs', 'Update README', 'Reverting to the old style guide', 'Add incident dashboard', 'Prevent reverts of config']) {
    assert.equal(classifyMergedPR({ title: t }).signal, null, t);
  }
});

test('draft: title, type, severity; the resolution is left empty for a person to write', () => {
  const pr = parseMergedPullRequest(mergedPayload());
  const c = buildCandidate({ pr, cls: classifyMergedPR(pr), files: [] });
  assert.equal(c.draft.title, 'Reverted: Cache user sessions in memory');
  assert.equal(c.draft.type, 'incident');
  assert.equal(c.draft.severity, 'warning');
  assert.equal(c.draft.resolution, '');
  assert.equal(c.draft.date, '2026-12-23');
  assert.equal(c.status, 'pending');
  assert.equal(draftTitle('hotfix', '[Hotfix] fix NPE'), 'Hotfix: fix NPE');
  assert.equal(draftTitle('revert', 'Revert: fix auth timeout'), 'Reverted: fix auth timeout');
  assert.equal(draftTitle('revert', 'Revert - fix auth timeout'), 'Reverted: fix auth timeout');
  assert.equal(draftTitle('revert', 'Revert "Add cache"'), 'Reverted: Add cache');
  assert.equal(draftTitle('revert', 'Reverted: Add cache'), 'Reverted: Add cache');
  assert.equal(candidateId(pr), 'acme__api__218');
});

test('draft: lockfiles and images are dropped, files are sorted by churn, secrets in the body are redacted', () => {
  const pr = parseMergedPullRequest(mergedPayload({ body: 'Reverts acme/api#201.\ntoken ghp_abcdefghijklmnopqrstuvwxyz0123456789 leaked\nOK' }));
  const files = [
    { filename: 'package-lock.json', additions: 500, deletions: 400 },
    { filename: 'src/small.js', additions: 1, deletions: 1 },
    { filename: 'src/big.js', additions: 50, deletions: 20 },
    { filename: 'logo.png', additions: 0, deletions: 0 },
    { filename: 'dist/app.min.js', additions: 9, deletions: 9 },
  ];
  const c = buildCandidate({ pr, cls: classifyMergedPR(pr), files });
  assert.deepEqual(c.draft.files, ['src/big.js', 'src/small.js']);
  assert.doesNotMatch(JSON.stringify(c), /ghp_abcdef/);
});

test('parseMergedPullRequest: only merged closes count; bad URLs and repos are rejected', () => {
  assert.equal(parseMergedPullRequest(mergedPayload({ merged: false })), null);
  assert.equal(parseMergedPullRequest({ ...mergedPayload(), action: 'opened' }), null);
  assert.equal(parseMergedPullRequest(mergedPayload({ html_url: 'javascript:alert(1)' })).url, null);
  const bad = mergedPayload(); bad.repository.name = '../x';
  assert.equal(parseMergedPullRequest(bad), null);
});

test('processMerged: ignores ordinary PRs, creates once, reports duplicates, survives a file-fetch failure', async () => {
  const stored = new Map();
  const store = { get: (id) => stored.get(id), add: (c) => { if (stored.has(c.id)) return false; stored.set(c.id, c); return true; } };
  const ok = { getPRFiles: async () => ({ files: [{ filename: 'src/a.js', additions: 3, deletions: 1 }] }) };
  assert.deepEqual(await processMerged(mergedPayload({ title: 'Update docs', body: '', head: { ref: 'docs' } }), { githubClient: ok, store }), { status: 'ignored', reason: 'no-signal' });
  const r1 = await processMerged(mergedPayload(), { githubClient: ok, store });
  assert.equal(r1.status, 'created');
  assert.deepEqual(r1.candidate.draft.files, ['src/a.js']);
  assert.equal((await processMerged(mergedPayload(), { githubClient: ok, store })).status, 'duplicate');
  const failing = { getPRFiles: async () => { throw Object.assign(new Error('boom'), { status: 500 }); } };
  const r2 = await processMerged(mergedPayload({ number: 300 }), { githubClient: failing, store });
  assert.equal(r2.status, 'created');
  assert.match(r2.candidate.note, /could not be fetched/);
  await assert.rejects(processMerged({ action: 'closed' }, { githubClient: ok, store }), /Malformed/);
});

test('candidateStore: persists, never drops pending ones, decides once, quarantines a corrupt file', async () => {
  const dir = tmpDir();
  const r = await runNode(`
    const s = require('./src/candidateStore');
    const mk = (i, status = 'pending') => ({ id: 'o__r__' + i, status, draft: {} });
    for (let i = 0; i < 230; i++) s.add(mk(i, i % 2 ? 'pending' : 'pending'));
    const pendingAfter = s.counts().pending;
    const first = s.decide('o__r__5', 'rejected', { decision: 'no' });
    const again = s.decide('o__r__5', 'approved', {});
    const missing = s.decide('nope', 'approved', {});
    s._reset();
    const reloaded = s.get('o__r__5');
    console.log('RESULT:' + JSON.stringify({ pendingAfter, first: first && first.status, again, missing, reloaded: reloaded && reloaded.status }));
  `, { DATA_DIR: dir });
  assert.equal(r.json.pendingAfter, 230, 'pending candidates are never evicted');
  assert.equal(r.json.first, 'rejected');
  assert.equal(r.json.again, null);
  assert.equal(r.json.missing, null);
  assert.equal(r.json.reloaded, 'rejected');

  const dir2 = tmpDir();
  fs.writeFileSync(path.join(dir2, 'candidates.json'), '{not json');
  const r2 = await runNode(`const s = require('./src/candidateStore'); console.log('RESULT:' + JSON.stringify({ n: s.list().length }));`, { DATA_DIR: dir2 });
  assert.equal(r2.json.n, 0);
  assert.ok(fs.readdirSync(dir2).some((f) => f.startsWith('candidates.json.') ), 'corrupt file is kept aside');
});

// ── Whole flow in one process: webhook -> candidate -> approve -> next review matches ──
test('end to end: a merged revert becomes a candidate, approval makes a memory, the next PR on that file is warned', async () => {
  const gh = await fakeGithub({
    filesByPr: {
      218: [{ filename: 'src/cache/session.js', status: 'modified', additions: 5, deletions: 30, patch: '@@ -1,3 +1,3 @@\n a\n-b\n+c\n d' }, { filename: 'package-lock.json', status: 'modified', additions: 9, deletions: 9 }],
      230: [{ filename: 'src/cache/session.js', status: 'modified', additions: 2, deletions: 1, patch: '@@ -10,3 +10,4 @@ function getSession() {\n x\n-y\n+z\n+w\n q' }],
    },
  });
  const dir = tmpDir();
  try {
    const r = await runNode(`
      const crypto = require('crypto');
      const { createApp } = require('./src/app');
      const app = createApp();
      const server = app.listen(0, '127.0.0.1', async () => {
        const base = 'http://127.0.0.1:' + server.address().port;
        const j = async (m, p, o = {}) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(o.token ? { authorization: 'Bearer ' + o.token } : {}), ...(o.headers || {}) }, body: o.raw ?? (o.body ? JSON.stringify(o.body) : undefined) }); let json = null; try { json = await r.json(); } catch (_) {} return { status: r.status, json }; };
        const payload = ${JSON.stringify(mergedPayload())};
        const raw = JSON.stringify(payload);
        const sig = 'sha256=' + crypto.createHmac('sha256', 'whsec').update(raw).digest('hex');
        const hook = (d) => j('POST', '/webhook', { raw, headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': sig, 'x-github-delivery': d } });
        const out = {};
        out.hook1 = (await hook('d1')).status;
        for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 50)); if ((await j('GET', '/api/candidates')).json.length) break; }
        out.hook2 = (await hook('d2')).status; // redelivery of the same merge
        await new Promise((r) => setTimeout(r, 300));
        let list = (await j('GET', '/api/candidates')).json;
        out.count = list.length; out.files = list[0].draft.files; out.pending = list[0].status;
        const id = list[0].id;
        out.noToken = (await j('POST', '/api/candidates/' + id + '/approve', { body: {} })).status;
        out.noResolution = (await j('POST', '/api/candidates/' + id + '/approve', { token: '${TOKEN}', body: {} })).status;
        const ok = await j('POST', '/api/candidates/' + id + '/approve', { token: '${TOKEN}', body: { edits: { resolution: 'Rolled back; sessions move to Redis first.', functions: ['getSession'], severity: 'critical' } } });
        out.approve = ok.status; out.memTitle = ok.json.memory.title;
        out.again = (await j('POST', '/api/candidates/' + id + '/approve', { token: '${TOKEN}', body: {} })).status;
        out.reject = (await j('POST', '/api/candidates/' + id + '/reject', { token: '${TOKEN}', body: {} })).status;
        out.missing = (await j('POST', '/api/candidates/nope/approve', { token: '${TOKEN}', body: {} })).status;
        const { processPR } = require('./src/agentCore');
        const rec = await processPR({ action: 'opened', pull_request: { number: 230, title: 'Tweak sessions', user: { login: 'dev' }, head: { sha: 'e'.repeat(40) } }, repository: { name: 'api', owner: { login: 'acme' } } });
        out.review = { severity: rec.severity, memories: rec.memories.map((m) => m.title), posted: rec.commentPosted };
        server.close(); console.log('RESULT:' + JSON.stringify(out)); setTimeout(() => process.exit(0), 50);
      });`, { DATA_DIR: dir, ADMIN_TOKEN: TOKEN, GITHUB_WEBHOOK_SECRET: 'whsec', GITHUB_API_URL: gh.url, GITHUB_TOKEN: 'ghp_test' }, { timeout: 30000 });
    assert.equal(r.code, 0, r.stderr);
    const o = r.json;
    assert.equal(o.hook1, 202);
    assert.equal(o.count, 1, 'a redelivered merge makes one candidate');
    assert.deepEqual(o.files, ['src/cache/session.js']);
    assert.equal(o.noToken, 401);
    assert.equal(o.noResolution, 422, 'a resolution is required');
    assert.equal(o.approve, 200);
    assert.equal(o.again, 409);
    assert.equal(o.reject, 409);
    assert.equal(o.missing, 404);
    assert.ok(o.review.memories.includes(o.memTitle), JSON.stringify(o.review));
    assert.equal(o.review.severity, 'critical');
    assert.equal(o.review.posted, true);
    assert.ok(gh.posts().length >= 1);
  } finally { await gh.close(); }
});

test('webhook: a PR closed without merging creates nothing', async () => {
  const dir = tmpDir();
  const r = await runNode(`
    const crypto = require('crypto');
    const { createApp } = require('./src/app');
    const server = createApp().listen(0, '127.0.0.1', async () => {
      const base = 'http://127.0.0.1:' + server.address().port;
      const raw = JSON.stringify(${JSON.stringify(mergedPayload({ merged: false }))});
      const sig = 'sha256=' + crypto.createHmac('sha256', 'whsec').update(raw).digest('hex');
      const res = await fetch(base + '/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': sig }, body: raw });
      const text = await res.text();
      await new Promise((r) => setTimeout(r, 200));
      const list = await (await fetch(base + '/api/candidates')).json();
      server.close(); console.log('RESULT:' + JSON.stringify({ status: res.status, text, n: list.length })); setTimeout(() => process.exit(0), 50);
    });`, { DATA_DIR: dir, GITHUB_WEBHOOK_SECRET: 'whsec' });
  assert.equal(r.json.status, 200);
  assert.match(r.json.text, /without merging/);
  assert.equal(r.json.n, 0);
});
