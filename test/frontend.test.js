// Frontend flows, run in jsdom against the real public/index.html and public/app.js.
// fetch is stubbed; layout (pixel positions) is not testable in jsdom and is checked by screenshot instead.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { buildReviews, previewStatus, buildCandidates } = require('../scripts/build-fixtures');
const { sampleMemories } = require('../src/sampleMemories');

const PUBLIC = path.join(__dirname, '..', 'public');
const HTML = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8').replace(/<script[^>]*src=[^>]*><\/script>/g, '');
const APP = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const sample = (name) => JSON.parse(fs.readFileSync(path.join(PUBLIC, 'sample', name + '.json'), 'utf8'));

function respond(body, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

async function open({ search = '', hash = '', routes = {} } = {}) {
  const dom = new JSDOM(HTML, { url: `http://localhost/${search}${hash}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const calls = [];
  w.fetch = (url) => {
    calls.push(url);
    if (Object.prototype.hasOwnProperty.call(routes, url)) {
      const r = routes[url];
      return r instanceof Error ? Promise.reject(r) : respond(r.body, r.status);
    }
    return Promise.reject(new Error('no route ' + url));
  };
  if (w.document.readyState === 'loading') await new Promise((r) => w.addEventListener('load', r));
  w.eval(APP);
  await w.ShadowArchitect.ready;
  return { w, d: w.document, calls, close: () => w.close() };
}

const TOKEN_FOR_TEST = 'tok-not-stored-1234567890';
const previewRoutes = () => ({
  'sample/status.json': { body: sample('status') },
  'sample/reviews.json': { body: sample('reviews') },
  'sample/memories.json': { body: sample('memories') },
  'sample/candidates.json': { body: sample('candidates') },
});

test('?preview=1 loads bundled samples, says so, and never calls the API', async () => {
  const { w, d, calls, close } = await open({ search: '?preview=1', routes: previewRoutes() });
  assert.ok(!calls.some((c) => c.startsWith('api/')));
  assert.match(d.getElementById('strip').textContent, /Preview: showing bundled sample data/);
  assert.match(d.getElementById('strip').textContent, /Sample data: 12 fictional memories/);
  assert.match(d.getElementById('strip').textContent, /Hindsight not connected/);
  assert.equal(d.getElementById('count-reviews').textContent, '4');
  assert.equal(d.getElementById('count-memory').textContent, '12');
  close();
});

test('the newest critical review opens first with verdict, notes anchored to lines', async () => {
  const { d, close } = await open({ search: '?preview=1', routes: previewRoutes() });
  const view = d.getElementById('view');
  assert.match(view.querySelector('.verdict').textContent, /Critical/);
  assert.ok(view.querySelectorAll('.fileblock').length >= 1);
  assert.ok(view.querySelectorAll('.note').length >= 2);
  assert.ok(view.querySelector('.diff .ln, .diff tr, .diff div'), 'diff lines rendered');
  assert.match(view.textContent, /Resolution:/);
  assert.doesNotMatch(view.textContent, /Safer path:/, 'samples have no safer path, so none is invented from the resolution');
  assert.match(view.querySelector('.crumb').textContent, /sample review/);
  close();
});

test('a file with no patch shows the honest no-diff note and keeps path-level notes', async () => {
  const reviews = sample('reviews');
  const r = reviews.find((x) => x.files.some((f) => f.patchState === 'missing'));
  assert.ok(r, 'fixture set must include a patchless file');
  const { d, close } = await open({ search: '?preview=1', hash: '#/reviews/' + encodeURIComponent(r.id), routes: previewRoutes() });
  const note = d.querySelector('.nodiff');
  assert.ok(note, 'no-diff block present');
  assert.match(note.textContent, /no text diff|matched by path/i);
  close();
});

test('a clear review says nothing matched and never claims the change is safe', async () => {
  const reviews = sample('reviews');
  const clear = reviews.find((x) => x.severity === 'clear');
  const { d, close } = await open({ search: '?preview=1', hash: '#/reviews/' + encodeURIComponent(clear.id), routes: previewRoutes() });
  const text = d.getElementById('view').textContent;
  assert.match(d.querySelector('.verdict').textContent, /Nothing matched/i);
  assert.doesNotMatch(text, /looks safe|safe to merge/i);
  close();
});

test('server text is rendered as text: HTML in titles, memories and files cannot inject elements', async () => {
  const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
  const reviews = sample('reviews');
  reviews[0].prTitle = evil;
  reviews[0].prAuthor = evil;
  reviews[0].memories[0].title = evil;
  reviews[0].memories[0].description = evil;
  reviews[0].files[0].path = evil;
  const memories = sample('memories');
  memories[0].title = evil;
  const routes = previewRoutes();
  routes['sample/reviews.json'] = { body: reviews };
  routes['sample/memories.json'] = { body: memories };
  const { w, d, close } = await open({ search: '?preview=1', routes });
  assert.equal(d.querySelector('#view img'), null);
  assert.equal(d.querySelector('#view script'), null);
  assert.ok(d.getElementById('view').textContent.includes('<img src=x'));
  w.location.hash = '#/memory';
  w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  assert.equal(d.querySelector('#view img'), null);
  assert.notEqual(w.__pwned, 1);
  close();
});

test('live mode reads the API and shows no preview notice', async () => {
  const routes = {
    'api/status': { body: { ...sample('status'), memories: { source: 'file', count: 1, sampleData: false }, hindsight: { mode: 'local-only' }, groq: { configured: false } } },
    'api/reviews': { body: [] },
    'api/memories': { body: [] },
  };
  const { d, close } = await open({ routes });
  assert.doesNotMatch(d.getElementById('strip').textContent, /Preview/);
  assert.match(d.getElementById('view').textContent, /No reviews yet/);
  assert.match(d.getElementById('view').textContent, /npm run demo/);
  close();
});

test('an unreachable server falls back to samples with a plain banner, not silence', async () => {
  const routes = { ...previewRoutes(), 'api/status': new Error('offline') };
  const { d, close } = await open({ routes });
  assert.match(d.getElementById('strip').textContent, /Could not reach the server, so this is bundled sample data/);
  assert.ok(d.querySelectorAll('.note').length >= 2);
  close();
});

test('a server error (500) is treated like unreachable, not rendered as empty data', async () => {
  const routes = { ...previewRoutes(), 'api/status': { status: 500, body: {} }, 'api/reviews': { body: [] }, 'api/memories': { body: [] } };
  const { d, close } = await open({ routes });
  assert.match(d.getElementById('strip').textContent, /Could not reach the server/);
  close();
});

test('memory bank lists newest first, labels sample data, and filters by text and file', async () => {
  const { w, d, close } = await open({ search: '?preview=1', hash: '#/memory', routes: previewRoutes() });
  const rows = () => [...d.querySelectorAll('#view ul.memories > li')].filter((li) => li.querySelector('summary'));
  assert.equal(rows().length, 12);
  assert.match(d.getElementById('view').textContent, /fictional sample data/);
  const expected = [...sample('memories')].sort((x, y) => String(y.date).localeCompare(String(x.date))).map((m) => m.title);
  const shown = rows().map((r) => r.querySelector('summary').textContent);
  expected.forEach((t, i) => assert.ok(shown[i].includes(t), 'row ' + i + ' should be ' + t));
  const input = d.getElementById('filter');
  input.value = 'rate limiter';
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(rows().length, 1);
  assert.match(d.getElementById('view').textContent, /Showing 1 of 12/);
  input.value = 'zzz-nothing';
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(rows().length, 0);
  close();
});

test('status page is honest: sample data, local-only Hindsight, missing Groq key', async () => {
  const { d, close } = await open({ search: '?preview=1', hash: '#/status', routes: previewRoutes() });
  const text = d.getElementById('view').textContent;
  assert.match(text, /sample/i);
  assert.match(text, /not connected|local/i);
  assert.doesNotMatch(text, /Watching for PRs/);
  assert.equal(d.querySelector('nav a[aria-current="page"]').dataset.route, 'status');
  close();
});

test('every severity is shown with a word and a shape, not colour alone', async () => {
  const { d, close } = await open({ search: '?preview=1', routes: previewRoutes() });
  for (const mark of d.querySelectorAll('.mark')) {
    assert.ok(mark.getAttribute('aria-label'), 'mark has a text label');
    assert.match(mark.className, /mark-(crit|warn|info|clear)/);
  }
  close();
});

test('app source never uses innerHTML or Google Fonts', () => {
  assert.doesNotMatch(APP, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8') + fs.readFileSync(path.join(PUBLIC, 'styles.css'), 'utf8');
  assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/);
});

test('bundled public/sample/*.json match freshly generated fixtures (preview is not stale)', () => {
  const candidates = buildCandidates();
  const fresh = { reviews: buildReviews(sampleMemories), memories: sampleMemories, candidates, status: previewStatus(sampleMemories, candidates) };
  for (const name of ['reviews', 'memories', 'candidates', 'status']) {
    assert.deepEqual(sample(name), JSON.parse(JSON.stringify(fresh[name])), name + '.json is stale: run npm run fixtures');
  }
});

test('a reflection is shown labelled, as text, and a skipped or failed one gets one honest line', async () => {
  const reviews = sample('reviews');
  reviews[0].reflection = { status: 'ok', text: '<b>bold</b> Check expiry.', basedOn: ['JWT <i>incident</i>'], budget: 'low' };
  reviews[1].reflection = { status: 'failed', reason: 'HTTP 500' };
  reviews[2].reflection = { status: 'skipped', reason: 'no-signal' };
  const routes = previewRoutes();
  routes['sample/reviews.json'] = { body: reviews };
  const open1 = await open({ search: '?preview=1', hash: '#/reviews/' + encodeURIComponent(reviews[0].id), routes });
  const box = open1.d.querySelector('.reflection');
  assert.ok(box);
  assert.match(box.querySelector('h2').textContent, /Hindsight reflection/);
  assert.match(box.textContent, /does not change the verdict/);
  assert.ok(box.textContent.includes('<b>bold</b> Check expiry.'));
  assert.equal(box.querySelector('b, i'), null);
  assert.match(box.textContent, /Based on: JWT <i>incident<\/i>/);
  open1.close();

  const failed = await open({ search: '?preview=1', hash: '#/reviews/' + encodeURIComponent(reviews[1].id), routes });
  assert.match(failed.d.querySelector('.reflection-note').textContent, /reflection failed \(HTTP 500\). The matches below are unaffected/);
  assert.equal(failed.d.querySelector('.reflection'), null);
  failed.close();

  const skipped = await open({ search: '?preview=1', hash: '#/reviews/' + encodeURIComponent(reviews[2].id), routes });
  assert.match(skipped.d.querySelector('.reflection-note').textContent, /no credit was spent/);
  skipped.close();
});

test('a review without a reflection field (samples, older records) shows no reflection UI', async () => {
  const { d, close } = await open({ search: '?preview=1', routes: previewRoutes() });
  assert.equal(d.querySelector('.reflection, .reflection-note'), null);
  close();
});

test('the status page explains reflect limits when connected and when off', async () => {
  const status = { ...sample('status'), hindsight: { mode: 'connected', reflect: { enabled: true, usedToday: 3, dailyCap: 10, budget: 'low' } } };
  const routes = previewRoutes();
  routes['sample/status.json'] = { body: status };
  const on = await open({ search: '?preview=1', hash: '#/status', routes });
  assert.match(on.d.getElementById('view').textContent, /On, 3 of 10 used today/);
  assert.match(on.d.getElementById('view').textContent, /billed by Hindsight/);
  on.close();
  const off = await open({ search: '?preview=1', hash: '#/status', routes: previewRoutes() });
  assert.match(off.d.getElementById('view').textContent, /Hindsight reflection/);
  assert.match(off.d.getElementById('view').textContent, /Needs a Hindsight connection/);
  off.close();
});

test('each review says whether a model wrote its summary, and why not', async () => {
  const reviews = sample('reviews');
  reviews[0].summary = { status: 'ok', model: 'openai/gpt-oss-120b' };
  reviews[1].summary = { status: 'failed', reason: 'cooling-down' };
  reviews[2].summary = { status: 'failed', reason: 'HTTP 429' };
  reviews[3].summary = { status: 'skipped', reason: 'not-configured' };
  const routes = previewRoutes();
  routes['sample/reviews.json'] = { body: reviews };
  const tagText = async (i) => {
    const o = await open({ search: '?preview=1', hash: '#/reviews/' + encodeURIComponent(reviews[i].id), routes });
    const t = o.d.querySelector('.tags, .meta')?.textContent || o.d.getElementById('view').textContent;
    o.close();
    return t;
  };
  assert.match(await tagText(0), /Summary by openai\/gpt-oss-120b/);
  assert.match(await tagText(1), /No summary: summary service cooling down/);
  assert.match(await tagText(2), /No summary: HTTP 429/);
  assert.match(await tagText(3), /No summary: Groq not set/);
});

test('the status page shows Groq usage, cool-down and failure states in plain words', async () => {
  const withGroq = (groq) => ({ 'sample/status.json': { body: { ...sample('status'), groq } }, 'sample/reviews.json': { body: sample('reviews') }, 'sample/memories.json': { body: sample('memories') } });
  const text = async (groq) => {
    const o = await open({ search: '?preview=1', hash: '#/status', routes: withGroq(groq) });
    const t = o.d.getElementById('view').textContent;
    o.close();
    return t;
  };
  assert.match(await text({ configured: true, model: 'm', state: 'ready', dailyCap: 50, callsToday: 4 }), /Groq, model m, 4 of 50 requests used today/);
  const cooling = await text({ configured: true, model: 'm', state: 'cooling_down', cooldownSeconds: 42, lastError: 'HTTP 429' });
  assert.match(cooling, /Cooling down \(42 s\) after HTTP 429/);
  assert.match(cooling, /matches are listed without a written summary/);
  assert.match(await text({ configured: true, model: 'm', state: 'error', lastError: 'timeout' }), /Last call failed \(timeout\)/);
  assert.match(await text({ configured: false }), /Set GROQ_API_KEY/);
});

// ── Candidates tab ────────────────────────────────────────────────────────────
const liveCandidate = () => ({
  id: 'acme__api__300', status: 'pending', sample: false, signal: 'revert', reasons: ['The title starts with "Revert".'],
  repo: 'acme/api', prNumber: 300, prTitle: 'Revert "Add cache"', prAuthor: 'dev', prUrl: 'https://github.com/acme/api/pull/300',
  mergedAt: '2026-12-20T10:00:00Z', note: null,
  draft: { title: 'Reverted: Add cache', type: 'incident', severity: 'warning', files: ['src/cache.js'], functions: [], description: 'PR #300 was merged as a revert.', resolution: '', saferPath: '', date: '2026-12-20' },
});
const liveRoutes = (candidates, admin = { tokenConfigured: true }) => ({
  'api/status': { body: { ...sample('status'), memories: { source: 'file', count: 0, sampleData: false }, admin, candidates: { pending: candidates.length, approved: 0, rejected: 0 } } },
  'api/reviews': { body: [] },
  'api/memories': { body: [] },
  'api/candidates': { body: candidates },
});

test('preview: the Candidates tab shows the two samples, labelled, with every control disabled', async () => {
  const { d, close } = await open({ search: '?preview=1', hash: '#/candidates', routes: previewRoutes() });
  const view = d.getElementById('view');
  assert.equal(view.querySelectorAll('.cand').length, 2);
  assert.match(view.textContent, /Sample data: these two candidates are fictional and approving is turned off in preview/);
  assert.equal(d.getElementById('admin-token'), null, 'no token box in preview');
  for (const c of view.querySelectorAll('.cand')) {
    assert.ok([...c.querySelectorAll('input, select, textarea, button')].every((x) => x.disabled), 'all controls disabled');
  }
  assert.equal(d.getElementById('count-candidates').textContent, '2');
  assert.equal(view.querySelector('a[href^="https://"]'), null, 'sample candidates have no GitHub link');
  close();
});

test('live: approve stays disabled until a token and a resolution are entered, then sends the bearer token and the edits', async () => {
  const sent = [];
  const routes = liveRoutes([liveCandidate()]);
  const { w, d, close } = await open({ hash: '#/candidates', routes });
  w.fetch = ((orig) => (url, init) => {
    if (init && init.method === 'POST') {
      sent.push({ url, init });
      routes['api/candidates'] = { body: [{ ...liveCandidate(), status: 'approved', decision: null }] };
      return respond({ candidate: {}, memory: { id: 'm1' } }, 200);
    }
    return orig(url);
  })(w.fetch);
  const approve = [...d.querySelectorAll('button')].find((b) => /Approve/.test(b.textContent));
  assert.equal(approve.disabled, true);
  const token = d.getElementById('admin-token');
  assert.equal(token.type, 'password');
  token.value = TOKEN_FOR_TEST; token.dispatchEvent(new w.Event('input'));
  assert.equal(approve.disabled, true, 'still disabled: no resolution yet');
  const resolution = [...d.querySelectorAll('textarea')].find((t) => /Only you know/.test(t.placeholder));
  resolution.value = 'Rolled back until sessions move to Redis.'; resolution.dispatchEvent(new w.Event('input'));
  assert.equal(approve.disabled, false);
  const files = [...d.querySelectorAll('textarea')][0];
  files.value = 'src/cache.js\n\n  src/other.js  \n';
  approve.click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'api/candidates/acme__api__300/approve');
  assert.equal(sent[0].init.headers.Authorization, 'Bearer ' + TOKEN_FOR_TEST);
  const body = JSON.parse(sent[0].init.body);
  assert.equal(body.edits.resolution, 'Rolled back until sessions move to Redis.');
  assert.deepEqual(body.edits.files, ['src/cache.js', 'src/other.js']);
  await new Promise((r) => setTimeout(r, 30));
  assert.match(d.getElementById('view').textContent, /Approved/, 'the list refreshes after approving');
  assert.equal(w.localStorage.length, 0);
  assert.equal(w.sessionStorage.length, 0);
  assert.doesNotMatch(w.location.href, new RegExp(TOKEN_FOR_TEST));
  close();
});

test('live: server errors are shown in plain words and the token is not echoed', async () => {
  for (const [status, expect] of [[401, /admin token was not accepted/], [503, /no ADMIN_TOKEN/], [429, /Too many wrong tokens/], [422, /Resolution is too short/]]) {
    const { w, d, close } = await open({ hash: '#/candidates', routes: liveRoutes([liveCandidate()]) });
    w.fetch = ((orig) => (url, init) => (init && init.method === 'POST' ? respond({ error: 'raw ' + TOKEN_FOR_TEST, errors: status === 422 ? ['Resolution is too short'] : [] }, status) : orig(url)))(w.fetch);
    const token = d.getElementById('admin-token');
    token.value = TOKEN_FOR_TEST; token.dispatchEvent(new w.Event('input'));
    const resolution = [...d.querySelectorAll('textarea')].find((t) => /Only you know/.test(t.placeholder));
    resolution.value = 'x'.repeat(20); resolution.dispatchEvent(new w.Event('input'));
    [...d.querySelectorAll('button')].find((b) => /Approve/.test(b.textContent)).click();
    await new Promise((r) => setTimeout(r, 30));
    const err = d.querySelector('.err');
    if (status === 422) assert.match(err.textContent, expect);
    else { assert.match(err.textContent, expect); assert.doesNotMatch(err.textContent, new RegExp(TOKEN_FOR_TEST)); }
    close();
  }
});

test('live: with no ADMIN_TOKEN on the server the tab says so and the buttons stay off', async () => {
  const { d, close } = await open({ hash: '#/candidates', routes: liveRoutes([liveCandidate()], { tokenConfigured: false }) });
  assert.match(d.getElementById('view').textContent, /no ADMIN_TOKEN set/);
  const token = d.getElementById('admin-token');
  const w = d.defaultView;
  token.value = TOKEN_FOR_TEST; token.dispatchEvent(new w.Event('input'));
  assert.ok([...d.querySelectorAll('.cand button')].every((b) => b.disabled));
  close();
});

test('live: candidate text is shown as text, and only https pull request links are linked', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const c = liveCandidate(); c.prTitle = evil; c.draft.title = evil; c.draft.description = evil; c.prUrl = 'javascript:alert(1)';
  const { d, close } = await open({ hash: '#/candidates', routes: liveRoutes([c]) });
  const view = d.getElementById('view');
  assert.equal(view.querySelector('img'), null);
  assert.equal(view.querySelector('a[href^="javascript"]'), null);
  assert.ok(view.textContent.includes(evil));
  close();
});

test('live: an empty queue gets one plain line; the Status tab reports the token and queue counts', async () => {
  const { d, close } = await open({ hash: '#/candidates', routes: liveRoutes([]) });
  assert.match(d.getElementById('view').textContent, /No candidates are waiting/);
  d.defaultView.location.hash = '#/status';
  d.defaultView.dispatchEvent(new d.defaultView.Event('hashchange'));
  const text = d.getElementById('view').textContent;
  assert.match(text, /Admin token\s*Set/);
  assert.match(text, /Candidates\s*0 waiting, 0 approved, 0 rejected/);
  close();
});

test('the dashboard still loads if the candidates list cannot be fetched', async () => {
  const routes = liveRoutes([]); delete routes['api/candidates'];
  const { d, close } = await open({ routes });
  assert.match(d.getElementById('view').textContent, /No reviews yet/);
  close();
});

test('nav: the active tab keeps its fill on hover (hover is lighter than active)', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'styles.css'), 'utf8');
  assert.match(css, /nav a\[aria-current='page'\]:hover/);
  assert.match(css, /nav a:hover \{ background: #F3F5F4/);
});

// ── Memory bank: list / folder map ────────────────────────────────────────────
const mem = (o) => ({ id: o.title, type: 'incident', severity: 'warning', date: '2026-01-01', description: 'd', resolution: 'r', sample: false, files: [], functions: [], ...o });

test('memory bank: the list view is the default and has a List / Folder map switch', async () => {
  const { d, close } = await open({ search: '?preview=1', hash: '#/memory', routes: previewRoutes() });
  const view = d.getElementById('view');
  assert.ok(view.querySelector('ul.memories'));
  assert.equal(view.querySelector('.foldermap'), null);
  const links = [...view.querySelectorAll('.seg a')];
  assert.deepEqual(links.map((a) => a.textContent), ['List', 'Folder map']);
  assert.equal(links[0].getAttribute('aria-current'), 'true');
  assert.equal(links[1].getAttribute('href'), '#/memory/map');
  close();
});

test('folder map: directories nest, counts are distinct memories, a memory shows under each file it names', async () => {
  const memories = [
    mem({ title: 'A', severity: 'critical', files: ['src/auth/session.js', 'src/auth/token.js'] }),
    mem({ title: 'B', severity: 'info', files: ['src/auth/session.js'] }),
    mem({ title: 'C', files: ['db/migrate.sql'] }),
    mem({ title: 'D', files: [], functions: ['retry'] }),
  ];
  const routes = { ...previewRoutes(), 'sample/memories.json': { body: memories } };
  const { d, close } = await open({ search: '?preview=1', hash: '#/memory/map', routes });
  const view = d.getElementById('view');
  assert.ok(view.querySelector('.foldermap'));
  const dirs = [...view.querySelectorAll('.tnode > summary .dname')].map((n) => n.textContent);
  assert.deepEqual(dirs, ['db/', 'src/', 'auth/']);
  const own = (n, sel) => n.querySelector(':scope > summary ' + sel);
  const auth = [...view.querySelectorAll('.tnode')].find((n) => own(n, '.dname') && own(n, '.dname').textContent === 'auth/');
  assert.match(auth.querySelector('summary').textContent, /2 memories/, 'A counted once even though it names two files');
  assert.equal(auth.querySelector('summary [aria-label]').getAttribute('aria-label'), 'Critical', 'a folder shows its worst severity');
  const session = [...view.querySelectorAll('.tnode')].find((n) => own(n, '.fname') && own(n, '.fname').textContent === 'session.js');
  assert.equal(session.querySelectorAll('.m-title').length, 2);
  const token = [...view.querySelectorAll('.tnode')].find((n) => own(n, '.fname') && own(n, '.fname').textContent === 'token.js');
  assert.match(token.textContent, /A/);
  assert.match(view.querySelector('h2').textContent, /Not tied to a file/);
  assert.match(view.querySelector('h2 + ul').textContent, /D/);
  close();
});

test('folder map: the filter applies, and server text stays text', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const memories = [mem({ title: evil, files: ['src/' + evil + '/x.js'] }), mem({ title: 'Other', files: ['lib/y.js'] })];
  const routes = { ...previewRoutes(), 'sample/memories.json': { body: memories } };
  const { w, d, close } = await open({ search: '?preview=1', hash: '#/memory/map', routes });
  const view = d.getElementById('view');
  assert.equal(view.querySelector('img'), null);
  const input = d.getElementById('filter');
  input.value = 'other'; input.dispatchEvent(new w.Event('input'));
  assert.deepEqual([...view.querySelectorAll('.tnode > summary .dname')].map((n) => n.textContent), ['lib/']);
  assert.match(view.querySelector('[role=status]').textContent, /Showing 1 of 2/);
  input.value = 'zzz'; input.dispatchEvent(new w.Event('input'));
  assert.match(view.textContent, /No memory matches that filter/);
  close();
});

test('folder map: odd paths (leading ./, repeated slashes, a file named like an object key) do not break it', async () => {
  const memories = [mem({ title: 'P', files: ['./src//a.js', 'constructor', '__proto__/x.js', 'toString/y'] })];
  const routes = { ...previewRoutes(), 'sample/memories.json': { body: memories } };
  const { d, close } = await open({ search: '?preview=1', hash: '#/memory/map', routes });
  const names = [...d.getElementById('view').querySelectorAll('summary .dname, summary .fname')].map((n) => n.textContent);
  for (const n of ['src/', 'a.js', 'constructor', '__proto__/', 'toString/']) assert.ok(names.includes(n), n + ' in ' + names.join(','));
  close();
});

test('mobile nav: brand on its own line, links in one scrollable row', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'styles.css'), 'utf8');
  assert.match(css, /\.links \{ display: flex; gap: 2px; overflow-x: auto/);
});

// ── Static (Vercel) deployment ────────────────────────────────────────────────
test('vercel.json: static output, preview redirect, and framing allowed only for the portfolio', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(PUBLIC, '..', 'vercel.json'), 'utf8'));
  assert.equal(cfg.outputDirectory, 'public');
  assert.ok(fs.existsSync(path.join(PUBLIC, 'index.html')));
  assert.equal(cfg.buildCommand, null);
  assert.equal(cfg.installCommand, null);
  const csp = cfg.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value;
  assert.equal(csp, "frame-ancestors 'self' https://rishikanth-s.vercel.app");
  const r = cfg.redirects[0];
  assert.equal(r.source, '/');
  assert.equal(r.destination, '/?preview=1');
  assert.deepEqual(r.missing, [{ type: 'query', key: 'preview' }]);
  for (const f of ['status', 'reviews', 'memories', 'candidates']) assert.ok(fs.existsSync(path.join(PUBLIC, 'sample', f + '.json')), f);
});

test('mobile nav: no empty band under the nav and the active tab uses an underline', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'styles.css'), 'utf8');
  const mq = css.slice(css.indexOf('@media (max-width: 1000px)'));
  assert.match(mq, /\.shell \{[^}]*align-content: start; min-height: 0;/);
  assert.match(mq, /nav a\[aria-current='page'\], nav a\[aria-current='page'\]:hover \{ box-shadow: inset 0 -3px 0/);
});

test('a margin note shows the resolution and the safer path as two different things', async () => {
  const routes = previewRoutes();
  const reviews = JSON.parse(JSON.stringify(sample('reviews')));
  const memories = reviews.flatMap((r) => r.memories || []);
  assert.ok(memories.length, 'sample reviews carry memories');
  memories[0].resolution = 'RESOLUTION-TEXT-ONE';
  memories[0].saferPath = 'SAFER-PATH-TEXT-TWO';
  routes['sample/reviews.json'] = { body: reviews };
  const { d, close } = await open({ search: '?preview=1', routes });
  const safe = [...d.querySelectorAll('.note .safe')].map((n) => n.textContent);
  assert.ok(safe.includes('Resolution: RESOLUTION-TEXT-ONE'), safe.join(' | '));
  assert.ok(safe.includes('Safer path: SAFER-PATH-TEXT-TWO'), safe.join(' | '));
  close();
});

test('Memory bank cards show the resolution and the safer path as separate lines, and no stray markdown in a reflection', async () => {
  const memories = [{ id: 'm1', title: 'Auth timeout', type: 'incident', severity: 'critical', date: '2026-01-01', description: 'd', resolution: 'RES-A', saferPath: 'SAFE-B', sample: false, files: ['src/a.js'], functions: [] },
                    { id: 'm2', title: 'Old one', type: 'incident', severity: 'info', date: '2026-01-01', description: 'd', resolution: 'RES-ONLY', sample: false, files: ['src/b.js'], functions: [] }];
  const routes = { ...previewRoutes(), 'sample/memories.json': { body: memories } };
  const { d, close } = await open({ search: '?preview=1', hash: '#/memory', routes });
  const cards = [...d.querySelectorAll('.memories > li')];
  const bodyText = (i) => [...cards[i].querySelectorAll('.m-body p')].map((p) => p.textContent);
  assert.deepEqual(bodyText(0).filter((t) => /^(Resolution|Safer path)/.test(t)), ['Resolution: RES-A', 'Safer path: SAFE-B']);
  assert.deepEqual(bodyText(1).filter((t) => /^(Resolution|Safer path)/.test(t)), ['Resolution: RES-ONLY']);
  close();

  const reviews = JSON.parse(JSON.stringify(sample('reviews')));
  reviews[0].reflection = { status: 'ok', text: '**Alternative:** use `HttpOnly` cookies.', basedOn: [], at: '2026-01-01T00:00:00Z' };
  const r2 = await open({ search: '?preview=1', routes: { ...previewRoutes(), 'sample/reviews.json': { body: reviews } } });
  assert.equal(r2.d.querySelector('.r-text').textContent, 'Alternative: use HttpOnly cookies.');
  r2.close();
});
