// Test helpers: run code in a clean child process so module-level config
// (read once at import) can be varied per test, and a developer's real .env or
// data/ folder can never leak into a test.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');

const BLANK_ENV = {
  PORT: '', DEMO_MODE: '', ADMIN_TOKEN: '', DATA_DIR: '',
  GITHUB_WEBHOOK_SECRET: '', GITHUB_TOKEN: '', GITHUB_OWNER: '', GITHUB_REPO: '',
  GROQ_API_KEY: '', GROQ_MODEL: '',
  HINDSIGHT_API_KEY: '', HINDSIGHT_BANK_ID: '', HINDSIGHT_PIPELINE_ID: '', HINDSIGHT_BASE_URL: '',
  HINDSIGHT_TIMEOUT_MS: '', HINDSIGHT_RETRY_BASE_MS: '', HINDSIGHT_REFLECT: '', HINDSIGHT_REFLECT_DAILY_CAP: '', HINDSIGHT_REFLECT_BUDGET: '',
};

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-architect-'));
}

// Runs `code` with cwd = project root; resolves { code, stdout, stderr, json }.
// `json` is the parsed last stdout line that starts with "RESULT:".
function runNode(code, env = {}, { timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['-e', code],
      { cwd: ROOT, env: { PATH: process.env.PATH, ...BLANK_ENV, ...env }, timeout },
      (err, stdout, stderr) => {
        const line = String(stdout).split('\n').reverse().find((l) => l.startsWith('RESULT:'));
        resolve({
          code: err ? err.code ?? 1 : 0,
          stdout: String(stdout),
          stderr: String(stderr),
          json: line ? JSON.parse(line.slice('RESULT:'.length)) : null,
        });
      }
    );
  });
}

// A fake Hindsight server. `handler(req, res)` decides each response.
async function fakeServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    handler(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((r) => server.close(r)),
  };
}

// A programmable fake Hindsight server. `handler({ method, path, query, body, auth }, n)` returns
// { status, body, headers } to answer, { hang: true } to never answer, or { destroy: true } to
// drop the connection. Every request is recorded in `requests`.
async function fakeHindsight(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (_) { /* not json */ }
      const entry = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, auth: req.headers.authorization };
      requests.push(entry);
      const r = (await handler(entry, requests.length)) || { status: 404, body: { detail: 'not found' } };
      if (r.hang) return;
      if (r.destroy) return req.socket.destroy();
      res.writeHead(r.status || 200, { 'content-type': 'application/json', ...(r.headers || {}) });
      res.end(JSON.stringify(r.body ?? {}));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  };
}

// A fake GitHub REST API: paginated PR files plus stateful issue comments (list, create, edit)
// and GET /user. Records every request (with its JSON body) in `calls`.
//   issueStatus   status for POST comment (200/201 = success)
//   patchStatus   status for PATCH comment
//   listStatus    status for GET comments
//   userStatus    status for GET /user
//   botType       `user.type` of comments we create ('Bot' by default)
//   login         login returned by GET /user and used for created comments
async function fakeGithub({ filesByPr = {}, filesStatus = 200, issueStatus = 201, patchStatus = 200, listStatus = 200, userStatus = 200, botType = 'Bot', login = 'shadow-architect[bot]', seedComments = {} } = {}) {
  const calls = [];
  const comments = {}; // pr number -> [{id, body, user:{login,type}}]
  for (const [pr, list] of Object.entries(seedComments)) comments[pr] = list.map((c) => ({ ...c }));
  let nextId = 100;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (_) { /* not json */ }
      calls.push({ method: req.method, path: url.pathname, body });

      const send = (status, obj, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(obj));
      };
      const paginate = (all) => {
        const per = Number(url.searchParams.get('per_page') || 30);
        const page = Number(url.searchParams.get('page') || 1);
        const slice = all.slice((page - 1) * per, page * per);
        const headers = {};
        if (page * per < all.length) {
          const next = new URL(url);
          next.searchParams.set('page', String(page + 1));
          headers.link = `<${next.toString()}>; rel="next"`;
        }
        return [slice, headers];
      };

      if (url.pathname === '/user' && req.method === 'GET') {
        return userStatus === 200 ? send(200, { login, type: 'Bot' }) : send(userStatus, { message: 'fake failure' });
      }
      let m = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/files$/);
      if (m && req.method === 'GET') {
        if (filesStatus !== 200) return send(filesStatus, { message: 'fake failure' });
        const [slice, headers] = paginate(filesByPr[m[3]] || []);
        return send(200, slice, headers);
      }
      m = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/);
      if (m && req.method === 'GET') {
        if (listStatus !== 200) return send(listStatus, { message: 'fake failure' });
        const [slice, headers] = paginate(comments[m[3]] || []);
        return send(200, slice, headers);
      }
      if (m && req.method === 'POST') {
        if (issueStatus !== 200 && issueStatus !== 201) return send(issueStatus, { message: 'fake failure' });
        const c = { id: nextId++, body: body && body.body, user: { login, type: botType } };
        (comments[m[3]] = comments[m[3]] || []).push(c);
        return send(201, c);
      }
      m = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/comments\/(\d+)$/);
      if (m && req.method === 'PATCH') {
        if (patchStatus !== 200) return send(patchStatus, { message: 'fake failure' });
        for (const list of Object.values(comments)) {
          const c = list.find((x) => String(x.id) === m[3]);
          if (c) { c.body = body && body.body; return send(200, c); }
        }
        return send(404, { message: 'not found' });
      }
      return send(404, { message: 'not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    comments,
    posts: () => calls.filter((c) => c.method === 'POST'),
    patches: () => calls.filter((c) => c.method === 'PATCH'),
    close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  };
}

module.exports = { ROOT, tmpDir, runNode, fakeServer, fakeHindsight, fakeGithub };
