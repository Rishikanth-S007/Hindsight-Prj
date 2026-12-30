// Shadow Architect - build sample reviews from fixture pull requests
//
//   npm run fixtures   writes public/sample/*.json (the dashboard's preview data)
//   npm run demo       also writes data/reviews.json and data/memories.json so the
//                      local dashboard shows the sample reviews without a webhook
//
// The reviews are produced by the real matcher, not typed by hand. Everything is
// marked as sample data.

const fs = require('fs');
const path = require('path');
const { sampleMemories } = require('../src/sampleMemories');
const { reviewFiles } = require('../src/agentCore');
const { writeJsonAtomic } = require('../src/jsonFile');
const { publicSummary, buildConfig } = require('../src/config');
const { buildStatus } = require('../src/status');
const { classifyMergedPR, buildCandidate } = require('../src/learning');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE_DIR = path.join(ROOT, 'fixtures', 'prs');
const SAMPLE_DIR = path.join(ROOT, 'public', 'sample');
const MERGED_DIR = path.join(ROOT, 'fixtures', 'merged');

function loadFixtures() {
  return fs
    .readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8')))
    .sort((a, b) => String(b.reviewedAt).localeCompare(String(a.reviewedAt)) || b.number - a.number);
}

function buildReviews(memories = sampleMemories) {
  return loadFixtures().map((fx) => {
    const [owner, repo] = fx.repo.split('/');
    const { record } = reviewFiles({
      pr: { owner, repo, number: fx.number, title: fx.title, author: fx.author, headSha: fx.headSha },
      files: fx.files,
      memories,
      source: 'fixture',
      sample: true,
      now: new Date(fx.reviewedAt),
    });
    record.commentPosted = null; // nothing is posted for a fixture
    return record;
  });
}

// Candidate memories drafted by the real classifier from merged-PR fixtures. All marked sample.
function buildCandidates() {
  return fs
    .readdirSync(MERGED_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(MERGED_DIR, f), 'utf8')))
    .map((fx) => {
      const [owner, repo] = fx.repo.split('/');
      const pr = { owner, repo, number: fx.number, title: fx.title, body: fx.body, headRef: fx.headRef, labels: fx.labels, author: fx.author, mergedAt: fx.mergedAt, url: null };
      return buildCandidate({ pr, cls: classifyMergedPR(pr), files: fx.files, now: new Date(fx.mergedAt), sample: true });
    })
    .sort((a, b) => String(b.mergedAt).localeCompare(String(a.mergedAt)));
}

// What /api/status would say for a plain local install, for the static preview.
function previewStatus(memories, candidates = []) {
  const cfg = buildConfig({});
  const status = buildStatus(
    cfg,
    { hindsight: { state: 'disabled', lastError: null, lastOkAt: null }, memories: { source: 'sample', count: memories.length, sample: true } },
    new Date('2026-12-22T09:15:00Z'),
    null,
    null,
    { pending: candidates.filter((c) => c.status === 'pending').length, approved: 0, rejected: 0 }
  );
  return { ...status, preview: true };
}

function build({ writeData = false } = {}) {
  const memories = sampleMemories;
  const reviews = buildReviews(memories);
  const candidates = buildCandidates();
  const out = { reviews, memories, candidates, status: previewStatus(memories, candidates) };

  writeJsonAtomic(path.join(SAMPLE_DIR, 'reviews.json'), reviews);
  writeJsonAtomic(path.join(SAMPLE_DIR, 'memories.json'), memories);
  writeJsonAtomic(path.join(SAMPLE_DIR, 'candidates.json'), candidates);
  writeJsonAtomic(path.join(SAMPLE_DIR, 'status.json'), out.status);

  if (writeData) {
    const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
    writeJsonAtomic(path.join(dataDir, 'reviews.json'), reviews);
    writeJsonAtomic(path.join(dataDir, 'memories.json'), memories);
  }
  return out;
}

if (require.main === module) {
  const writeData = process.argv.includes('--data');
  const { reviews } = build({ writeData });
  console.log(`[FIXTURES] ${reviews.length} sample reviews written to public/sample${writeData ? ' and data/' : ''}`);
  reviews.forEach((r) => console.log(`  #${r.prNumber} ${r.severity.padEnd(8)} ${r.memories.length} memories, ${r.directives.length} rules, ${r.annotations.length} notes`));
}

module.exports = { build, buildReviews, buildCandidates, loadFixtures, previewStatus };
