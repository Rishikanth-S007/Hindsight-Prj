const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { writeJsonAtomic, readJson, quarantine } = require('../src/jsonFile');
const { tmpDir, runNode } = require('../test-support/helpers');

test('writeJsonAtomic creates folders, overwrites, and leaves no temp files', () => {
  const dir = path.join(tmpDir(), 'nested', 'deeper');
  const file = path.join(dir, 'x.json');
  writeJsonAtomic(file, { a: 1 });
  writeJsonAtomic(file, { a: 2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2 });
  assert.deepEqual(fs.readdirSync(dir), ['x.json']);
});

test('writeJsonAtomic cleans up its temp file and keeps the old data when the write fails', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'x.json');
  writeJsonAtomic(file, { keep: true });
  const circular = {};
  circular.self = circular;
  assert.throws(() => writeJsonAtomic(file, circular));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { keep: true });
  assert.deepEqual(fs.readdirSync(dir), ['x.json']);
});

test('readJson reports missing, ok and corrupt; quarantine keeps the bad file', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'x.json');
  assert.equal(readJson(file).status, 'missing');
  fs.writeFileSync(file, '{nope');
  assert.equal(readJson(file).status, 'corrupt');
  const moved = quarantine(file);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(moved, 'utf8'), '{nope');
  writeJsonAtomic(file, [1]);
  assert.deepEqual(readJson(file), { status: 'ok', data: [1] });
});

test('a corrupt reviews.json is set aside, not overwritten, and the store starts empty', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'reviews.json'), '[{"broken"');
  const r = await runNode(`
    const rs = require('./src/reviewStore');
    const before = rs.getReviews().length;
    rs.addReview({ prNumber: 1, status: 'ok' });
    console.log('RESULT:' + JSON.stringify({ before, after: rs.getReviews().length }));
  `, { DATA_DIR: dir });
  assert.deepEqual(r.json, { before: 0, after: 1 });
  const files = fs.readdirSync(dir);
  assert.ok(files.some((f) => f.startsWith('reviews.json.corrupt-')), files.join(','));
  assert.equal(fs.readFileSync(path.join(dir, files.find((f) => f.includes('corrupt'))), 'utf8'), '[{"broken"');
  assert.ok(!files.some((f) => f.endsWith('.tmp')));
});
