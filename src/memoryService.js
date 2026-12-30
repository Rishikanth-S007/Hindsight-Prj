// Shadow Architect - writing memories
//
// One validated path for a new memory, used by POST /api/memories and by approving a
// candidate. Writes go to Hindsight when it is connected, and always to data/memories.json
// (real memories only: the labelled sample set is never written to disk).

const { config } = require('./config');
const hindsightClient = require('./hindsightClient');
const { findSecret } = require('./secrets');
const { writeJsonAtomic } = require('./jsonFile');

const TYPES = ['incident', 'hotfix', 'arch_decision', 'wont_fix'];
const SEVERITIES = ['critical', 'warning', 'info'];
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

class MemoryError extends Error {
  constructor(status, message, errors = []) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const normTitle = (t) => oneLine(t).toLowerCase();

function stringList(value, { max, itemMax, label, pattern }, errors) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value)) {
    errors.push(`${label} must be a list.`);
    return [];
  }
  const out = [];
  for (const raw of value) {
    const v = oneLine(raw);
    if (!v) continue;
    if (v.length > itemMax || CONTROL.test(v) || (pattern && !pattern.test(v))) {
      errors.push(`${label}: "${v.slice(0, 40)}" is not a valid entry.`);
      continue;
    }
    out.push(v);
  }
  if (out.length > max) errors.push(`${label} can have at most ${max} entries.`);
  return [...new Set(out)].slice(0, max);
}

// Returns { memory } or throws MemoryError(422) listing every problem in plain words.
// The client can never set id, sample or source: those are ours.
function validateMemory(input, { now = new Date() } = {}) {
  const errors = [];
  const src = input && typeof input === 'object' ? input : {};

  const title = oneLine(src.title);
  if (title.length < 3 || title.length > 120) errors.push('title must be 3 to 120 characters.');

  const type = oneLine(src.type).toLowerCase();
  if (!TYPES.includes(type)) errors.push(`type must be one of: ${TYPES.join(', ')}.`);

  const severity = oneLine(src.severity).toLowerCase();
  if (!SEVERITIES.includes(severity)) errors.push(`severity must be one of: ${SEVERITIES.join(', ')}.`);

  // "../" would make a memory match paths outside the repository; "/" at the start never matches a repo path.
  const files = stringList(src.files, { max: 30, itemMax: 200, label: 'files', pattern: /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\s]+$/ }, errors).map((f) => f.replace(/^\.\//, ''));
  const functions = stringList(src.functions, { max: 20, itemMax: 80, label: 'functions', pattern: /^[A-Za-z_$][\w$.]*$/ }, errors);
  if (!files.length && !functions.length) errors.push('give at least one file (or directory ending in /) or function, otherwise this memory can never match anything.');

  const description = oneLine(src.description);
  if (description.length < 10 || description.length > 1000) errors.push('description must be 10 to 1000 characters.');
  const resolution = oneLine(src.resolution);
  if (resolution.length < 10 || resolution.length > 600) errors.push('resolution must be 10 to 600 characters: say what fixed it or what to do instead.');
  const saferPath = oneLine(src.saferPath);
  if (saferPath.length > 400) errors.push('saferPath must be at most 400 characters.');

  let date = oneLine(src.date) || now.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    errors.push('date must look like 2026-12-28.');
    date = now.toISOString().slice(0, 10);
  }

  for (const [name, value] of Object.entries({ title, description, resolution, saferPath, files: files.join('\n'), functions: functions.join('\n') })) {
    for (const line of String(value).split('\n')) {
      const kind = findSecret(line);
      if (kind) {
        errors.push(`${name} contains what looks like ${kind}. Remove it; the value is not shown here.`);
        break;
      }
    }
  }

  if (errors.length) throw new MemoryError(422, 'The memory is not valid.', [...new Set(errors)]);
  return { memory: { title, type, severity, files, functions, description, resolution, saferPath, date } };
}

let queue = Promise.resolve();

// Validates, rejects duplicates by title, stores in Hindsight (if connected) and on disk.
// Calls are serialised so two approvals cannot both pass the duplicate check.
// Returns { memory, stored: 'hindsight' | 'local' }.
function addMemory(input, { source = null, now = new Date() } = {}) {
  const run = queue.then(async () => {
    const { memory } = validateMemory(input, { now });
    const existing = await hindsightClient.getAllMemories();
    if (existing.some((m) => normTitle(m.title) === normTitle(memory.title))) {
      throw new MemoryError(409, 'A memory with this title already exists.');
    }
    const record = {
      id: `mem_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      ...memory,
      sample: false,
      ...(source ? { source } : {}),
    };
    const stored = await hindsightClient.storeMemory(record);
    const all = await hindsightClient.getAllMemories();
    // The labelled sample set is never written to disk as if it were real.
    writeJsonAtomic(config.paths.memoriesFile, all.filter((m) => !m.sample));
    const { stored: where, ...saved } = stored;
    return { memory: saved, stored: where };
  });
  queue = run.catch(() => {});
  return run;
}

module.exports = { validateMemory, addMemory, MemoryError, TYPES, SEVERITIES };
