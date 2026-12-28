// Shadow Architect - secret detection and redaction
//
// Used to (a) flag committed secrets and (b) make sure a secret that appears in
// a diff is never stored in reviews.json, shown on the dashboard, or sent to an
// LLM. Detection reports only a KIND, never the matched text.

const PATTERNS = [
  { kind: 'an AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'a private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'a GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/ },
  { kind: 'a Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'a Groq API key', re: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { kind: 'a JSON web token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  {
    kind: 'a hard-coded credential',
    re: /\b(?:secret|api[_-]?key|access[_-]?key|auth[_-]?token|token|passw(?:or)?d|private[_-]?key)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i,
  },
];

const REDACTED = '[redacted: possible secret]';

// Returns the kind of secret on this line, or null.
function findSecret(text) {
  if (typeof text !== 'string') return null;
  for (const { kind, re } of PATTERNS) {
    if (re.test(text)) return kind;
  }
  return null;
}

// Replaces a whole line that looks like it holds a secret.
function redactLine(text) {
  return findSecret(text) ? REDACTED : text;
}

// Redacts every line of a unified diff patch (keeps the leading +/-/space marker).
function redactPatch(patch) {
  if (typeof patch !== 'string') return patch;
  return patch
    .split('\n')
    .map((line) => {
      if (line.startsWith('@@') || !findSecret(line)) return line;
      const marker = '+- '.includes(line[0]) ? line[0] : ' ';
      return marker + REDACTED;
    })
    .join('\n');
}

module.exports = { findSecret, redactLine, redactPatch, REDACTED };
