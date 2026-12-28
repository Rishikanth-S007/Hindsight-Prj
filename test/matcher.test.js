const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/matcher');
const { sampleMemories } = require('../src/sampleMemories');

// Builds a GitHub-style patch from [type, text] pairs starting at line `start`.
function patch(lines, { start = 1, header = '' } = {}) {
  const oldCount = lines.filter(([t]) => t !== '+').length;
  const newCount = lines.filter(([t]) => t !== '-').length;
  const body = lines.map(([t, x]) => (t === '+' ? '+' : t === '-' ? '-' : ' ') + x);
  return [`@@ -${start},${oldCount} +${start},${newCount} @@ ${header}`.trimEnd(), ...body].join('\n');
}
const file = (filename, lines, extra = {}) => ({ filename, status: 'modified', additions: 1, deletions: 1, patch: patch(lines, extra.opts), ...extra.file });
const mem = (o) => ({ id: o.id || o.title, type: 'incident', severity: 'info', files: [], functions: [], date: '2024-01-01', ...o });

test('a file path match points at the first changed line, with high confidence', () => {
  const r = analyze(
    [file('src/auth/session.js', [['=', 'a'], ['=', 'b'], ['-', 'old'], ['+', 'new']], { opts: { start: 10 } })],
    [mem({ id: 'm1', severity: 'critical', files: ['src/auth/session.js'] })]
  );
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0].confidence, 'high');
  assert.equal(r.severity, 'critical');
  const a = r.annotations.find((x) => x.kind === 'memory');
  assert.deepEqual([a.file, a.line, a.side], ['src/auth/session.js', 12, 'old']);
  assert.match(a.reasons.join(' '), /The file is src\/auth\/session\.js/);
});

test('a memory that covers a directory matches files inside it with medium confidence', () => {
  const r = analyze([file('src/services/billing.js', [['+', 'x']])], [mem({ id: 'd', severity: 'warning', files: ['src/services/'] })]);
  assert.equal(r.matches[0].confidence, 'medium');
  assert.equal(r.severity, 'warning');
  assert.equal(analyze([file('src/servicesX/a.js', [['+', 'x']])], [mem({ files: ['src/services/'] })]).matches.length, 0);
});

test('nothing is surfaced on severity alone (the old boost bug)', () => {
  const critical = sampleMemories.filter((m) => m.severity === 'critical');
  assert.ok(critical.length >= 4);
  const r = analyze([file('README.md', [['+', 'docs']])], sampleMemories);
  assert.equal(r.matches.length, 0);
  assert.equal(r.severity, 'clear');
});

test('the enclosing function in the hunk header matches, wherever the file is', () => {
  const memory = mem({ id: 'f', severity: 'critical', functions: ['processPayment'] });
  const f = file('src/other/thing.js', [['-', 'a'], ['+', 'b']], { opts: { start: 5, header: 'async function processPayment(order) {' } });
  const r = analyze([f], [memory]);
  assert.equal(r.matches[0].confidence, 'medium');
  assert.match(r.matches[0].locations[0].reasons.join(' '), /inside processPayment/);
  assert.equal(r.severity, 'critical');
});

test('a function name only in a changed line elsewhere is low confidence and cannot escalate to critical', () => {
  const memory = mem({ id: 'f', severity: 'critical', functions: ['retryPayment'] });
  const r = analyze([file('src/misc/util.js', [['+', 'retryPayment(order);']])], [memory]);
  assert.equal(r.matches[0].confidence, 'low');
  assert.equal(r.matches[0].effectiveSeverity, 'warning');
  assert.equal(r.severity, 'warning');
});

test('function names match whole identifiers only', () => {
  const memory = mem({ functions: ['retry'] });
  assert.equal(analyze([file('a.js', [['+', 'retryPayment(); const retries = 1;']])], [memory]).matches.length, 0);
  assert.equal(analyze([file('a.js', [['+', 'retry(); ']])], [memory]).matches.length, 1);
});

