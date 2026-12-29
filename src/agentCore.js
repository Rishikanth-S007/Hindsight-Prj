// Shadow Architect - Agent Core
// Main orchestration logic for processing PRs

const githubClient = require('./githubClient');
const hindsightClient = require('./hindsightClient');
const { analyze } = require('./matcher');
const { buildReviewRecord } = require('./reviewRecord');
const { redactPatch } = require('./secrets');
const llmClient = require('./llmClient');
const reviewStore = require('./reviewStore');
const { maybeReflect, appendReflection } = require('./reflect');
const { parsePullRequest } = require('./webhook');

// ============================================================================
// Pure step: files + memories in, review record out (no network, no disk)
// ============================================================================

function reviewFiles({ pr, files, memories, source = 'github', sample = false, now }) {
  const analysis = analyze(files, memories);
  const record = buildReviewRecord({ pr, files, memories, analysis, source, sample, now });
  return { analysis, record };
}

// ============================================================================
// Main Function: Process PR
// ============================================================================
// Runs once per accepted webhook. Records a review either way, and THROWS on
// failure so the caller can log it and let GitHub redeliver. It never posts a
// "looks fine" comment because a step failed.

async function processPR(payload, deps = {}) {
  const github = deps.githubClient || githubClient;
  const startTime = Date.now();

  const pr = parsePullRequest(payload);
  if (!pr) throw new Error('Malformed pull_request payload');
  const ref = { owner: pr.owner, repo: pr.repo };

  let record = {
    id: `${pr.owner}/${pr.repo}#${pr.number}@${pr.headSha.slice(0, 7)}`,
    status: 'ok',
    source: 'github',
    sample: false,
    repo: `${pr.owner}/${pr.repo}`,
    prNumber: pr.number,
    prTitle: pr.title,
    prAuthor: pr.author,
    headSha: pr.headSha,
    severity: 'clear',
    timestamp: new Date().toISOString(),
    commentPosted: false,
    memories: [],
    directives: [],
    annotations: [],
    files: [],
  };

  try {
    console.log(`[AGENT] PR ${record.repo}#${pr.number}: "${pr.title}" by ${pr.author}`);

    const { files, scanned, truncated } = await github.getPRFiles(ref, pr.number);

    if (files.length === 0) {
      record.status = 'skipped';
      record.filesScanned = 0;
      record.note = 'GitHub returned no changed files for this pull request.';
      record.processingTime = `${Date.now() - startTime}ms`;
      reviewStore.addReview(record);
      return record;
    }

    const memories = await hindsightClient.getAllMemories();
    const { analysis, record: built } = reviewFiles({ pr, files, memories });
    record = { ...built, filesScanned: scanned };
    if (truncated) record.note = `Only the first ${scanned} changed files were scanned.`;

    // Optional, gated, billed: see reflect.js. Never fails the review.
    record.reflection = await maybeReflect({ pr, analysis, key: record.id, deps: deps.reflect });

    // Secrets never reach the model or the comment.
    const safeFiles = files.map((f) => ({ ...f, patch: redactPatch(f.patch) }));
    const { text: warningText, summary } = await llmClient.generateWarningDetailed({
      prTitle: pr.title,
      prAuthor: pr.author,
      changedFiles: safeFiles,
      analysis,
      memoryCount: memories.length,
    });

    record.summary = summary;
    const commentText = appendReflection(warningText, record.reflection);

    try {
      await github.postReviewComment(ref, pr.number, commentText, pr.headSha);
      record.commentPosted = true;
    } catch (reviewErr) {
      console.warn(`[AGENT] Review comment failed (${reviewErr.status || reviewErr.message}); trying a plain comment`);
      try {
        await github.postIssueComment(ref, pr.number, commentText);
        record.commentPosted = true;
      } catch (issueErr) {
        throw new Error(`Could not post a comment to GitHub: ${issueErr.status || issueErr.message}`);
      }
    }

    record.processingTime = `${Date.now() - startTime}ms`;
    reviewStore.addReview(record);
    console.log(`[AGENT] PR #${pr.number} reviewed in ${record.processingTime} (${record.severity}, ${record.memories.length} memories)`);
    return record;
  } catch (err) {
    record.status = 'error';
    record.error = err.message;
    record.processingTime = `${Date.now() - startTime}ms`;
    reviewStore.addReview(record);
    console.error(`[AGENT] PR #${pr.number} failed: ${err.message}`);
    throw err;
  }
}

module.exports = { processPR, reviewFiles };
