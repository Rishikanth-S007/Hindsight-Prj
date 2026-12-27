// Shadow Architect - GitHub Client
// Handles all GitHub API interactions via Octokit

const { Octokit } = require('@octokit/rest');
const { config } = require('./config');

// Unauthenticated client when GITHUB_TOKEN is unset; calls then fail visibly.
const octokit = new Octokit(config.github.token ? { auth: config.github.token } : {});

const owner = config.github.owner;
const repo = config.github.repo;

// ============================================================================
// Function 1: Get PR Files
// ============================================================================
// Returns array of { filename, patch, status, additions, deletions }
// Filters out binary files (no patch)

async function getPRFiles(prNumber) {
  try {
    console.log(`[GITHUB] Fetching files for PR #${prNumber}`);
    
    const response = await octokit.rest.pulls.listFiles({
      owner,
      repo,
      pull_number: prNumber,
    });

    // Filter out files without patches (binary files, deletions, etc)
    const files = response.data
      .filter(file => file.patch)
      .map(file => ({
        filename: file.filename,
        patch: file.patch,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
      }));

    console.log(`[GITHUB] Found ${files.length} files with patches`);
    return files;
  } catch (err) {
    console.error('[GITHUB] Error fetching PR files:', err.message);
    return [];
  }
}

// ============================================================================
// Function 2: Get PR Details
// ============================================================================
// Returns { title, body, author, baseBranch, headBranch, url }

async function getPRDetails(prNumber) {
  try {
    console.log(`[GITHUB] Fetching details for PR #${prNumber}`);
    
    const response = await octokit.rest.pulls.get({
      owner,
      repo,
      pull_number: prNumber,
    });

    const pr = response.data;
    return {
      title: pr.title,
      body: pr.body || '',
      author: pr.user.login,
      baseBranch: pr.base.ref,
      headBranch: pr.head.ref,
      url: pr.html_url,
    };
  } catch (err) {
    console.error('[GITHUB] Error fetching PR details:', err.message);
    return null;
  }
}

// ============================================================================
// Function 3: Post Review Comment
// ============================================================================
// Posts a comment as a PR review (visible inline)
// event: 'COMMENT' means just a comment, not APPROVE or REQUEST_CHANGES

async function postReviewComment(prNumber, body, commitId) {
  try {
    console.log(`[GITHUB] Posting review comment to PR #${prNumber}`);
    
    const response = await octokit.rest.pulls.createReview({
      owner,
      repo,
      pull_number: prNumber,
      commit_id: commitId,
      event: 'COMMENT',
      body: body,
    });

    console.log(`[GITHUB] Review comment posted successfully`);
    return response.data;
  } catch (err) {
    console.error('[GITHUB] Error posting review comment:', err.message);
    throw err; // Let caller handle fallback
  }
}

// ============================================================================
// Function 4: Post Issue Comment
// ============================================================================
// Fallback: posts a regular comment if review comment fails

async function postIssueComment(prNumber, body) {
  try {
    console.log(`[GITHUB] Posting issue comment to PR #${prNumber}`);
    
    const response = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: prNumber,
      body: body,
    });

    console.log(`[GITHUB] Issue comment posted successfully`);
    return response.data;
  } catch (err) {
    console.error('[GITHUB] Error posting issue comment:', err.message);
    throw err;
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  getPRFiles,
  getPRDetails,
  postReviewComment,
  postIssueComment,
};