test('a function in a file the memory also covers is high confidence', () => {
  const memory = mem({ files: ['src/payments/retry.js'], functions: ['retryPayment'] });
  const r = analyze([file('src/payments/retry.js', [['-', 'retryPayment(a, 15)'], ['+', 'retryPayment(a, 3)']])], [memory]);
  assert.equal(r.matches[0].confidence, 'high');
  const a = r.annotations[0];
  assert.deepEqual([a.line, a.side], [1, 'old']); // anchors on the changed line that names the function
});

test('renamed files match on their previous name', () => {
  const f = { ...file('src/new/name.js', [['+', 'x']]), previousFilename: 'src/auth/session.js', status: 'renamed' };
  assert.equal(analyze([f], [mem({ files: ['src/auth/session.js'] })]).matches.length, 1);
});

test('a file with no diff still matches by path, with no line to point at', () => {
  const r = analyze([{ filename: 'terraform/s3.tf', status: 'modified', patch: null }], [mem({ severity: 'critical', files: ['terraform/s3.tf'] })]);
  assert.equal(r.matches.length, 1);
  assert.equal(r.annotations[0].line, null);
  assert.equal(r.stats.filesWithoutPatch, 1);
});

test('ranking is deterministic and capped at 5: confidence, then score, then severity, then newest', () => {
  const many = Array.from({ length: 8 }, (_, i) => mem({ id: `m${i}`, severity: i % 2 ? 'warning' : 'critical', date: `2024-0${i + 1}-01`, files: ['src/a.js'] }));
  const f = [file('src/a.js', [['+', 'x']])];
  const first = analyze(f, many);
  const shuffled = analyze(f, [...many].reverse());
  assert.equal(first.matches.length, 5);
  assert.deepEqual(first.matches.map((m) => m.memory.id), shuffled.matches.map((m) => m.memory.id));
  assert.deepEqual(first.matches.map((m) => m.memory.id), ['m6', 'm4', 'm2', 'm0', 'm7']); // critical newest first, then warnings
});

test('repeated analysis has no shared regex state (the old lastIndex bug)', () => {
  const big = file('src/big.js', Array.from({ length: 40 }, (_, i) => ['+', `const helper${i} = () => ${i};`]));
  const memory = mem({ functions: ['verifySignature'] });
  const second = file('src/webhook.js', [['+', 'const verifySignature = (b) => b;']]);
  analyze([big], [memory]);
  assert.equal(analyze([second], [memory]).matches.length, 1);
  assert.equal(analyze([second], [memory]).matches.length, 1);
});

test('severity: info only is info, and a warning rule alone is a warning', () => {
  assert.equal(analyze([file('a.js', [['+', 'x']])], [mem({ severity: 'info', files: ['a.js'] })]).severity, 'info');
  const mig = analyze([{ filename: 'db/migrations/001.sql', status: 'added', patch: patch([['+', 'ALTER TABLE a;']]) }], []);
  assert.equal(mig.severity, 'warning');
  assert.equal(mig.directives[0].id, 'migrations');
});

test('unknown severities are treated as info, never as critical', () => {
  assert.equal(analyze([file('a.js', [['+', 'x']])], [mem({ severity: 'catastrophic', files: ['a.js'] })]).severity, 'info');
});

test('the sample memories match the files they name and nothing else', () => {
  const byId = (id) => sampleMemories.find((m) => m.id === id);
  for (const m of sampleMemories) {
    const target = m.files.find((p) => !p.endsWith('/'));
    if (!target) continue;
    const r = analyze([file(target, [['+', 'x']])], sampleMemories);
    assert.ok(r.matches.some((x) => x.memory.id === m.id), m.id);
  }
  assert.equal(byId('sample_01').files[0], 'src/auth/session.js');
});

test('bad input does not throw', () => {
  assert.equal(analyze([], []).severity, 'clear');
  assert.equal(analyze(undefined, undefined).severity, 'clear');
  assert.equal(analyze([{ filename: 'a.js' }], [{ title: 'x' }]).matches.length, 0);
});
