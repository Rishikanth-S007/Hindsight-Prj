const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/matcher');

function patch(lines, start = 1) {
  const oldCount = lines.filter(([t]) => t !== '+').length;
  const newCount = lines.filter(([t]) => t !== '-').length;
  return [`@@ -${start},${oldCount} +${start},${newCount} @@`, ...lines.map(([t, x]) => (t === '+' ? '+' : t === '-' ? '-' : ' ') + x)].join('\n');
}
const f = (filename, lines, status = 'modified', start = 1) => ({ filename, status, patch: patch(lines, start) });
const ids = (r) => r.directives.map((d) => d.id);
const run = (...files) => analyze(files, []);

test('rate limiting: a removed rate limit line triggers, at the right line', () => {
  const r = run(f('src/api/routes.js', [['=', 'a'], ['-', 'app.use(rateLimit);'], ['+', 'app.use(cors());']], 'modified', 20));
  assert.deepEqual(ids(r), ['rate-limit']);
  assert.deepEqual([r.directives[0].hits[0].line, r.directives[0].hits[0].side], [21, 'old']);
  assert.equal(r.severity, 'critical');
});

test('rate limiting: no false positives from words that merely contain "rate" (the old substring bug)', () => {
  const r = run(
    f('scripts/generate-report.js', [['-', 'const generate = () => 1;'], ['+', 'const generate = () => 2;']]),
    f('src/utils/accelerate.js', [['-', 'accelerate(); iterate(); moderate();']]),
    f('src/migrate-data.js', [['-', 'const separate = 1;']])
  );
  assert.deepEqual(ids(r), []);
  assert.equal(r.severity, 'clear');
});

test('rate limiting: adding a limiter is fine, deleting the limiter file is not', () => {
  assert.deepEqual(ids(run(f('src/api/routes.js', [['+', 'app.use(rateLimit);']]))), []);
  assert.deepEqual(ids(analyze([{ filename: 'src/middleware/rateLimit.js', status: 'removed', patch: patch([['-', 'x']]) }], [])), ['rate-limit']);
});

test('authentication: removing a check in an auth file triggers; adding a test or a comment does not', () => {
  assert.deepEqual(ids(run(f('src/middleware/auth.js', [['-', 'if (!verify(req.token)) return 401;'], ['+', 'next();']]))), ['auth']);
  assert.deepEqual(ids(run(f('src/auth/session.test.js', [['+', "it('rejects bad tokens', () => {});"]]))), []);
  assert.deepEqual(ids(run(f('src/auth/session.js', [['-', '// old comment'], ['+', '// new comment']]))), []);
});

test('authentication: relaxing TLS or bypassing auth triggers in any file', () => {
  assert.deepEqual(ids(run(f('src/http/client.js', [['+', 'agent: { rejectUnauthorized: false },']]))), ['auth']);
  assert.deepEqual(ids(run(f('src/routes.js', [['+', 'const skipAuth = true;']]))), ['auth']);
});

test('authentication: author-like paths are not auth paths', () => {
  assert.deepEqual(ids(run(f('src/authors/list.js', [['-', 'verify(x);']]))), []);
});

test('payment retry: retry logic in a payment file triggers, the same words elsewhere do not', () => {
  assert.deepEqual(ids(run(f('src/payments/retry.js', [['-', 'const MAX_RETRIES = 3;'], ['+', 'const MAX_RETRIES = 15;']]))), ['payment-retry']);
  assert.deepEqual(ids(run(f('src/utils/retry.js', [['-', 'const MAX_RETRIES = 3;']]))), []);
  assert.deepEqual(ids(run(f('src/payments/format.js', [['+', 'const label = "ok";']]))), []);
});

test('production config: env and production files trigger, templates and deletions do not', () => {
  assert.deepEqual(ids(run(f('.env', [['+', 'A=1']], 'added'))), ['production-config']);
  assert.deepEqual(ids(run(f('config/production.json', [['+', '{}']]))), ['production-config']);
  assert.deepEqual(ids(run(f('.env.example', [['+', 'A=']], 'added'))), []);
  assert.deepEqual(ids(analyze([{ filename: '.env', status: 'removed', patch: patch([['-', 'A=1']]) }], [])), []);
});

test('migrations are a warning, not critical', () => {
  const r = run(f('db/migrations/20240101_add_col.sql', [['+', 'ALTER TABLE users ADD x int;']], 'added'));
  assert.deepEqual(ids(r), ['migrations']);
  assert.equal(r.directives[0].severity, 'warning');
});

const KEY = 'AKIA' + 'IOSFODNN7EXAMPLE';

test('secrets: an added secret triggers with the line, and the finding never contains the value', () => {
  const r = run(f('src/config.js', [['=', 'a'], ['+', `const aws = "${KEY}";`]], 'modified', 5));
  assert.deepEqual(ids(r), ['secrets']);
  const hit = r.directives[0].hits[0];
  assert.deepEqual([hit.line, hit.side], [6, 'new']);
  assert.ok(!JSON.stringify(r).includes(KEY));
  assert.match(hit.reason, /AWS access key/);
});

test('secrets: a removed secret does not trigger, key files do', () => {
  assert.deepEqual(ids(run(f('src/config.js', [['-', `const aws = "${KEY}";`]]))), []);
  assert.deepEqual(ids(run(f('certs/server.pem', [['+', 'x']], 'added'))), ['secrets']);
});

test('several rules can fire on one PR and each keeps its own hits (max 3 per rule)', () => {
  const lines = Array.from({ length: 6 }, (_, i) => ['-', `app.use(rateLimit${i});`]);
  const r = run(f('src/api/routes.js', lines), f('.env', [['+', 'A=1']], 'added'));
  assert.deepEqual(ids(r).sort(), ['production-config', 'rate-limit']);
  assert.equal(r.directives.find((d) => d.id === 'rate-limit').hits.length, 3);
});
