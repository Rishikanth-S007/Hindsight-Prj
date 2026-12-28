const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/matcher');
const { buildReviewRecord, NO_DIFF_NOTE, RENAMED_NOTE, OMITTED_NOTE } = require('../src/reviewRecord');
const { reviewFiles } = require('../src/agentCore');
const { sampleMemories } = require('../src/sampleMemories');

const PR = { owner: 'acme', repo: 'api', number: 214, title: 'Remove token expiry', author: 'priya-n', headSha: 'abcdef1234567890' };

function patch(lines, start = 1, header = '') {
  const oldCount = lines.filter(([t]) => t !== '+').length;
  const newCount = lines.filter(([t]) => t !== '-').length;
  return [`@@ -${start},${oldCount} +${start},${newCount} @@ ${header}`.trimEnd(), ...lines.map(([t, x]) => (t === '+' ? '+' : t === '-' ? '-' : ' ') + x)].join('\n');
}
const file = (filename, lines, o = {}) => ({ filename, status: 'modified', additions: 1, deletions: 1, patch: patch(lines, o.start || 1, o.header || ''), ...o.file });
const build = (files, memories = sampleMemories, extra = {}) => {
  const analysis = analyze(files, memories);
  return buildReviewRecord({ pr: PR, files, memories, analysis, ...extra });
};

test('the record keeps the hunk lines the notes point at, with real line numbers', () => {
  const r = build([file('src/auth/session.js', [['=', 'function createToken(user) {'], ['-', "  expiresIn: '15m',"], ['+', '  // never expires'], ['=', '}']], { start: 41, header: 'function createToken(user) {' })]);
  assert.equal(r.id, 'acme/api#214@abcdef1');
  assert.equal(r.severity, 'critical');
  assert.equal(r.repo, 'acme/api');
  const fileRec = r.files[0];
  assert.equal(fileRec.patchState, 'ok');
  const del = fileRec.hunks[0].lines.find((l) => l.type === 'del');
  assert.deepEqual([del.oldNo, del.newNo, del.text], [42, null, "  expiresIn: '15m',"]);
  const directive = r.annotations.find((a) => a.kind === 'directive');
  assert.deepEqual([directive.file, directive.line, directive.side], ['src/auth/session.js', 42, 'old']);
  assert.ok(fileRec.hunks[0].lines.some((l) => l.type === 'del' && l.oldNo === directive.line));
});

test('memories and directives are embedded so the dashboard needs no second request', () => {
  const r = build([file('src/auth/session.js', [['-', 'verify(x)'], ['+', 'x']])]);
  const m = r.memories[0];
  assert.equal(m.id, 'sample_01');
  assert.equal(m.sample, true);
  assert.ok(m.title && m.description && m.resolution && Array.isArray(m.files));
  assert.deepEqual(r.directives.map((d) => d.id), ['auth']);
  assert.equal(r.memoriesChecked, sampleMemories.length);
  assert.deepEqual(r.annotations.map((a) => a.id), r.annotations.map((_, i) => `a${i + 1}`));
});

test('a long hunk is trimmed to the lines around the note', () => {
  const lines = Array.from({ length: 300 }, (_, i) => ['=', `line ${i}`]);
  lines[150] = ['-', 'app.use(rateLimit);'];
  const r = build([file('src/api/routes.js', lines, { file: { additions: 0, deletions: 1 } })], []);
  const hunk = r.files[0].hunks[0];
  assert.equal(hunk.trimmed, true);
  assert.ok(hunk.lines.length <= 17 + 0);
  assert.ok(hunk.lines.some((l) => l.text === 'app.use(rateLimit);'));
});

test('secrets are redacted in stored hunks and nowhere in the record', () => {
  const KEY = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const r = build([file('src/config.js', [['=', 'ctx'], ['+', `const aws = "${KEY}";`], ['+', 'const ok = 1;']])], []);
  const stored = JSON.stringify(r);
  assert.ok(!stored.includes(KEY));
  const lines = r.files[0].hunks[0].lines.map((l) => l.text);
  assert.ok(lines.includes('[redacted: possible secret]'));
  assert.ok(lines.includes('const ok = 1;'));
  assert.equal(r.directives[0].id, 'secrets');
});

test('very long lines are clipped', () => {
  const r = build([file('src/api/routes.js', [['-', 'app.use(rateLimit); ' + 'x'.repeat(1000)]])], []);
  assert.ok(r.files[0].hunks[0].lines[0].text.length <= 301);
});

test('a file with no diff says so honestly, and a rename with no changes says that', () => {
  const memories = [{ id: 'm', title: 'S3', severity: 'critical', files: ['terraform/s3.tf', 'src/new.js'] }];
  const r = build(
    [
      { filename: 'terraform/s3.tf', status: 'modified', additions: 4, deletions: 2, patch: null },
      { filename: 'src/new.js', previousFilename: 'src/old.js', status: 'renamed', additions: 0, deletions: 0, patch: null },
    ],
    memories
  );
  assert.deepEqual(r.files.map((f) => f.patchState), ['missing', 'missing']);
  assert.equal(r.files[0].patchNote, NO_DIFF_NOTE);
  assert.equal(r.files[1].patchNote, RENAMED_NOTE);
  assert.deepEqual(r.files[0].hunks, []);
  assert.equal(r.annotations[0].line, null);
  assert.equal(r.severity, 'critical');
});

test('a path-level note shows the start of the diff instead of nothing', () => {
  const r = build([file('db/migrations/001.sql', Array.from({ length: 50 }, (_, i) => ['+', `-- row ${i}`]), { file: { status: 'added' } })], []);
  assert.equal(r.annotations[0].line, null);
  assert.equal(r.files[0].hunks[0].lines.length, 20);
  assert.equal(r.files[0].hunks[0].trimmed, true);
});

test('only the first 8 annotated files keep hunks; the rest say they were omitted', () => {
  const files = Array.from({ length: 10 }, (_, i) => file(`db/migrations/${i}.sql`, [['+', 'x']], { file: { status: 'added' } }));
  const r = build(files, []);
  assert.equal(r.files.filter((f) => f.hunks.length > 0).length, 8);
  assert.equal(r.files[9].patchNote, OMITTED_NOTE);
  assert.deepEqual(r.files[9].hunks, []);
});

test('files without notes are listed without hunks', () => {
  const r = build([file('README.md', [['+', 'docs']]), file('src/auth/session.js', [['-', 'verify(x)']])]);
  assert.deepEqual(r.files[0].hunks, []);
  assert.equal(r.files[0].patchNote, null);
  assert.equal(r.files[1].hunks.length, 1);
});

test('the record is plain JSON that survives a round trip', () => {
  const r = build([file('src/auth/session.js', [['-', 'verify(x)'], ['+', 'x']])]);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test('reviewFiles (the pure step used by fixtures) marks source and sample', () => {
  const { record, analysis } = reviewFiles({ pr: PR, files: [file('src/auth/session.js', [['-', 'verify(x)']])], memories: sampleMemories, source: 'fixture', sample: true, now: new Date('2026-01-02T03:04:05Z') });
  assert.equal(record.source, 'fixture');
  assert.equal(record.sample, true);
  assert.equal(record.timestamp, '2026-01-02T03:04:05.000Z');
  assert.equal(analysis.severity, record.severity);
});
