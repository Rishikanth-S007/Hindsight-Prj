// Shadow Architect - Hindsight client
//
// Local-only by default. Hindsight is used only when BOTH HINDSIGHT_API_KEY and
// HINDSIGHT_BANK_ID (or the legacy HINDSIGHT_PIPELINE_ID) are set. When it is not
// configured this module makes no network calls and says so through getStatus().

const axios = require('axios');
const fs = require('fs');
const { config } = require('./config');
const { sampleMemories } = require('./sampleMemories');

const HINDSIGHT_ENABLED = config.hindsight.configured;
const BANK_ID = config.hindsight.bankId;

// Created only when configured, so a missing key can never produce "Bearer undefined".
const hindsightAPI = HINDSIGHT_ENABLED
  ? axios.create({
      baseURL: config.hindsight.baseUrl,
      timeout: 15000,
      headers: {
        Authorization: `Bearer ${config.hindsight.apiKey}`,
        'Content-Type': 'application/json',
      },
    })
  : null;

let memoryCache = [];

// Honest state, surfaced by /api/status and the startup log.
//   hindsight.state: disabled | configured | connected | error
//   memories.source: none | file | hindsight | sample
const status = {
  hindsight: {
    state: HINDSIGHT_ENABLED ? 'configured' : 'disabled',
    lastError: null,
    lastOkAt: null,
  },
  memories: { source: 'none', count: 0, sample: false },
};

function setMemories(list, source) {
  memoryCache = list;
  status.memories = { source, count: list.length, sample: list.length > 0 && list.every((m) => m.sample) };
}

function noteHindsightOk() {
  status.hindsight.state = 'connected';
  status.hindsight.lastError = null;
  status.hindsight.lastOkAt = new Date().toISOString();
}

function noteHindsightError(err) {
  status.hindsight.state = 'error';
  status.hindsight.lastError = err.response?.status
    ? `HTTP ${err.response.status}`
    : err.code || err.message;
}

function getStatus() {
  return {
    hindsight: { ...status.hindsight },
    memories: { ...status.memories },
  };
}

// ── Load Memories from File ──────────────────────────────────────────────────
function loadMemoriesFromFile() {
  const file = config.paths.memoriesFile;
  if (!fs.existsSync(file)) return false;
  try {
    const memories = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!Array.isArray(memories)) throw new Error('memories.json is not an array');
    setMemories(memories, 'file');
    console.log(`[HINDSIGHT] Loaded ${memories.length} memories from file`);
    return true;
  } catch (err) {
    console.warn('[HINDSIGHT] Failed to load memories from file:', err.message);
    return false;
  }
}

// ── Store Memory ──────────────────────────────────────────────────────────────
// Returns the stored record with `stored: 'hindsight' | 'local'` so callers can
// tell whether Hindsight really accepted it.
async function storeMemory(memoryObject) {
  const record = { id: memoryObject.id || `local_${Date.now()}`, ...memoryObject };

  if (!HINDSIGHT_ENABLED) {
    memoryCache.push(record);
    status.memories = { ...status.memories, count: memoryCache.length };
    return { ...record, stored: 'local' };
  }

  try {
    console.log(`[HINDSIGHT] Storing memory: "${memoryObject.title}"`);
    const content = `
TITLE: ${memoryObject.title}
TYPE: ${memoryObject.type}
SEVERITY: ${memoryObject.severity}
FILES: ${(memoryObject.files || []).join(', ')}
FUNCTIONS: ${(memoryObject.functions || []).join(', ')}
DESCRIPTION: ${memoryObject.description}
RESOLUTION: ${memoryObject.resolution || ''}
SAFER PATH: ${memoryObject.saferPath || ''}
DATE: ${memoryObject.date || ''}
    `.trim();

    await hindsightAPI.post(`/v1/default/banks/${BANK_ID}/memories`, {
      items: [{ content }],
      async: false,
    });
    noteHindsightOk();
    memoryCache.push(record);
    status.memories = { ...status.memories, count: memoryCache.length };
    return { ...record, stored: 'hindsight' };
  } catch (err) {
    noteHindsightError(err);
    console.warn(`[HINDSIGHT] Store failed (${status.hindsight.lastError}); kept locally only`);
    memoryCache.push(record);
    status.memories = { ...status.memories, count: memoryCache.length };
    return { ...record, stored: 'local' };
  }
}

// ── Get All Memories (dashboard) ──────────────────────────────────────────────
// Order: local file, then Hindsight (only when configured), then the labelled
// sample set (only in DEMO_MODE). Never reports success after a failure: the
// outcome is recorded in status.memories / status.hindsight.
async function getAllMemories() {
  if (memoryCache.length > 0) return memoryCache;

  if (loadMemoriesFromFile()) return memoryCache;

  if (HINDSIGHT_ENABLED) {
    try {
      const response = await hindsightAPI.get(`/v1/default/banks/${BANK_ID}/memories/list`);
      const items = Array.isArray(response.data?.items) ? response.data.items : [];
      noteHindsightOk();
      setMemories(
        items.map((item) => ({ id: item.id, ...parseMemoryContent(item.content || item.text || '') })),
        'hindsight'
      );
      console.log(`[HINDSIGHT] Fetched ${items.length} memories from Hindsight`);
      if (memoryCache.length > 0) return memoryCache;
    } catch (err) {
      noteHindsightError(err);
      console.warn(`[HINDSIGHT] Could not list memories (${status.hindsight.lastError})`);
    }
  }

  if (config.demoMode) {
    setMemories(sampleMemories.map((m) => ({ ...m })), 'sample');
    console.log(`[HINDSIGHT] DEMO_MODE: using ${sampleMemories.length} sample memories (not written to disk)`);
  }

  return memoryCache;
}

// ── Helper: Parse memory content from text format ─────────────────────────────
function parseMemoryContent(content) {
  const lines = content.split('\n');
  const memory = {};
  
  lines.forEach(line => {
    if (line.includes('TITLE:')) memory.title = line.replace('TITLE:', '').trim();
    if (line.includes('TYPE:')) memory.type = line.replace('TYPE:', '').trim();
    if (line.includes('SEVERITY:')) memory.severity = line.replace('SEVERITY:', '').trim();
    if (line.includes('FILES:')) memory.files = line.replace('FILES:', '').trim().split(',').map(f => f.trim()).filter(Boolean);
    if (line.includes('FUNCTIONS:')) memory.functions = line.replace('FUNCTIONS:', '').trim().split(',').map(f => f.trim()).filter(Boolean);
    if (line.includes('DESCRIPTION:')) memory.description = line.replace('DESCRIPTION:', '').trim();
    if (line.includes('RESOLUTION:')) memory.resolution = line.replace('RESOLUTION:', '').trim();
    if (line.includes('DATE:')) memory.date = line.replace('DATE:', '').trim();
  });
  
  return memory;
}

module.exports = {
  storeMemory,
  getAllMemories,
  loadMemoriesFromFile,
  getStatus,
};

// `node src/hindsightClient.js` prints the connection status.
if (require.main === module) {
  (async () => {
    if (!HINDSIGHT_ENABLED) {
      console.log('[TEST] Hindsight is not configured (local-only mode). Nothing to connect to.');
      config.warnings.forEach((w) => console.log(`[TEST] ${w}`));
      return;
    }
    try {
      const res = await hindsightAPI.get(`/v1/default/banks/${BANK_ID}/memories/list`);
      console.log('[TEST] Connected. Items:', res.data?.items?.length ?? 0);
    } catch (err) {
      console.error('[TEST] Failed:', err.response?.status || err.code || err.message);
      process.exitCode = 1;
    }
  })();
}
