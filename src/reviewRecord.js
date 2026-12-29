// Shadow Architect - review record (what reviews.json stores and the dashboard shows)
//
// Pure function: analysis in, plain JSON out. It keeps the exact diff hunks that
// each margin note points at (secrets redacted), and says honestly when a file has
// no diff to show. Nothing here talks to GitHub or Hindsight.

const { parsePatch } = require('./patch');
const { redactLine } = require('./secrets');

const MAX_FILES_WITH_HUNKS = 8;
const MAX_LINES_PER_FILE = 120;
const LONG_HUNK = 80;
const CONTEXT_AROUND = 8;
const FILE_LEVEL_LINES = 20;
const MAX_LINE_CHARS = 300;

const NO_DIFF_NOTE =
  'GitHub returned no text diff for this file (it is binary, or too large to include). It was matched by path only.';
const RENAMED_NOTE = 'This file was renamed without content changes, so there is no diff.';
const OMITTED_NOTE = 'The diff for this file is not stored, to keep the record small.';

function clip(text) {
  const safe = redactLine(text);
  return safe.length > MAX_LINE_CHARS ? safe.slice(0, MAX_LINE_CHARS) + '…' : safe;
}

const lineKey = (side, no) => `${side}:${no}`;

function annotatedKeys(annotations, filename) {
  const keys = new Set();
  for (const a of annotations) {
    if (a.file === filename && a.line !== null) keys.add(lineKey(a.side, a.line));
  }
  return keys;
}

function hunkContains(hunk, keys) {
  return hunk.lines.some((l) =>
    l.type === 'del' ? keys.has(lineKey('old', l.oldNo)) : keys.has(lineKey('new', l.newNo))
  );
}

// Keeps lines within CONTEXT_AROUND of an annotated line (long hunks only).
function windowLines(hunk, keys) {
  if (hunk.lines.length <= LONG_HUNK) return { lines: hunk.lines, trimmed: false };
  const keep = new Set();
  hunk.lines.forEach((l, i) => {
    const hit = l.type === 'del' ? keys.has(lineKey('old', l.oldNo)) : keys.has(lineKey('new', l.newNo));
    if (hit) {
      for (let j = Math.max(0, i - CONTEXT_AROUND); j <= Math.min(hunk.lines.length - 1, i + CONTEXT_AROUND); j++) keep.add(j);
    }
  });
  const lines = hunk.lines.filter((_, i) => keep.has(i));
  return { lines, trimmed: lines.length < hunk.lines.length };
}

function storedLine(l) {
  return { type: l.type, oldNo: l.oldNo, newNo: l.newNo, text: clip(l.text) };
}

function buildHunks(file, annotations) {
  const keys = annotatedKeys(annotations, file.filename);
  const parsed = parsePatch(file.patch);
  const out = [];
  let used = 0;
  let truncated = false;

  const candidates =
    keys.size > 0
      ? parsed.filter((h) => hunkContains(h, keys))
      : parsed.slice(0, 1); // path-level notes: show the start of the diff

  for (const hunk of candidates) {
    let lines;
    let trimmed;
    if (keys.size > 0) {
      ({ lines, trimmed } = windowLines(hunk, keys));
    } else {
      lines = hunk.lines.slice(0, FILE_LEVEL_LINES);
      trimmed = lines.length < hunk.lines.length;
    }
    if (used + lines.length > MAX_LINES_PER_FILE) {
      lines = lines.slice(0, Math.max(0, MAX_LINES_PER_FILE - used));
      trimmed = true;
      truncated = true;
    }
    if (lines.length === 0) break;
    used += lines.length;
    out.push({ header: hunk.header, trimmed, lines: lines.map(storedLine) });
    if (truncated) break;
  }
  return out;
}

function fileRecord(file, annotations, allowHunks) {
  const base = {
    filename: file.filename,
    previousFilename: file.previousFilename || null,
    status: file.status || 'modified',
    additions: file.additions || 0,
    deletions: file.deletions || 0,
    patchState: 'ok',
    patchNote: null,
    hunks: [],
  };
  const hasPatch = typeof file.patch === 'string' && file.patch !== '';
  if (!hasPatch) {
    base.patchState = 'missing';
    base.patchNote = base.status === 'renamed' && !base.additions && !base.deletions ? RENAMED_NOTE : NO_DIFF_NOTE;
    return base;
  }
  const annotated = annotations.some((a) => a.file === file.filename);
  if (annotated) {
    if (allowHunks) base.hunks = buildHunks(file, annotations);
    else base.patchNote = OMITTED_NOTE;
  }
  return base;
}

function buildReviewRecord({ pr, files, memories = [], analysis, source = 'github', sample = false, now = new Date() }) {
  const annotations = analysis.annotations.map((a, i) => ({ id: `a${i + 1}`, ...a }));
  const annotatedFiles = new Set(annotations.map((a) => a.file));

  let hunkFiles = 0;
  const fileRecords = files.map((f) => {
    const wants = annotatedFiles.has(f.filename);
    const allow = wants && hunkFiles < MAX_FILES_WITH_HUNKS;
    if (allow) hunkFiles++;
    return fileRecord(f, annotations, allow);
  });

  return {
    id: `${pr.owner}/${pr.repo}#${pr.number}@${String(pr.headSha).slice(0, 7)}`,
    status: 'ok',
    source,
    sample,
    repo: `${pr.owner}/${pr.repo}`,
    prNumber: pr.number,
    prTitle: pr.title,
    prAuthor: pr.author,
    headSha: pr.headSha,
    severity: analysis.severity,
    timestamp: now.toISOString(),
    filesScanned: files.length,
    memoriesChecked: analysis.stats.memoriesChecked,
    commentPosted: false,
    reflection: null, // set by the agent for real pull requests; null for fixtures
    summary: null, // { status: 'ok' | 'skipped' | 'failed', reason?, model? }, set by the agent; null for fixtures
    memories: analysis.matches.map((m) => ({
      id: m.memory.id || m.memory.title,
      title: m.memory.title,
      type: m.memory.type,
      severity: m.memory.severity,
      effectiveSeverity: m.effectiveSeverity,
      confidence: m.confidence,
      date: m.memory.date || null,
      sample: Boolean(m.memory.sample),
      description: m.memory.description || '',
      resolution: m.memory.resolution || '',
      saferPath: m.memory.saferPath || '',
      files: m.memory.files || [],
    })),
    directives: analysis.directives.map((d) => ({ id: d.id, text: d.text, severity: d.severity })),
    annotations,
    files: fileRecords,
  };
}

module.exports = { buildReviewRecord, NO_DIFF_NOTE, RENAMED_NOTE, OMITTED_NOTE };
