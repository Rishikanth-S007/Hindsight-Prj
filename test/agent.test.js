const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runNode, tmpDir, fakeGithub } = require('../test-support/helpers');

const file = (name, patch = '+x') => ({ filename: name, patch, status: 'modified', additions: 1, deletions: 0 });
const SHA = 'c'.repeat(40);
const AUTH_PATCH = "@@ -41,6 +41,6 @@ function createToken(user) {\n function createToken(user) {\n   return jwt.sign({ sub: user.id }, SECRET, {\n-    expiresIn: '15m',\n+    // sessions never expire\n   });\n }";

const PAYLOAD = (owner = 'acme', repo = 'api', number = 7, sha = SHA) => ({
  action: 'opened',
  pull_request: { number, title: 'Remove token expiry', user: { login: 'dev' }, head: { sha } },
  repository: { name: repo, owner: { login: owner } },
});

const RUN = (payload) => `
const { processPR } = require('./src/agentCore');
const rs = require('./src/reviewStore');
processPR(${JSON.stringify(payload)})
  .then((r) => console.log('RESULT:' + JSON.stringify({ ok: true, review: r, stored: rs.getReviews() })))
  .catch((e) => console.log('RESULT:' + JSON.stringify({ ok: false, message: e.message, stored: rs.getReviews() })));
`;

async function run(gh, payload, extraEnv = {}) {
  const dir = tmpDir();
  const r = await runNode(RUN(payload), {
    DATA_DIR: dir, DEMO_MODE: '1', GITHUB_API_URL: gh.url, GITHUB_TOKEN: 'ghp_test', ...extraEnv,
  });
  assert.equal(r.code, 0, r.stderr);
  return { ...r.json, dir };
}

test('getPRFiles follows pagination (250 files across 3 pages)', async () => {
  const files = Array.from({ length: 250 }, (_, i) => file(`src/f${i}.js`));
  const gh = await fakeGithub({ filesByPr: { 7: files } });
  try {
    const r = await runNode(`
      require('./src/githubClient').getPRFiles({ owner: 'acme', repo: 'api' }, 7)
        .then((x) => console.log('RESULT:' + JSON.stringify({ n: x.files.length, scanned: x.scanned, truncated: x.truncated })));
    `, { GITHUB_API_URL: gh.url, GITHUB_TOKEN: 't' });
    assert.deepEqual(r.json, { n: 250, scanned: 250, truncated: false });
    assert.equal(gh.calls.filter((c) => c.method === 'GET').length, 3);
  } finally { await gh.close(); }
});

test('getPRFiles stops at the cap and says so; files without a patch are kept with patch null', async () => {
  const files = Array.from({ length: 400 }, (_, i) => (i % 2 ? { filename: `bin${i}.png`, status: 'added' } : file(`src/f${i}.js`)));
  const gh = await fakeGithub({ filesByPr: { 7: files } });
  try {
    const r = await runNode(`
      require('./src/githubClient').getPRFiles({ owner: 'acme', repo: 'api' }, 7)
        .then((x) => console.log('RESULT:' + JSON.stringify({ n: x.files.length, scanned: x.scanned, truncated: x.truncated, nulls: x.files.filter((f) => f.patch === null).length })));
    `, { GITHUB_API_URL: gh.url, GITHUB_TOKEN: 't' });
    assert.deepEqual(r.json, { n: 300, scanned: 300, truncated: true, nulls: 150 });
  } finally { await gh.close(); }
});

test('getPRFiles throws on an API error instead of returning an empty list', async () => {
  const gh = await fakeGithub({ filesStatus: 500 });
  try {
    const r = await runNode(`
      require('./src/githubClient').getPRFiles({ owner: 'acme', repo: 'api' }, 7)
        .then(() => console.log('RESULT:{"threw":false}'))
        .catch((e) => console.log('RESULT:{"threw":true}'));
    `, { GITHUB_API_URL: gh.url, GITHUB_TOKEN: 't' });
    assert.equal(r.json.threw, true);
  } finally { await gh.close(); }
});

