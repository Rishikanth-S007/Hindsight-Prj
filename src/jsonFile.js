// Shadow Architect - small JSON file helpers
// Atomic writes (temp file + rename) so a crash mid-write can never leave a
// half-written file, and a quarantine step so a corrupt file is kept, not lost.

const fs = require('fs');
const path = require('path');

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* nothing to clean */ }
    throw err;
  }
}

// Returns { status: 'missing' } | { status: 'ok', data } | { status: 'corrupt', error }.
function readJson(file) {
  if (!fs.existsSync(file)) return { status: 'missing' };
  try {
    return { status: 'ok', data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { status: 'corrupt', error: err.message };
  }
}

// Moves an unreadable file aside (never deletes it). Returns the new path.
function quarantine(file) {
  const dest = `${file}.corrupt-${Date.now()}`;
  fs.renameSync(file, dest);
  return dest;
}

module.exports = { writeJsonAtomic, readJson, quarantine };
