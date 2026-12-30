// Shadow Architect - admin token check for endpoints that write
//
// Authorization: Bearer <ADMIN_TOKEN>. Without ADMIN_TOKEN configured the write endpoints answer
// 503 (never "open"). The comparison is constant-time, and repeated wrong tokens from one
// address are slowed down: 10 failures in 10 minutes means 429 until the window passes.

const crypto = require('crypto');

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();

function tokensMatch(given, expected) {
  return crypto.timingSafeEqual(sha(given), sha(expected));
}

function createAdminGuard(getToken, { maxFailures = 10, windowMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const failures = new Map(); // ip -> { count, since }

  return function requireAdmin(req, res, next) {
    const token = getToken();
    if (!token) return res.status(503).json({ error: 'This endpoint is disabled because ADMIN_TOKEN is not set on the server.' });

    const ip = req.ip || 'unknown';
    const entry = failures.get(ip);
    if (entry && now() - entry.since > windowMs) failures.delete(ip);
    const current = failures.get(ip);
    if (current && current.count >= maxFailures) {
      res.setHeader('Retry-After', String(Math.ceil((windowMs - (now() - current.since)) / 1000)));
      return res.status(429).json({ error: 'Too many wrong admin tokens. Try again later.' });
    }

    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m || !tokensMatch(m[1], token)) {
      const e = failures.get(ip) || { count: 0, since: now() };
      e.count++;
      failures.set(ip, e);
      return res.status(401).json({ error: 'Missing or wrong admin token.' });
    }
    failures.delete(ip);
    return next();
  };
}

module.exports = { createAdminGuard, tokensMatch };
