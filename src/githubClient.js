// Shadow Architect - GitHub client
// Every call takes the target repository as `{ owner, repo }` (taken from the
// webhook payload), so one deployment never posts into the wrong repository.

const { Octokit } = require('@octokit/rest');
const { config } = require('./config');

const MAX_FILES = 300; // files scanned per PR (GitHub allows up to 3000)
const COMMENT_MARKER = '<!-- shadow-architect:comment -->';
const MAX_COMMENT_PAGES = 10; // 1000 comments
const MAX_COMMENT_CHARS = 60000; // GitHub's limit is 65536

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

  // The account behind the token, so we can tell our own comments from someone pasting the marker.
  // A token that cannot ask (403) is remembered as unknown; a network error is not cached.
  let authLogin; // undefined = not asked, null = cannot be known
  async function getAuthLogin() {
    if (authLogin !== undefined) return authLogin;
    try {
      authLogin = (await octokit.rest.users.getAuthenticated()).data.login || null;
    } catch (err) {
      if ([401, 403, 404].includes(err.status)) authLogin = null;
      return null;
    }
    return authLogin;
  }

  // Our newest comment on this pull request: it starts with the marker AND was written by a bot
  // account or by the account behind the token.
  async function findOwnComment({ owner, repo }, prNumber) {
    const login = await getAuthLogin();
    let found = null;
    const pages = octokit.paginate.iterator(octokit.rest.issues.listComments, { owner, repo, issue_number: prNumber, per_page: 100 });
    let n = 0;
    for await (const page of pages) {
      for (const c of page.data) {
        const mine = c.user && (c.user.type === 'Bot' || (login && c.user.login === login));
        if (mine && typeof c.body === 'string' && c.body.startsWith(COMMENT_MARKER)) found = c;
      }
      if (++n >= MAX_COMMENT_PAGES) break;
    }
    return found;
  }

  // One comment per pull request, edited in place on every push, so a busy PR does not collect a
  // new comment each time. Returns { action: 'created' | 'updated' | 'unchanged', id }.
  // Falls back to a new comment if the old one cannot be listed or edited.
  async function upsertComment(ref, prNumber, body) {
    const full = `${COMMENT_MARKER}\n${String(body).slice(0, MAX_COMMENT_CHARS)}`;
    let existing = null;
    try {
      existing = await findOwnComment(ref, prNumber);
    } catch (err) {
      console.warn(`[GITHUB] Could not list comments on #${prNumber} (${err.status || err.message}); posting a new one`);
    }
    if (existing) {
      if (existing.body === full) return { action: 'unchanged', id: existing.id };
      try {
        await octokit.rest.issues.updateComment({ owner: ref.owner, repo: ref.repo, comment_id: existing.id, body: full });
        return { action: 'updated', id: existing.id };
      } catch (err) {
        if (![403, 404, 422].includes(err.status)) throw err;
        console.warn(`[GITHUB] Could not edit comment ${existing.id} (${err.status}); posting a new one`);
      }
    }
    const res = await octokit.rest.issues.createComment({ owner: ref.owner, repo: ref.repo, issue_number: prNumber, body: full });
    return { action: 'created', id: res.data.id };
  }

  return { getPRFiles, upsertComment };
}

const octokit = new Octokit({
  ...(config.github.token ? { auth: config.github.token } : {}),
  baseUrl: config.github.apiUrl,
  request: { timeout: 15000 },
});

module.exports = { createGithubClient, MAX_FILES, COMMENT_MARKER, ...createGithubClient({ octokit }) };
