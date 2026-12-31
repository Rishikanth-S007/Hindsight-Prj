// Shadow Architect - Hindsight client
//
// Local-only by default. Hindsight is used only when BOTH HINDSIGHT_API_KEY and
// HINDSIGHT_BANK_ID (or the legacy HINDSIGHT_PIPELINE_ID) are set. When it is not
// configured this module makes no network calls and says so through getStatus().
//
// API contract used (Hindsight docs, docs.hindsight.ai; Bearer auth, bank in the path):
//   GET  /v1/default/banks                           bank exists? ?limit&offset -> { banks: [{ bank_id }], total }
//                                                    (GET on a single bank answers 405 on Hindsight Cloud, so it is never used)
//   PUT  /v1/default/banks/{bank}                    create or update (name, background, disposition)
//   POST /v1/default/banks/{bank}/memories           retain   { items: [{ content }], async }
//   GET  /v1/default/banks/{bank}/memories/list      list     ?limit&offset -> { items, total }
//   POST /v1/default/banks/{bank}/reflect            reflect  { query, context, budget, max_tokens }
//                                                    -> { text, based_on, usage }
// Not confirmed against a live key from the build environment: see APPLY.md.

const axios = require('axios');
const fs = require('fs');
const crypto = require('crypto');
const { config } = require('./config');
const { sampleMemories } = require('./sampleMemories');

const cfg = config.hindsight;
const HINDSIGHT_ENABLED = cfg.configured;
const BANK_PATH = HINDSIGHT_ENABLED ? `/v1/default/banks/${encodeURIComponent(cfg.bankId)}` : null;