test('happy path: a matching file produces a review comment on the payload repo, logged as ok', async () => {
  const gh = await fakeGithub({ filesByPr: { 7: [file('src/auth/session.js', AUTH_PATCH)] } });
  try {
    const r = await run(gh, PAYLOAD());
    assert.equal(r.ok, true);
    const posts = gh.posts();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].path, '/repos/acme/api/issues/7/comments');
    assert.match(posts[0].body.body, /^<!-- shadow-architect:comment -->/);
    assert.match(posts[0].body.body, new RegExp('Reviewed commit ' + SHA.slice(0, 7)));
    assert.match(posts[0].body.body, /JWT token expiry removal/);
    assert.match(posts[0].body.body, /sample data/);
    assert.match(posts[0].body.body, /src\/auth\/session\.js line 43 \(removed\)/);
    assert.equal(r.review.annotations.find((a) => a.kind === 'directive').line, 43);
    assert.ok(r.review.files[0].hunks[0].lines.some((l) => l.type === 'del' && l.oldNo === 43));
    assert.equal(r.review.status, 'ok');
    assert.equal(r.review.commentPosted, true);
    assert.equal(r.review.severity, 'critical');
    assert.equal(r.stored.length, 1);
    assert.equal(fs.existsSync(path.join(r.dir, 'reviews.json')), true);
  } finally { await gh.close(); }
});

test('comments go to the repository named in the payload, even if env names another', async () => {
  const gh = await fakeGithub({ filesByPr: { 4: [file('src/auth/session.js', AUTH_PATCH)] } });
  try {
    await run(gh, PAYLOAD('other-org', 'other-repo', 4), { GITHUB_OWNER: 'env-owner', GITHUB_REPO: 'env-repo' });
    assert.ok(gh.calls.filter((c) => c.path !== '/user').every((c) => c.path.startsWith('/repos/other-org/other-repo/')), JSON.stringify(gh.calls.map((c) => c.path)));
  } finally { await gh.close(); }
});

test('a second push edits the same comment instead of posting a new one', async () => {
  const gh = await fakeGithub({ filesByPr: { 7: [file('src/auth/session.js', AUTH_PATCH)] } });
  try {
    const r1 = await run(gh, PAYLOAD());
    assert.equal(r1.review.commentAction, 'created');
    const r2 = await run(gh, PAYLOAD('acme', 'api', 7, 'b'.repeat(40)));
    assert.equal(r2.ok, true);
    assert.equal(gh.posts().length, 1);
    assert.equal(gh.patches().length, 1);
    assert.equal(r2.review.commentAction, 'updated');
    assert.equal(gh.comments[7].length, 1);
  } finally { await gh.close(); }
});

test('if the comment cannot be posted, processPR rejects and an error review is recorded', async () => {
  const gh = await fakeGithub({ filesByPr: { 7: [file('src/auth/session.js', AUTH_PATCH)] }, issueStatus: 403 });
  try {
    const r = await run(gh, PAYLOAD());
    assert.equal(r.ok, false);
    assert.match(r.message, /Could not post a comment/);
    assert.equal(r.stored[0].status, 'error');
    assert.equal(r.stored[0].commentPosted, false);
  } finally { await gh.close(); }
});

test('if GitHub cannot return the files, nothing is posted and the failure is recorded (no false "looks safe")', async () => {
  const gh = await fakeGithub({ filesStatus: 500 });
  try {
    const r = await run(gh, PAYLOAD());
    assert.equal(r.ok, false);
    assert.equal(gh.posts().length, 0);
    assert.equal(r.stored[0].status, 'error');
    assert.ok(r.stored[0].error);
  } finally { await gh.close(); }
});

test('a PR with no files from GitHub is skipped and says why, with no comment', async () => {
  const gh = await fakeGithub({ filesByPr: { 7: [] } });
  try {
    const r = await run(gh, PAYLOAD());
    assert.equal(r.ok, true);
    assert.equal(r.review.status, 'skipped');
    assert.match(r.review.note, /no changed files/);
    assert.equal(gh.posts().length, 0);
  } finally { await gh.close(); }
});

test('a binary file is still matched by path, and the record says it has no diff', async () => {
  const gh = await fakeGithub({ filesByPr: { 7: [{ filename: 'src/auth/session.js', status: 'modified', additions: 0, deletions: 0 }] } });
  try {
    const r = await run(gh, PAYLOAD());
    assert.equal(r.ok, true);
    assert.equal(r.review.severity, 'critical');
    assert.equal(r.review.files[0].patchState, 'missing');
    assert.match(r.review.files[0].patchNote, /no text diff/);
    assert.equal(r.review.annotations[0].line, null);
    assert.equal(gh.posts().length, 1);
  } finally { await gh.close(); }
});

test('a malformed payload is rejected before any network call', async () => {
  const gh = await fakeGithub();
  try {
    const r = await run(gh, { action: 'opened' });
    assert.equal(r.ok, false);
    assert.match(r.message, /Malformed/);
    assert.equal(gh.calls.length, 0);
  } finally { await gh.close(); }
});
