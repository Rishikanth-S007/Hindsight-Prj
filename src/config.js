// Shadow Architect - central configuration
//
// The single place that reads process.env. Everything else imports `config`.
// - Loads <project>/.env by absolute path, so it works from any working dir.
// - Placeholder values copied from .env.example count as "not set".
// - Never exposes secret values: use publicSummary() for anything that is logged
//   or returned over HTTP.

const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT, '.env');

function loadEnvFile(file = ENV_FILE) {
  const found = fs.existsSync(file);
  if (found) dotenv.config({ path: file });
  return found;
}

const PLACEHOLDER = /^(your_|<|changeme|replace_me|xxx)/i;

function clean(value) {
  if (value === undefined || value === null) return '';
  const v = String(value).trim();
  if (!v || PLACEHOLDER.test(v)) return '';
  return v;
}

function bool(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

function parsePort(value) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 3000;
}

function parseConcurrency(value) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 2;
}

function intIn(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function buildConfig(env = process.env, { envFileFound = true } = {}) {
  const warnings = [];
  if (clean(env.ADMIN_TOKEN) && clean(env.ADMIN_TOKEN).length < 16) {
    warnings.push('ADMIN_TOKEN is shorter than 16 characters. Use a long random value (for example: openssl rand -hex 24).');
  }

  const bankFromNew = clean(env.HINDSIGHT_BANK_ID);
  const bankFromLegacy = clean(env.HINDSIGHT_PIPELINE_ID);
  const bankId = bankFromNew || bankFromLegacy;
  const bankIdSource = bankFromNew ? 'HINDSIGHT_BANK_ID' : bankFromLegacy ? 'HINDSIGHT_PIPELINE_ID' : null;
  const hindsightKey = clean(env.HINDSIGHT_API_KEY);

  if (!envFileFound) {
    warnings.push('No .env file found. Copy .env.example to .env and fill in the values you need.');
  }
  if (bankIdSource === 'HINDSIGHT_PIPELINE_ID') {
    warnings.push('HINDSIGHT_PIPELINE_ID is a legacy name. Rename it to HINDSIGHT_BANK_ID.');
  }
  if (Boolean(clean(env.GITHUB_OWNER)) !== Boolean(clean(env.GITHUB_REPO))) {
    warnings.push('Set both GITHUB_OWNER and GITHUB_REPO to restrict reviews to one repository; with only one set, no restriction applies.');
  }
  if (hindsightKey && !bankId) {
    warnings.push('HINDSIGHT_API_KEY is set but HINDSIGHT_BANK_ID is missing. Hindsight stays disabled.');
  }
  if (!hindsightKey && bankId) {
    warnings.push('HINDSIGHT_BANK_ID is set but HINDSIGHT_API_KEY is missing. Hindsight stays disabled.');
  }

  const dataDir = clean(env.DATA_DIR) ? path.resolve(clean(env.DATA_DIR)) : path.join(ROOT, 'data');

  return {
    port: parsePort(env.PORT),
    demoMode: bool(env.DEMO_MODE),
    adminToken: clean(env.ADMIN_TOKEN),
    // Number of reverse proxies in front of the server (Render: 1). Needed so the admin login
    // limiter sees real client addresses instead of the proxy's.
    trustProxy: intIn(env.TRUST_PROXY, 0, 5, 0),
    envFileFound,
    webhook: { concurrency: parseConcurrency(env.WEBHOOK_CONCURRENCY) },
    groq: {
      apiKey: clean(env.GROQ_API_KEY),
      model: clean(env.GROQ_MODEL) || 'openai/gpt-oss-120b',
      configured: Boolean(clean(env.GROQ_API_KEY)),
      baseUrl: clean(env.GROQ_BASE_URL) || null, // SDK default is https://api.groq.com
      timeoutMs: intIn(env.GROQ_TIMEOUT_MS, 1000, 60000, 20000),
      retries: 2,
      retryBaseMs: intIn(env.GROQ_RETRY_BASE_MS, 1, 10000, 1000),
      maxWaitMs: intIn(env.GROQ_MAX_WAIT_MS, 0, 60000, 15000), // longest Retry-After we will sit through
      // Free-tier limits are small (8K tokens/minute at last check), so the prompt is budgeted.
      maxInputTokens: intIn(env.GROQ_MAX_INPUT_TOKENS, 500, 20000, 3000),
      maxOutputTokens: intIn(env.GROQ_MAX_OUTPUT_TOKENS, 100, 4000, 800),
      dailyCap: intIn(env.GROQ_DAILY_CAP, 0, 10000, 50), // HTTP requests per UTC day; 0 turns Groq off
      reasoningEffort: ['low', 'medium', 'high'].includes(clean(env.GROQ_REASONING_EFFORT)) ? clean(env.GROQ_REASONING_EFFORT) : 'low',
    },
    github: {
      token: clean(env.GITHUB_TOKEN),
      webhookSecret: clean(env.GITHUB_WEBHOOK_SECRET),
      owner: clean(env.GITHUB_OWNER),
      repo: clean(env.GITHUB_REPO),
      apiUrl: clean(env.GITHUB_API_URL) || 'https://api.github.com',
      tokenConfigured: Boolean(clean(env.GITHUB_TOKEN)),
      webhookConfigured: Boolean(clean(env.GITHUB_WEBHOOK_SECRET)),
    },
    hindsight: {
      apiKey: hindsightKey,
      bankId,
      bankIdSource,
      // Hindsight's current docs use https://api.hindsight.ai. Override with HINDSIGHT_BASE_URL
      // for a self-hosted server or the older api.hindsight.vectorize.io host.
      baseUrl: (clean(env.HINDSIGHT_BASE_URL) || 'https://api.hindsight.ai').replace(/\/+$/, ''),
      configured: Boolean(hindsightKey && bankId),
      timeoutMs: intIn(env.HINDSIGHT_TIMEOUT_MS, 1000, 60000, 15000),
      retries: 2,
      retryBaseMs: intIn(env.HINDSIGHT_RETRY_BASE_MS, 1, 10000, 500),
      reflect: {
        // reflect is billed per call, so it is capped and only runs on a strong local match.
        enabled: env.HINDSIGHT_REFLECT === undefined || env.HINDSIGHT_REFLECT === '' ? true : bool(env.HINDSIGHT_REFLECT),
        dailyCap: intIn(env.HINDSIGHT_REFLECT_DAILY_CAP, 0, 1000, 10),
        budget: ['low', 'mid', 'high'].includes(clean(env.HINDSIGHT_REFLECT_BUDGET)) ? clean(env.HINDSIGHT_REFLECT_BUDGET) : 'low',
      },
    },
    paths: {
      root: ROOT,
      dataDir,
      memoriesFile: path.join(dataDir, 'memories.json'),
      reviewsFile: path.join(dataDir, 'reviews.json'),
      candidatesFile: path.join(dataDir, 'candidates.json'),
      publicDir: path.join(ROOT, 'public'),
    },
    warnings,
  };
}

// Booleans and non-secret values only. Safe to log and to return from /api/status.
function publicSummary(cfg) {
  return {
    demoMode: cfg.demoMode,
    envFileFound: cfg.envFileFound,
    groq: { configured: cfg.groq.configured, model: cfg.groq.model, dailyCap: cfg.groq.dailyCap },
    github: {
      tokenConfigured: cfg.github.tokenConfigured,
      webhookConfigured: cfg.github.webhookConfigured,
      repo: cfg.github.owner && cfg.github.repo ? `${cfg.github.owner}/${cfg.github.repo}` : null,
    },
    hindsight: {
      configured: cfg.hindsight.configured,
      bankIdSource: cfg.hindsight.bankIdSource,
      reflect: { enabled: cfg.hindsight.reflect.enabled && cfg.hindsight.reflect.dailyCap > 0, dailyCap: cfg.hindsight.reflect.dailyCap, budget: cfg.hindsight.reflect.budget },
    },
    adminTokenConfigured: Boolean(cfg.adminToken),
    warnings: cfg.warnings,
  };
}

const envFileFound = loadEnvFile();
const config = buildConfig(process.env, { envFileFound });

module.exports = { config, buildConfig, publicSummary, loadEnvFile, ENV_FILE };
