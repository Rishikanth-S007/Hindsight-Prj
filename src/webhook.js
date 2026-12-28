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

module.exports = { verifySignature, parsePullRequest, isRepoAllowed, createDeliveryTracker, HANDLED_ACTIONS };
