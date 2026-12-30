// Shadow Architect - approval queue
//
// Candidate memories drafted from merged revert, hotfix and incident pull requests. Nothing
// here is a memory until a person approves it. Kept in memory and mirrored to
// data/candidates.json with atomic writes; a corrupt file is moved aside, not overwritten.

const { config } = require('./config');
const { writeJsonAtomic, readJson, quarantine } = require('./jsonFile');

const MAX_CANDIDATES = 200;
let candidates = null;

function load() {
  const file = config.paths.candidatesFile;
  const result = readJson(file);
  if (result.status === 'ok' && Array.isArray(result.data)) return result.data;
  if (result.status === 'missing') return [];
  try {
    const moved = quarantine(file);
    console.warn(`[CANDIDATES] candidates.json was unreadable; kept a copy at ${moved}`);
  } catch (err) {
    console.warn('[CANDIDATES] candidates.json was unreadable and could not be moved:', err.message);
  }
  return [];
}

function all() {
  if (candidates === null) candidates = load();
  return candidates;
}

function save() {
  try {
    writeJsonAtomic(config.paths.candidatesFile, candidates);
  } catch (err) {
    console.warn('[CANDIDATES] Could not save candidates to disk:', err.message);
  }
}

// Newest first; pending ones are never dropped to make room.
function list() {
  return [...all()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

const get = (id) => all().find((c) => c.id === id) || null;

// Returns false when this pull request already has a candidate (a redelivered webhook).
function add(candidate) {
  if (get(candidate.id)) return false;
  candidates = [candidate, ...all()];
  while (candidates.length > MAX_CANDIDATES) {
    // Drop the oldest decided candidate; a pending one is never dropped.
    let idx = -1;
    for (let k = candidates.length - 1; k >= 0; k--) {
      if (candidates[k].status !== 'pending') { idx = k; break; }
    }
    if (idx < 0) break;
    candidates.splice(idx, 1);
  }
  save();
  return true;
}

// Moves a pending candidate to a decision. Returns the updated candidate, or null if it
// is missing or already decided (so a double click cannot approve twice).
function decide(id, status, fields = {}) {
  const c = get(id);
  if (!c || c.status !== 'pending') return null;
  Object.assign(c, fields, { status, decidedAt: new Date().toISOString() });
  save();
  return c;
}

function counts() {
  const n = { pending: 0, approved: 0, rejected: 0 };
  for (const c of all()) if (n[c.status] !== undefined) n[c.status]++;
  return n;
}

function _reset() {
  candidates = null;
}

module.exports = { list, get, add, decide, counts, _reset, MAX_CANDIDATES };
