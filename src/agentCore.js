// Shadow Architect - Agent Core
// Main orchestration logic for processing PRs

const githubClient = require('./githubClient');
const hindsightClient = require('./hindsightClient');
const llmClient = require('./llmClient');
const reviewStore = require('./reviewStore');
const { parsePullRequest } = require('./webhook');

// ============================================================================
// REGEX PATTERNS - Extract function names from diffs
// ============================================================================

const FUNCTION_PATTERNS = [
  /function\s+(\w+)/gi,
  /const\s+(\w+)\s*=/gi,
  /async\s+function\s+(\w+)/gi,
  /class\s+(\w+)/gi,
  /export\s+(?:async\s+)?function\s+(\w+)/gi,
];

// ============================================================================
// Function: Extract Function Names from Patches
// ============================================================================

function extractFunctionNames(patches) {
  const functions = new Set();

  for (const patch of patches) {
    for (const pattern of FUNCTION_PATTERNS) {
      let match;
      while ((match = pattern.exec(patch)) !== null) {
        if (match[1]) {
          functions.add(match[1]);
          if (functions.size >= 20) break; // Max 20 functions
        }
      }
      if (functions.size >= 20) break;
    }
    if (functions.size >= 20) break;
  }

  return Array.from(functions);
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

  const review = {
    status: 'ok',
    repo: `${pr.owner}/${pr.repo}`,
    prNumber: pr.number,
    prTitle: pr.title,
    prAuthor: pr.author,
    severity: 'clear',
    memoriesFound: 0,
    memoryTitles: [],
    directivesTriggered: 0,
    hindsightSource: null,
    filesScanned: 0,
    commentPosted: false,
    timestamp: new Date().toISOString(),
  };

  try {
    console.log(`[AGENT] PR ${review.repo}#${pr.number}: "${pr.title}" by ${pr.author}`);

    // Step 1: changed files (throws if GitHub cannot be reached)
    const { files: changedFiles, scanned, truncated } = await github.getPRFiles(ref, pr.number);
    review.filesScanned = scanned;
    if (truncated) review.note = `Only the first ${scanned} files were scanned.`;

    if (changedFiles.length === 0) {
      review.status = 'skipped';
      review.note = 'No text diffs to review (binary or very large files only).';
      review.processingTime = `${Date.now() - startTime}ms`;
      reviewStore.addReview(review);
      console.log(`[AGENT] PR #${pr.number}: nothing reviewable, skipped`);
      return review;
    }

    // Step 2: searchable context from the diffs
    const filenames = changedFiles.map((f) => f.filename);
    const patches = changedFiles.map((f) => f.patch);
    const functions = extractFunctionNames(patches);

    // Step 3: reflect against stored memory
    const reflection = await hindsightClient.reflectOnPR({
      files: filenames,
      functions,
      description: pr.title,
      diff: patches.join('\n'),
    });

    const memories = reflection.basedOn?.memories || [];
    const triggeredDirectives = reflection.basedOn?.directives || [];
    review.hindsightSource = reflection.source;
    review.memoriesFound = memories.length;
    review.memoryTitles = memories.map((m) => m.title);
    review.directivesTriggered = triggeredDirectives.length;

    // Step 4: overall severity
    if (triggeredDirectives.length > 0) {
      review.severity = 'critical';
    } else if (memories.some((m) => m.severity === 'critical')) {
      review.severity = 'critical';
    } else if (memories.some((m) => m.severity === 'warning')) {
      review.severity = 'warning';
    }

    // Step 5: comment text
    const warningText = await llmClient.generateWarning({
      prTitle: pr.title,
      prAuthor: pr.author,
      changedFiles,
      memories,
      hindsightReasoning: reflection.reasoning,
      triggeredDirectives,
      hasMemories: memories.length > 0,
      hasDirectives: triggeredDirectives.length > 0,
      reflectionSource: reflection.source,
      memoryCount: hindsightClient.getStatus().memories.count,
    });

    // Step 6: post (review first, plain comment as fallback)
    try {
      await github.postReviewComment(ref, pr.number, warningText, pr.headSha);
      review.commentPosted = true;
    } catch (reviewErr) {
      console.warn(`[AGENT] Review comment failed (${reviewErr.status || reviewErr.message}); trying a plain comment`);
      try {
        await github.postIssueComment(ref, pr.number, warningText);
        review.commentPosted = true;
      } catch (issueErr) {
        throw new Error(`Could not post a comment to GitHub: ${issueErr.status || issueErr.message}`);
      }
    }

    review.processingTime = `${Date.now() - startTime}ms`;
    reviewStore.addReview(review);
    console.log(`[AGENT] PR #${pr.number} reviewed in ${review.processingTime} (${review.severity}, ${memories.length} memories)`);
    return review;
  } catch (err) {
    review.status = 'error';
    review.error = err.message;
    review.processingTime = `${Date.now() - startTime}ms`;
    reviewStore.addReview(review);
    console.error(`[AGENT] PR #${pr.number} failed: ${err.message}`);
    throw err;
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  processPR,
  extractFunctionNames,
};
