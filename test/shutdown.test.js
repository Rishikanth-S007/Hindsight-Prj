const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { ROOT, tmpDir } = require('../test-support/helpers');

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// Windows has no real SIGTERM: child.kill() ends the process abruptly, so this check only means something on POSIX.
test('SIGTERM stops the server cleanly (exit code 0)', { skip: process.platform === 'win32' && 'SIGTERM is not delivered on Windows' }, async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: tmpDir() },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 8000);
    const poll = setInterval(() => {
      if (out.includes('listening')) { clearTimeout(t); clearInterval(poll); resolve(); }
    }, 50);
  });
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  child.kill('SIGTERM');
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 5000))]);
  assert.equal(code, 0);
  assert.match(out, /SIGTERM received/);
});
