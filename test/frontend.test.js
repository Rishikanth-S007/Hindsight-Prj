// Frontend flows, run in jsdom against the real public/index.html and public/app.js.
// fetch is stubbed; layout (pixel positions) is not testable in jsdom and is checked by screenshot instead.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { buildReviews, previewStatus } = require('../scripts/build-fixtures');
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

const previewRoutes = () => ({
  'sample/status.json': { body: sample('status') },
  'sample/reviews.json': { body: sample('reviews') },
  'sample/memories.json': { body: sample('memories') },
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
  assert.match(view.textContent, /Safer path/);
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
  const fresh = { reviews: buildReviews(sampleMemories), memories: sampleMemories, status: previewStatus(sampleMemories) };
  for (const name of ['reviews', 'memories', 'status']) {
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