// Created only when configured, so a missing key can never produce "Bearer undefined".
const http = HINDSIGHT_ENABLED
  ? axios.create({
      baseURL: cfg.baseUrl,
      timeout: cfg.timeoutMs,
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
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

function bumpCount() {
  status.memories = { ...status.memories, count: memoryCache.length };
}

function noteOk() {
  status.hindsight.state = 'connected';
  status.hindsight.lastError = null;
  status.hindsight.lastOkAt = new Date().toISOString();
}

// Short, non-secret reason for logs, /api/status and review records.
function reasonFor(err) {
  const code = err.response?.status;
  if (code) return `HTTP ${code}`;
  if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') return 'timeout';
  return err.code || 'network error';
}

function noteError(err) {
  status.hindsight.state = 'error';
  status.hindsight.lastError = reasonFor(err);
}

function getStatus() {
  return {
    hindsight: { ...status.hindsight },
    memories: { ...status.memories },
  };
}

// ── HTTP with timeouts and bounded retries ───────────────────────────────────
// Retries 429/5xx and (for idempotent calls only) network errors and timeouts.
// retain and reflect are not idempotent (a timed-out retain may have been stored,
// a timed-out reflect may have been billed), so they retry only when the server
// answered 429 or 503, meaning the request was refused, not processed.

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const REFUSED_STATUS = new Set([429, 503]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function retryDelay(err, attempt) {
  const header = Number.parseFloat(err.response?.headers?.['retry-after']);
  if (Number.isFinite(header) && header >= 0) return Math.min(header * 1000, 10000);
  return Math.min(cfg.retryBaseMs * 2 ** (attempt - 1), 10000);
}

async function call(method, url, { data, params, timeout, idempotent = true } = {}) {
  if (!HINDSIGHT_ENABLED) throw new Error('Hindsight is not configured');
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await http.request({ method, url, data, params, timeout });
      noteOk();
      return res.data;
    } catch (err) {
      const code = err.response?.status;
      const retryable = code ? (idempotent ? RETRY_STATUS.has(code) : REFUSED_STATUS.has(code)) : idempotent;
      if (!retryable || attempt >= cfg.retries) {
        noteError(err);
        throw err;
      }
      await sleep(retryDelay(err, attempt + 1));
    }
  }
}

// ── Memory text format (what we retain) ──────────────────────────────────────
// Hindsight does not keep this text: its retain call has a model extract facts from it, and the
// memories list returns those facts, not our lines. So it cannot be read back and parsed. Our own
// memories live in data/memories.json; the text below is only what the reflection is built from.
const oneLine = (v) => String(v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();

function formatMemoryContent(m) {
  return [
    `TITLE: ${oneLine(m.title)}`,
    `TYPE: ${oneLine(m.type)}`,
    `SEVERITY: ${oneLine(m.severity)}`,
    `FILES: ${(m.files || []).map(oneLine).join(', ')}`,
    `FUNCTIONS: ${(m.functions || []).map(oneLine).join(', ')}`,
    `DESCRIPTION: ${oneLine(m.description)}`,
    `RESOLUTION: ${oneLine(m.resolution)}`,
    `SAFER PATH: ${oneLine(m.saferPath)}`,
    `DATE: ${oneLine(m.date)}`,
    ...(m.sample ? ['SAMPLE: yes'] : []),
  ].join('\n');
}

// A stable document id per memory: retaining the same memory again replaces its facts instead of
// adding a second copy of them.
function documentIdFor(m) {
  if (m.id) return String(m.id).slice(0, 120);
  return `mem_${crypto.createHash('sha1').update(oneLine(m.title)).digest('hex').slice(0, 16)}`;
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

// ── Store Memory ─────────────────────────────────────────────────────────────
// Sends one memory to Hindsight for reflection. Returns true when Hindsight accepted it.
async function retainMemory(m) {
  if (!HINDSIGHT_ENABLED) return false;
  try {
    await call('post', `${BANK_PATH}/memories`, {
      data: {
        items: [{
          content: formatMemoryContent(m),
          document_id: documentIdFor(m),
          update_mode: 'replace',
          metadata: { source: 'shadow-architect', type: String(m.type || ''), severity: String(m.severity || '') },
        }],
        async: false,
      },
      idempotent: false,
    });
    return true;
  } catch (err) {
    return false;
  }
}

// Returns the stored record with `stored: 'hindsight' | 'local'` so callers can
// tell whether Hindsight really accepted it. The memory is always kept locally.
async function storeMemory(memoryObject) {
  const record = { id: memoryObject.id || `local_${Date.now()}`, ...memoryObject };
  let stored = 'local';
  if (HINDSIGHT_ENABLED) {
    console.log(`[HINDSIGHT] Storing memory: "${memoryObject.title}"`);
    if (await retainMemory(record)) stored = 'hindsight';
    else console.warn(`[HINDSIGHT] Store failed (${status.hindsight.lastError}); kept locally only`);
  }
  memoryCache.push(record);
  bumpCount();
  return { ...record, stored };
}

// ── List every memory in the bank (paginated) ────────────────────────────────
async function listAllMemories({ pageSize = 100, max = 2000 } = {}) {
  const items = [];
  let offset = 0;
  let total = null;
  for (;;) {
    const data = await call('get', `${BANK_PATH}/memories/list`, { params: { limit: pageSize, offset } });
    const page = Array.isArray(data?.items) ? data.items : [];
    items.push(...page);
    if (Number.isFinite(data?.total)) total = data.total;
    offset += page.length;
    if (page.length === 0 || items.length >= max) break;
    if (total !== null ? offset >= total : page.length < pageSize) break;
  }
  return { items: items.slice(0, max), total, truncated: items.length >= max && (total === null || total > max) };
}

// How much the bank holds. These are facts Hindsight extracted, not our memories, so this is a
// connection check only. Returns { ok, facts, truncated } and never throws.
async function bankStats() {
  if (!HINDSIGHT_ENABLED) return { ok: false, reason: 'not-configured', facts: 0 };
  try {
    const { items, total, truncated } = await listAllMemories();
    return { ok: true, facts: Number.isFinite(total) ? total : items.length, truncated };
  } catch (err) {
    console.warn(`[HINDSIGHT] Could not list the bank (${status.hindsight.lastError})`);
    return { ok: false, reason: status.hindsight.lastError, facts: 0 };
  }
}

// ── Get All Memories (dashboard and matcher) ─────────────────────────────────
// Order: cache, local file, then the labelled sample set (only in DEMO_MODE). Hindsight is never a
// source: it keeps extracted facts, not our memories. The outcome is recorded in status.memories.
async function getAllMemories() {
  if (memoryCache.length > 0) return memoryCache;
  if (loadMemoriesFromFile()) return memoryCache;

  if (config.demoMode) {
    setMemories(sampleMemories.map((m) => ({ ...m })), 'sample');
    console.log(`[HINDSIGHT] DEMO_MODE: using ${sampleMemories.length} sample memories (not written to disk)`);
  }
  return memoryCache;
}

// ── Bank bootstrap ───────────────────────────────────────────────────────────
// Makes sure the bank exists. Safe to run repeatedly: an existing bank is left alone.
const BANK_PROFILE = {
  name: 'Shadow Architect',
  background:
    "A team's engineering history: production incidents, hotfixes, architecture decisions and things deliberately not fixed, each tied to files and functions. Used to warn reviewers when a pull request touches code with a painful past.",
  disposition: { skepticism: 4, literalism: 4, empathy: 2 },
};

// Looks for the bank id in the full, paginated bank list. Resolves true or false only when the
// whole list was read; anything it cannot read or understand throws, so a bank is never created
// (and an existing one never overwritten) on a guess.
async function bankExists({ pageSize = 100, maxPages = 50 } = {}) {
  let offset = 0;
  for (let page = 0; page < maxPages; page++) {
    const data = await call('get', '/v1/default/banks', { params: { limit: pageSize, offset } });
    if (!data || !Array.isArray(data.banks)) throw bankListError('the bank list came back in an unexpected shape');
    if (data.banks.some((b) => b && b.bank_id === cfg.bankId)) return true;
    offset += data.banks.length;
    const total = Number.isFinite(data.total) ? data.total : null;
    if (data.banks.length === 0 || (total !== null ? offset >= total : data.banks.length < pageSize)) return false;
  }
  throw bankListError('the bank list is too long to search');
}

function bankListError(message) {
  const err = new Error(message);
  err.bankList = true;
  return err;
}

async function ensureBank({ create = true } = {}) {
  if (!HINDSIGHT_ENABLED) return { ok: false, reason: 'not-configured' };
  try {
    if (await bankExists()) return { ok: true, created: false };
  } catch (err) {
    return { ok: false, reason: err.bankList ? err.message : status.hindsight.lastError };
  }
  if (!create) return { ok: false, reason: 'bank-missing' };
  try {
    await call('put', BANK_PATH, { data: BANK_PROFILE, idempotent: false });
    return { ok: true, created: true };
  } catch (err) {
    return { ok: false, reason: status.hindsight.lastError };
  }
}

// ── Reflect ──────────────────────────────────────────────────────────────────
// `based_on` is not documented beyond "memories used to form the answer", so each
// entry may be a string or an object. Reduce to short, deduplicated strings.
function normalizeBasedOn(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw).flat() : [];
  const out = [];
  for (const entry of list) {
    const text =
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object'
          ? entry.text ?? entry.content ?? entry.summary ?? entry.fact ?? entry.id
          : null;
    const clean = oneLine(text).slice(0, 200);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

function pickUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const n = (v) => (Number.isFinite(v) ? v : null);
  return { inputTokens: n(u.input_tokens), outputTokens: n(u.output_tokens), totalTokens: n(u.total_tokens) };
}

// One billed call. Returns { ok:true, text, basedOn, usage } or { ok:false, reason }.
async function reflect({ query, context, budget } = {}) {
  if (!HINDSIGHT_ENABLED) return { ok: false, reason: 'not-configured' };
  try {
    const data = await call('post', `${BANK_PATH}/reflect`, {
      data: { query, context, budget: budget || cfg.reflect.budget, max_tokens: 600 },
      timeout: cfg.timeoutMs * 2,
      idempotent: false,
    });
    const text = String(data?.text ?? '').trim();
    if (!text) return { ok: false, reason: 'empty response' };
    return { ok: true, text, basedOn: normalizeBasedOn(data.based_on), usage: pickUsage(data.usage) };
  } catch (err) {
    return { ok: false, reason: reasonFor(err) };
  }
}

module.exports = {
  storeMemory,
  getAllMemories,
  loadMemoriesFromFile,
  bankStats,
  retainMemory,
  documentIdFor,
  listAllMemories,
  ensureBank,
  reflect,
  getStatus,
  formatMemoryContent,
  normalizeBasedOn,
};

// `node src/hindsightClient.js` prints the connection status.
if (require.main === module) {
  (async () => {
    if (!HINDSIGHT_ENABLED) {
      console.log('[TEST] Hindsight is not configured (local-only mode). Nothing to connect to.');
      config.warnings.forEach((w) => console.log(`[TEST] ${w}`));
      return;
    }
    const r = await bankStats();
    if (r.ok) console.log(`[TEST] Connected. The bank holds ${r.facts} extracted facts.`);
    else {
      console.error('[TEST] Failed:', r.reason);
      process.exitCode = 1;
    }
  })();
}
