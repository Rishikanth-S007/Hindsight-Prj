// Shadow Architect - GitHub client
// Every call takes the target repository as `{ owner, repo }` (taken from the
// webhook payload), so one deployment never posts into the wrong repository.

const { Octokit } = require('@octokit/rest');
const { config } = require('./config');

const MAX_FILES = 300; // files scanned per PR (GitHub allows up to 3000)

function createGithubClient({ octokit }) {
  // Returns { files, scanned, truncated }. Every changed file is returned; `patch`
  // is null for binary and very large files (those can still match by path).
  // Throws on any API error, so a failed fetch is never mistaken for "no changes".
  async function getPRFiles({ owner, repo }, prNumber) {
    const files = [];
    let scanned = 0;
    const pages = octokit.paginate.iterator(octokit.rest.pulls.listFiles, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    });

    for await (const page of pages) {
      for (const file of page.data) {
        scanned++;
        files.push({
          filename: file.filename,
          previousFilename: file.previous_filename || null,
          patch: file.patch || null,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
        });
        if (scanned >= MAX_FILES) break;
      }
      if (scanned >= MAX_FILES) break;
    }

    return { files, scanned, truncated: scanned >= MAX_FILES };
  }

  // Posts a review with event COMMENT (never approves or requests changes).
  async function postReviewComment({ owner, repo }, prNumber, body, commitId) {
    const response = await octokit.rest.pulls.createReview({
      owner,
      repo,
      pull_number: prNumber,
      commit_id: commitId,
      event: 'COMMENT',
      body,
    });
    return response.data;
  }

  // Fallback: a plain PR comment.
  async function postIssueComment({ owner, repo }, prNumber, body) {
    const response = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: prNumber,
      body,
    });
    return response.data;
  }

  return { getPRFiles, postReviewComment, postIssueComment };
}

const octokit = new Octokit({
  ...(config.github.token ? { auth: config.github.token } : {}),
  baseUrl: config.github.apiUrl,
  request: { timeout: 15000 },
});

module.exports = { createGithubClient, MAX_FILES, ...createGithubClient({ octokit }) };
