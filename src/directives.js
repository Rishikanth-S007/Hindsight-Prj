// Shadow Architect - standing directives
//
// Six hard rules, each with a deterministic test over the changed files. A rule
// is triggered only by a concrete signal (a path plus a risky changed line, or a
// path on its own where that is the whole point), never by a loose substring of a
// file name. Each hit carries the file and line so the dashboard can point at it.
//
// `files` are the prepared files from matcher.js: { filename, status, hasPatch,
// changed: [{ type, text, no, side }] }. Hits never contain the matched text.

const { findSecret } = require('./secrets');

const AUTH_PATH = /(^|[/_.-])(auth|authn|authentication|session|jwt|login)([/_.-]|$)/i;
const AUTH_REMOVED = /\b(verify\w*|authenticate\w*|authorize\w*|requireAuth|isAuthenticated|checkAuth|expiresIn|expires_in|csrf\w*|bcrypt|passport|permissions?)\b/i;
const AUTH_ADDED = /\b(skipAuth|noAuth|bypass\w*|allowAll|rejectUnauthorized\s*:\s*false|verify\s*[:=]\s*false)\b/i;

const PAYMENT_PATH = /payment|stripe|checkout/i;
const RETRY_LINE = /\b(retr(?:y|ies|ied)|MAX_RETRIES|maxRetries|backoff|attempts?)\b/i;

const PROD_CONFIG_PATH = [
  /(^|\/)\.env(\.[\w.-]+)?$/,
  /(^|\/)(config|conf|settings)\/(prod|production)[\w.-]*$/i,
  /(^|\/)(prod|production)\.(json|ya?ml|toml|js|ts|ini)$/i,
];
const ENV_TEMPLATE = /\.(example|sample|template|dist)$/i;

const RATE_LIMIT_LINE = /\b(rate[-_ ]?limit\w*|rateLimiter|throttl\w*|slowDown)\b/i;
const RATE_LIMIT_PATH = /(^|[/_.-])(rate[-_]?limit\w*|throttl\w*)([/_.-]|$)/i;

const MIGRATION_PATH = [/(^|\/)(migrations?|migrate|db\/migrate)\//i, /\.sql$/i];

const SECRET_FILE_PATH = [/\.(pem|key|p12|pfx|keystore)$/i, /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/];

const MAX_HITS = 3;

function lineHits(file, test, side, reason) {
  const hits = [];
  for (const c of file.changed) {
    if (c.side === side && test(c.text)) {
      hits.push({ file: file.filename, line: c.no, side, reason });
      if (hits.length >= MAX_HITS) break;
    }
  }
  return hits;
}

const fileHit = (file, reason) => ({ file: file.filename, line: null, side: null, reason });
const isGone = (file) => file.status === 'removed';

const DIRECTIVES = [
  {
    id: 'auth',
    text: 'Never remove or weaken authentication mechanisms',
    severity: 'critical',
    evaluate(files) {
      const hits = [];
      for (const f of files) {
        if (AUTH_PATH.test(f.filename)) {
          hits.push(...lineHits(f, (t) => AUTH_REMOVED.test(t), 'old', 'A line that checks or limits authentication was removed.'));
        }
        hits.push(...lineHits(f, (t) => AUTH_ADDED.test(t), 'new', 'A line that skips or relaxes an authentication check was added.'));
      }
      return hits;
    },
  },
  {
    id: 'payment-retry',
    text: 'Payment retry logic must not be modified without security review',
    severity: 'critical',
    evaluate(files) {
      const hits = [];
      for (const f of files) {
        if (!PAYMENT_PATH.test(f.filename)) continue;
        const reason = 'Retry or backoff logic in a payment file changed.';
        const found = [...lineHits(f, (t) => RETRY_LINE.test(t), 'new', reason), ...lineHits(f, (t) => RETRY_LINE.test(t), 'old', reason)];
        hits.push(...found.slice(0, MAX_HITS));
      }
      return hits;
    },
  },
  {
    id: 'production-config',
    text: 'Production configuration must never be committed to code',
    severity: 'critical',
    evaluate(files) {
      return files
        .filter((f) => !isGone(f) && !ENV_TEMPLATE.test(f.filename) && PROD_CONFIG_PATH.some((re) => re.test(f.filename)))
        .map((f) => fileHit(f, 'This looks like a production or environment configuration file.'));
    },
  },
  {
    id: 'rate-limit',
    text: 'Rate limiting must never be removed',
    severity: 'critical',
    evaluate(files) {
      const hits = [];
      for (const f of files) {
        if (isGone(f) && RATE_LIMIT_PATH.test(f.filename)) {
          hits.push(fileHit(f, 'A rate limiting file was deleted.'));
          continue;
        }
        hits.push(...lineHits(f, (t) => RATE_LIMIT_LINE.test(t), 'old', 'A line that applies rate limiting was removed.'));
      }
      return hits;
    },
  },
  {
    id: 'migrations',
    text: 'Database migrations require additional scrutiny',
    severity: 'warning',
    evaluate(files) {
      return files
        .filter((f) => !isGone(f) && MIGRATION_PATH.some((re) => re.test(f.filename)))
        .map((f) => fileHit(f, 'This file is a database migration.'));
    },
  },
  {
    id: 'secrets',
    text: 'Secret management changes require immediate escalation',
    severity: 'critical',
    evaluate(files) {
      const hits = [];
      for (const f of files) {
        if (!isGone(f) && SECRET_FILE_PATH.some((re) => re.test(f.filename))) {
          hits.push(fileHit(f, 'This file type normally holds a key or certificate.'));
        }
        let count = 0;
        for (const c of f.changed) {
          if (c.side !== 'new') continue;
          const kind = findSecret(c.text);
          if (kind) {
            hits.push({ file: f.filename, line: c.no, side: 'new', reason: `This line looks like ${kind}. The value is hidden.` });
            if (++count >= MAX_HITS) break;
          }
        }
      }
      return hits;
    },
  },
];

module.exports = { DIRECTIVES };
