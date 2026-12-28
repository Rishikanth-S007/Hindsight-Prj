const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePatch, changedLines, identifiers } = require('../src/patch');
const { findSecret, redactLine, redactPatch, REDACTED } = require('../src/secrets');

const PATCH = [
  '@@ -41,6 +41,6 @@ function createToken(user) {',
  ' function createToken(user) {',
  '   return jwt.sign({ sub: user.id }, SECRET, {',
  "-    expiresIn: '15m',",
  '+    // sessions never expire',
  '   });',
  ' }',
  '@@ -90,3 +90,4 @@ class Store {',
  '   a();',
  '+  b();',
  '   c();',
  '\\ No newline at end of file',
].join('\n');

test('parsePatch gives hunks with real line numbers on both sides', () => {
  const hunks = parsePatch(PATCH);
  assert.equal(hunks.length, 2);
  assert.equal(hunks[0].header, 'function createToken(user) {');
  assert.deepEqual(
    hunks[0].lines.map((l) => [l.type, l.oldNo, l.newNo]),
    [['ctx', 41, 41], ['ctx', 42, 42], ['del', 43, null], ['add', null, 43], ['ctx', 44, 44], ['ctx', 45, 45]]
  );
  assert.equal(hunks[1].newStart, 90);
  assert.deepEqual(hunks[1].lines.map((l) => l.type), ['ctx', 'add', 'ctx']);
});

test('parsePatch handles hunks without counts, empty and missing patches', () => {
  assert.equal(parsePatch('@@ -1 +1 @@\n-a\n+b').length, 1);
  assert.deepEqual(parsePatch(''), []);
  assert.deepEqual(parsePatch(null), []);
  assert.deepEqual(parsePatch(undefined), []);
  assert.deepEqual(parsePatch('not a diff'), []);
});

test('changedLines reports deleted lines on the old side and added lines on the new side', () => {
  const c = changedLines(parsePatch(PATCH));
  assert.deepEqual(c.map((x) => `${x.side}${x.no}`), ['old43', 'new43', 'new91']);
  assert.equal(c[0].text, "    expiresIn: '15m',");
});

test('identifiers returns whole words only', () => {
  assert.deepEqual(identifiers('const retryPayment = $x_1 + 2;'), ['const', 'retryPayment', '$x_1']);
});

const KEY = 'AKIA' + 'IOSFODNN7EXAMPLE';

test('findSecret recognises common secrets and returns only a kind', () => {
  assert.equal(findSecret(`aws = "${KEY}"`), 'an AWS access key');
  assert.equal(findSecret('-----BEGIN RSA PRIVATE KEY-----'), 'a private key');
  assert.equal(findSecret('token: "ghp_' + 'a'.repeat(36) + '"'), 'a GitHub token');
  assert.equal(findSecret("const apiKey = 'sk_live_abcdefghijklmnop'"), 'a hard-coded credential');
  assert.equal(findSecret('password: "hunter2hunter2"'), 'a hard-coded credential');
});

test('findSecret leaves ordinary code alone', () => {
  for (const line of [
    "expiresIn: '15m',",
    'const token = process.env.TOKEN;',
    'password = getPassword(user)',
    "const tokenType = 'bearer';",
    'if (!verify(req.token)) return res.sendStatus(401);',
    '// the secret is stored in a vault',
    null,
    undefined,
  ]) assert.equal(findSecret(line), null, String(line));
});

test('redactLine and redactPatch hide the whole line but keep the diff markers', () => {
  assert.equal(redactLine(`aws = "${KEY}"`), REDACTED);
  assert.equal(redactLine('const a = 1;'), 'const a = 1;');
  const out = redactPatch(`@@ -1,2 +1,2 @@\n-old = "${KEY}"\n+new = "${KEY}"\n ctx`);
  assert.ok(!out.includes(KEY));
  assert.deepEqual(out.split('\n'), ['@@ -1,2 +1,2 @@', `-${REDACTED}`, `+${REDACTED}`, ' ctx']);
  assert.equal(redactPatch(null), null);
});
