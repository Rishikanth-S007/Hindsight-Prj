// Shadow Architect - unified diff parsing
//
// GitHub's `patch` field is a unified diff without the ---/+++ file headers: it
// starts at the first "@@ -a,b +c,d @@ context" line. We parse it into hunks with
// real line numbers so a match can point at an exact line.

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const IDENT_RE = /[A-Za-z_$][\w$]*/g;

// Returns [{ header, oldStart, newStart, lines: [{ type, text, oldNo, newNo }] }].
// type is 'add' | 'del' | 'ctx'; oldNo is null for added lines, newNo for deleted.
function parsePatch(patch) {
  if (typeof patch !== 'string' || patch === '') return [];
  const hunks = [];
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;

  for (const raw of patch.split('\n')) {
    const m = HUNK_RE.exec(raw);
    if (m) {
      hunk = { header: m[5] || '', oldStart: Number(m[1]), newStart: Number(m[3]), lines: [] };
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      hunks.push(hunk);
      continue;
    }
    if (!hunk || raw.startsWith('\\')) continue; // "\ No newline at end of file"

    const marker = raw[0];
    const text = raw.slice(1);
    if (marker === '+') hunk.lines.push({ type: 'add', text, oldNo: null, newNo: newNo++ });
    else if (marker === '-') hunk.lines.push({ type: 'del', text, oldNo: oldNo++, newNo: null });
    else if (marker === ' ') hunk.lines.push({ type: 'ctx', text, oldNo: oldNo++, newNo: newNo++ });
    // anything else (such as the empty string after the final newline) is ignored
  }
  return hunks;
}

// The lines that actually changed, each with the line number on its own side.
function changedLines(hunks) {
  const out = [];
  hunks.forEach((hunk, hunkIndex) => {
    for (const line of hunk.lines) {
      if (line.type === 'add') out.push({ type: 'add', text: line.text, no: line.newNo, side: 'new', hunkIndex });
      else if (line.type === 'del') out.push({ type: 'del', text: line.text, no: line.oldNo, side: 'old', hunkIndex });
    }
  });
  return out;
}

// All identifiers in a piece of text (whole words only).
function identifiers(text) {
  return text.match(IDENT_RE) || [];
}

module.exports = { parsePatch, changedLines, identifiers };
