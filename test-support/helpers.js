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

module.exports = { ROOT, tmpDir, runNode, fakeServer };
