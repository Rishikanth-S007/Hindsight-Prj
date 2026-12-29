// Shadow Architect - text safety helpers
//
// Two directions of untrusted text:
//   in:  PR titles, file names, diffs and memory text that go INTO a model prompt
//        (escapeUntrusted keeps them from closing our delimiter tags or adding lines);
//   out: model text that goes ONTO a GitHub comment
//        (sanitizeModelText removes anything that can leak data or notify people).

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

// GitHub notifies anyone @mentioned, so generated text must not contain live mentions.
function defang(text) {
  return String(text).replace(/@(?=[A-Za-z0-9_-])/g, '@\u200b');
}

// For text placed inside <tag>...</tag> in a prompt: no control characters, no "<" so the
// text cannot close or open a tag, clipped to `max` characters. By default all whitespace,
// including newlines, collapses to single spaces so a value stays on one line; a diff line
// passes collapse:false to keep its indentation.
function escapeUntrusted(text, max = 300, { collapse = true } = {}) {
  let t = String(text ?? '').replace(CONTROL, ' ').replace(/</g, '&lt;');
  t = collapse ? t.replace(/\s+/g, ' ').trim() : t.replace(/[\r\n]+/g, ' ');
  return t.length > max ? `${t.slice(0, max)}...` : t;
}

// Cut at the last sentence end if there is one, else at the limit.
function clipAtSentence(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > max * 0.5 ? cut.slice(0, end + 1) : `${cut.trimEnd()}...`;
}

// A markdown image or link can carry data to another server (the URL is requested when the
// comment is viewed), and raw HTML can hide content, so none of them survive.
function sanitizeModelText(text, { max = 1200 } = {}) {
  let t = String(text ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, ' ');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\bhttps?:\/\/\S+/gi, '[link removed]').replace(/\bwww\.\S+/gi, '[link removed]');
  t = t.replace(/<[^>\n]{0,200}>/g, '');
  t = t.replace(/^[ \t]{0,3}#{1,6}[ \t]*/gm, '');
  t = t.replace(/\n{3,}/g, '\n\n').trim();
  return defang(clipAtSentence(t, max));
}

// Phrases that would tell a reviewer the change is fine. A model that read a hostile PR
// description can be talked into them, so such a summary is dropped, not posted.
const SAFETY_CLAIM = /\b(safe to merge|looks safe|is safe|are safe|no (?:issues?|risks?|concerns?|problems?)|lgtm|approved?|good to (?:go|merge)|ready to merge)\b/i;
function claimsSafety(text) {
  return SAFETY_CLAIM.test(String(text ?? ''));
}

module.exports = { defang, escapeUntrusted, sanitizeModelText, claimsSafety };
