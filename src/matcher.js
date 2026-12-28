// Shadow Architect - matching engine
//
// Deterministic: the same files and memories always give the same result. A
// memory is surfaced only when something concrete ties it to the change: the file
// path, a directory it covers, or a function it names that appears in the changed
// lines or in the hunk's enclosing function. Nothing is surfaced on severity
// alone. Every match carries the file and line behind it.

const { parsePatch, changedLines, identifiers } = require('./patch');
const { DIRECTIVES } = require('./directives');

const SEVERITY_RANK = { clear: 0, info: 1, warning: 2, critical: 3 };
const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 };
const MAX_MEMORIES = 5;
const MAX_NOTES_PER_MEMORY_FILE = 1;

function normalizePath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.?\//, '');
}

function rank(severity) {
  return SEVERITY_RANK[severity] ?? SEVERITY_RANK.info;
}

function worse(a, b) {
  return rank(a) >= rank(b) ? a : b;
}

// Low-confidence matches can warn but never escalate to critical.
function effectiveSeverity(memory, confidence) {
  const sev = SEVERITY_RANK[memory.severity] === undefined ? 'info' : memory.severity;
  return confidence === 'low' && rank(sev) > rank('warning') ? 'warning' : sev;
}

// Parses each file once: hunks, changed lines, identifiers and enclosing functions.
function prepareFiles(files) {
  return (files || []).map((f) => {
    const hunks = parsePatch(f.patch);
    const changed = changedLines(hunks);

    const changedIdents = new Map(); // identifier -> first changed line it appears on
    for (const c of changed) {
      for (const id of identifiers(c.text)) {
        if (!changedIdents.has(id)) changedIdents.set(id, { no: c.no, side: c.side });
      }
    }

    const enclosing = new Map(); // identifier in a hunk header -> first changed line of that hunk
    hunks.forEach((hunk, i) => {
      const first = changed.find((c) => c.hunkIndex === i);
      if (!first) return;
      for (const id of identifiers(hunk.header)) {
        if (!enclosing.has(id)) enclosing.set(id, { no: first.no, side: first.side });
      }
    });

    return {
      filename: normalizePath(f.filename),
      previousFilename: f.previousFilename ? normalizePath(f.previousFilename) : null,
      status: f.status || 'modified',
      additions: f.additions || 0,
      deletions: f.deletions || 0,
      hasPatch: typeof f.patch === 'string' && f.patch !== '',
      hunks,
      changed,
      changedIdents,
      enclosing,
      firstChange: changed[0] ? { no: changed[0].no, side: changed[0].side } : null,
    };
  });
}

