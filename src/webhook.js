// Shadow Architect - webhook helpers (pure, unit-tested)

const crypto = require('crypto');

const SIGNATURE_RE = /^sha256=[0-9a-f]{64}$/;
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

// PR actions that should trigger a review.
const HANDLED_ACTIONS = new Set(['opened', 'synchronize', 'reopened', 'ready_for_review']);

// Constant-time check of GitHub's X-Hub-Signature-256 header.
function verifySignature(secret, rawBody, header) {
  if (!secret || !Buffer.isBuffer(rawBody) || typeof header !== 'string' || !SIGNATURE_RE.test(header)) {
    return false;
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(header.slice('sha256='.length), 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Pulls the fields we need out of a pull_request payload, or returns null when
// the payload is malformed. Owner and repo come from the payload (not from env).
function parsePullRequest(payload) {
  const pr = payload && payload.pull_request;
  const repository = payload && payload.repository;
  const number = pr && pr.number;
  const owner = repository && repository.owner && repository.owner.login;
  const repo = repository && repository.name;
  const headSha = pr && pr.head && pr.head.sha;
  const author = pr && pr.user && pr.user.login;

  if (!Number.isInteger(number) || number < 1) return null;
  if (typeof owner !== 'string' || !NAME_RE.test(owner)) return null;
  if (typeof repo !== 'string' || !NAME_RE.test(repo)) return null;
  if (typeof headSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(headSha)) return null;
  if (typeof author !== 'string' || !author) return null;

  return { owner, repo, number, headSha, author, title: typeof pr.title === 'string' ? pr.title : '' };
}

// A pull request that was closed by merging. Used to learn from reverts, hotfixes and incident
// fixes. Returns null for anything else, including a malformed payload. The title, body, branch
// and labels are attacker-controlled text: they are clipped here and sanitised before use.
function parseMergedPullRequest(payload) {
  if (!payload || payload.action !== 'closed') return null;
  const pr = payload.pull_request;
  if (!pr || pr.merged !== true) return null;
  const repository = payload.repository;
  const number = pr.number;
  const owner = repository && repository.owner && repository.owner.login;
  const repo = repository && repository.name;
  const author = pr.user && pr.user.login;
  if (!Number.isInteger(number) || number < 1) return null;
  if (typeof owner !== 'string' || !NAME_RE.test(owner)) return null;
  if (typeof repo !== 'string' || !NAME_RE.test(repo)) return null;
  if (typeof author !== 'string' || !author) return null;

  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const url = typeof pr.html_url === 'string' && /^https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/\d+$/.test(pr.html_url) ? pr.html_url : null;
  return {
    owner,
    repo,
    number,
    author,
    title: str(pr.title, 300),
    body: str(pr.body, 4000),
    headRef: str(pr.head && pr.head.ref, 200),
    labels: Array.isArray(pr.labels) ? pr.labels.map((l) => str(l && l.name, 60)).filter(Boolean).slice(0, 30) : [],
    mergedAt: str(pr.merged_at, 40),
    url,
  };
}

// With GITHUB_OWNER and GITHUB_REPO both set, only that repository is reviewed.
function isRepoAllowed(cfg, owner, repo) {
  const { owner: o, repo: r } = cfg.github;
  if (!o || !r) return true;
  return o.toLowerCase() === owner.toLowerCase() && r.toLowerCase() === repo.toLowerCase();
}

// Remembers recent X-GitHub-Delivery ids so a replayed delivery is not processed twice.
function createDeliveryTracker({ ttlMs = 60 * 60 * 1000, max = 2000, now = Date.now } = {}) {
  const seen = new Map(); // insertion order == time order

  function prune() {
    const t = now();
    for (const [id, at] of seen) {
      if (t - at > ttlMs) seen.delete(id);
      else break;
    }
    while (seen.size > max) seen.delete(seen.keys().next().value);
  }

  return {
    has(id) {
      prune();
      return seen.has(id);
    },
    add(id) {
      seen.delete(id);
      seen.set(id, now());
      prune();
    },
    forget(id) {
      seen.delete(id);
    },
    size: () => seen.size,
  };
}

module.exports = { verifySignature, parsePullRequest, parseMergedPullRequest, isRepoAllowed, createDeliveryTracker, HANDLED_ACTIONS };
