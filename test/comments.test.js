const test = require('node:test');
const assert = require('node:assert/strict');
const { runNode, fakeGithub } = require('../test-support/helpers');

const MARK = '<!-- shadow-architect:comment -->';
const REF = { owner: 'acme', repo: 'api' };

// Runs several upsertComment calls in ONE process (so the login cache behaves like production).
async function upserts(gh, bodies, prNumber = 7) {
  const r = await runNode(`
    const g = require('./src/githubClient');
    (async () => {
      const out = [];
      for (const b of ${JSON.stringify(bodies)}) {
        try { out.push(await g.upsertComment(${JSON.stringify(REF)}, ${prNumber}, b)); } catch (e) { out.push({ error: e.message }); }
      }
      console.log('RESULT:' + JSON.stringify(out));
    })();`, { GITHUB_API_URL: gh.url, GITHUB_TOKEN: 'ghp_test' });
  assert.equal(r.code, 0, r.stderr);
  return r.json;
}

test('upsert: created, then updated, then unchanged when the text is identical', async () => {
  const gh = await fakeGithub();
  try {
    const out = await upserts(gh, [`${MARK}\nfirst`, `${MARK}\nsecond`, `${MARK}\nsecond`]);
    assert.deepEqual(out.map((o) => o.action), ['created', 'updated', 'unchanged']);
    assert.equal(gh.posts().length, 1);
    assert.equal(gh.patches().length, 1);
    assert.equal(gh.comments[7].length, 1);
    assert.match(gh.comments[7][0].body, /second/);
  } finally { await gh.close(); }
});

test('upsert: a comment with the marker from someone else is never edited, a new one is posted', async () => {
  const gh = await fakeGithub({ seedComments: { 7: [{ id: 5, body: `${MARK}\nspoof`, user: { login: 'mallory', type: 'User' } }] } });
  try {
    const out = await upserts(gh, [`${MARK}\nreal`]);
    assert.equal(out[0].action, 'created');
    assert.equal(gh.patches().length, 0);
    assert.equal(gh.comments[7].find((c) => c.id === 5).body, `${MARK}\nspoof`);
  } finally { await gh.close(); }
});

test('upsert: a personal-token bot is recognised by its login, a marker-less bot comment is ignored', async () => {
  const gh = await fakeGithub({
    botType: 'User', login: 'rishi-bot',
    seedComments: { 7: [
      { id: 2, body: `${MARK}\nold`, user: { login: 'rishi-bot', type: 'User' } },
      { id: 1, body: 'Thanks for the PR', user: { login: 'rishi-bot', type: 'User' } },
    ] },
  });
  try {
    const out = await upserts(gh, [`${MARK}\nnew`]);
    assert.equal(out[0].action, 'updated');
    assert.equal(out[0].id, 2);
    assert.equal(gh.comments[7].find((c) => c.id === 1).body, 'Thanks for the PR');
  } finally { await gh.close(); }
});

test('upsert: finds its comment on a later page of a long thread', async () => {
  const filler = Array.from({ length: 120 }, (_, i) => ({ id: 1000 + i, body: 'chat ' + i, user: { login: 'someone', type: 'User' } }));
  const gh = await fakeGithub({ seedComments: { 7: [{ id: 9, body: `${MARK}\nold`, user: { login: 'shadow-architect[bot]', type: 'Bot' } }, ...filler] } });
  try {
    const out = await upserts(gh, [`${MARK}\nnew`]);
    assert.equal(out[0].action, 'updated');
    assert.equal(gh.posts().length, 0);
  } finally { await gh.close(); }
});

test('upsert: if listing or editing fails it falls back to a new comment; if posting fails it throws', async () => {
  const seeded = { 7: [{ id: 9, body: `${MARK}\nold`, user: { login: 'shadow-architect[bot]', type: 'Bot' } }] };
  for (const opts of [{ listStatus: 500 }, { patchStatus: 403 }]) {
    const gh = await fakeGithub({ ...opts, seedComments: seeded });
    try {
      const out = await upserts(gh, [`${MARK}\nnew`]);
      assert.equal(out[0].action, 'created', JSON.stringify(opts));
    } finally { await gh.close(); }
  }
  const gh = await fakeGithub({ issueStatus: 403 });
  try {
    const out = await upserts(gh, [`${MARK}\nnew`]);
    assert.ok(out[0].error, 'a failed post is an error, never a silent success');
  } finally { await gh.close(); }
});

test('upsert: GET /user failing (an app token) still works through the bot type', async () => {
  const gh = await fakeGithub({ userStatus: 403, seedComments: { 7: [{ id: 9, body: `${MARK}\nold`, user: { login: 'my-app[bot]', type: 'Bot' } }] } });
  try {
    const out = await upserts(gh, [`${MARK}\nnew`]);
    assert.equal(out[0].action, 'updated');
  } finally { await gh.close(); }
});