function matchMemory(memory, prepared) {
  const memoryFiles = (memory.files || []).map(normalizePath).filter(Boolean);
  const memoryFunctions = new Set(memory.functions || []);
  const perFile = new Map(); // filename -> best anchor and reasons

  let exactFile = false;
  let dirFile = false;
  let enclosingHit = false;
  let changedInMatchedFile = false;
  let enclosingElsewhere = false;
  let changedElsewhere = false;
  const matchedFiles = new Set();

  for (const f of prepared) {
    const paths = [f.filename, f.previousFilename].filter(Boolean);
    const reasons = [];
    let anchor = null; // lower priority number wins
    const setAnchor = (priority, no, side) => {
      if (!anchor || priority < anchor.priority) anchor = { priority, no, side };
    };

    let fileMatched = false;
    for (const mp of memoryFiles) {
      if (mp.endsWith('/')) {
        if (paths.some((p) => p.startsWith(mp))) {
          dirFile = true;
          fileMatched = true;
          reasons.push(`The file is inside ${mp}`);
          if (f.firstChange) setAnchor(4, f.firstChange.no, f.firstChange.side);
        }
      } else if (paths.some((p) => p === mp)) {
        exactFile = true;
        fileMatched = true;
        reasons.push(`The file is ${mp}`);
        if (f.firstChange) setAnchor(3, f.firstChange.no, f.firstChange.side);
      }
    }

    for (const fn of memoryFunctions) {
      const enc = f.enclosing.get(fn);
      if (enc) {
        reasons.push(`The change is inside ${fn}`);
        setAnchor(2, enc.no, enc.side);
        if (fileMatched) enclosingHit = true;
        else enclosingElsewhere = true;
      }
      const ch = f.changedIdents.get(fn);
      if (ch) {
        reasons.push(`${fn} appears in a changed line`);
        setAnchor(1, ch.no, ch.side);
        if (fileMatched) changedInMatchedFile = true;
        else changedElsewhere = true;
      }
    }

    if (reasons.length > 0) {
      if (fileMatched) matchedFiles.add(f.filename);
      perFile.set(f.filename, {
        file: f.filename,
        line: anchor ? anchor.no : null,
        side: anchor ? anchor.side : null,
        reasons: [...new Set(reasons)],
        hasPatch: f.hasPatch,
      });
    }
  }

  if (perFile.size === 0) return null;

  let confidence = 'low';
  if (exactFile || enclosingHit || changedInMatchedFile) confidence = 'high';
  else if (dirFile || enclosingElsewhere) confidence = 'medium';

  const score =
    (exactFile ? 10 : dirFile ? 4 : 0) +
    (enclosingHit ? 8 : enclosingElsewhere ? 4 : 0) +
    (changedInMatchedFile ? 5 : changedElsewhere ? 3 : 0) +
    Math.min(matchedFiles.size > 1 ? matchedFiles.size - 1 : 0, 3) * 0.5;

  return {
    memory,
    score,
    confidence,
    effectiveSeverity: effectiveSeverity(memory, confidence),
    locations: [...perFile.values()],
  };
}

function compareMatches(a, b) {
  return (
    CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
    b.score - a.score ||
    rank(b.effectiveSeverity) - rank(a.effectiveSeverity) ||
    String(b.memory.date || '').localeCompare(String(a.memory.date || '')) ||
    String(a.memory.id || a.memory.title).localeCompare(String(b.memory.id || b.memory.title))
  );
}

// files: [{ filename, previousFilename?, status, patch|null, additions, deletions }]
// memories: [{ id, title, severity, files, functions, ... }]
function analyze(files, memories) {
  const prepared = prepareFiles(files);
  const list = Array.isArray(memories) ? memories : [];

  const matches = list
    .map((m) => matchMemory(m, prepared))
    .filter(Boolean)
    .sort(compareMatches)
    .slice(0, MAX_MEMORIES);

  const directives = DIRECTIVES.map((d) => ({
    id: d.id,
    text: d.text,
    severity: d.severity,
    hits: d.evaluate(prepared),
  })).filter((d) => d.hits.length > 0);

  let severity = 'clear';
  for (const m of matches) severity = worse(severity, m.effectiveSeverity);
  for (const d of directives) severity = worse(severity, d.severity);

  const annotations = [];
  for (const m of matches) {
    for (const loc of m.locations.slice(0, MAX_NOTES_PER_MEMORY_FILE + 4)) {
      annotations.push({
        kind: 'memory',
        refId: m.memory.id || m.memory.title,
        severity: m.effectiveSeverity,
        confidence: m.confidence,
        file: loc.file,
        line: loc.line,
        side: loc.side,
        reasons: loc.reasons,
      });
    }
  }
  for (const d of directives) {
    for (const hit of d.hits) {
      annotations.push({
        kind: 'directive',
        refId: d.id,
        severity: d.severity,
        confidence: 'high',
        file: hit.file,
        line: hit.line,
        side: hit.side,
        reasons: [hit.reason],
      });
    }
  }

  return {
    severity,
    matches,
    directives,
    annotations,
    stats: {
      memoriesChecked: list.length,
      filesAnalyzed: prepared.length,
      filesWithoutPatch: prepared.filter((f) => !f.hasPatch).length,
    },
  };
}

module.exports = { analyze, prepareFiles, normalizePath, SEVERITY_RANK };
