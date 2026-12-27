// Shadow Architect - Agent Core
// Main orchestration logic for processing PRs

const githubClient = require('./githubClient');
const hindsightClient = require('./hindsightClient');
const llmClient = require('./llmClient');
const reviewStore = require('./reviewStore');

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
// This is the core orchestrator that runs on every PR event

async function processPR(payload) {
  const startTime = Date.now();
  let commentPosted = false;
  let overallSeverity = 'clear';

  try {
    // Step 1: Extract PR metadata
    console.log(`[AGENT] Processing PR webhook`);

    const prNumber = payload.pull_request.number;
    const prTitle = payload.pull_request.title;
    const prAuthor = payload.pull_request.user.login;
    const commitId = payload.pull_request.head.sha;

    console.log(`[AGENT] PR #${prNumber}: "${prTitle}" by ${prAuthor}`);

    // Step 2: Fetch changed files from GitHub
    console.log(`[AGENT] Fetching changed files...`);

    const changedFiles = await githubClient.getPRFiles(prNumber);
    if (!changedFiles || changedFiles.length === 0) {
      console.log(`[AGENT] No files found for PR #${prNumber}`);
      return;
    }

    console.log(`[AGENT] Found ${changedFiles.length} changed files`);

    // Step 3: Extract searchable context from diffs
    console.log(`[AGENT] Extracting context from diffs...`);

    const filenames = changedFiles.map(f => f.filename);
    const patches = changedFiles.map(f => f.patch);
    const functions = extractFunctionNames(patches);

    console.log(`[AGENT] Extracted ${functions.length} function names: ${functions.slice(0, 5).join(', ')}${functions.length > 5 ? '...' : ''}`);

    // Step 4: Reflect on PR using Hindsight agentic reasoning
    console.log(`[AGENT] Reflecting on PR with Hindsight agentic reasoning...`);

    const reflection = await hindsightClient.reflectOnPR({
      files: filenames,
      functions: functions,
      description: prTitle,
      diff: patches.join('\n'),
    });

    const memories = reflection.basedOn?.memories || [];
    const triggeredDirectives = reflection.basedOn?.directives || [];
    const hindsightReasoning = reflection.reasoning;
    const reflectionSource = reflection.source;

    console.log(`[AGENT] Reflection complete: ${memories.length} memories, ${triggeredDirectives.length} directives, source: ${reflectionSource}`);

    // Step 5: Determine overall severity
    if (triggeredDirectives.length > 0) {
      overallSeverity = 'critical';  // Directive violations are always critical
    } else if (memories.length > 0) {
      if (memories.some(m => m.severity === 'critical')) {
        overallSeverity = 'critical';
      } else if (memories.some(m => m.severity === 'warning')) {
        overallSeverity = 'warning';
      }
    }

    console.log(`[AGENT] Overall severity: ${overallSeverity}`);

    // Step 6: Generate warning text from LLM with Hindsight context
    console.log(`[AGENT] Generating warning from LLM with Hindsight reasoning...`);

    const warningText = await llmClient.generateWarning({
      prTitle,
      prAuthor,
      changedFiles,
      memories,
      hindsightReasoning,
      triggeredDirectives,
      hasMemories: memories.length > 0,
      hasDirectives: triggeredDirectives.length > 0,
      reflectionSource,
      memoryCount: hindsightClient.getStatus().memories.count,
    });

    console.log(`[AGENT] Warning generated (${warningText.length} chars)`);

    // Step 7: Post comment to GitHub
    console.log(`[AGENT] Posting comment to GitHub...`);

    try {
      await githubClient.postReviewComment(prNumber, warningText, commitId);
      commentPosted = true;
      console.log(`[AGENT] ✓ Review comment posted`);
    } catch (reviewErr) {
      console.log(`[AGENT] Review comment failed, trying issue comment...`);

      try {
        await githubClient.postIssueComment(prNumber, warningText);
        commentPosted = true;
        console.log(`[AGENT] ✓ Issue comment posted (fallback)`);
      } catch (issueErr) {
        console.error(`[AGENT] Both comment methods failed:`, issueErr.message);
      }
    }

    // Step 8: Log review to server's in-memory log
    console.log(`[AGENT] Logging review...`);

    const review = {
      prNumber,
      prTitle,
      prAuthor,
      severity: overallSeverity,
      memoriesFound: memories.length,
      memoryTitles: memories.map(m => m.title),
      directivesTriggered: triggeredDirectives.length,
      hindsightSource: reflectionSource,
      timestamp: new Date().toISOString(),
      commentPosted,
      processingTime: `${Date.now() - startTime}ms`,
    };

    reviewStore.addReview(review);

    console.log(
      `[AGENT] ✓ PR processed in ${Date.now() - startTime}ms (${overallSeverity} severity, ${memories.length} memories)`
    );
  } catch (err) {
    console.error(`[AGENT] Error processing PR:`, err);
    // Never crash the server - log and continue
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  processPR,
};
