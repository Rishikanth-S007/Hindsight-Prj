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

function buildConfig(env = process.env, { envFileFound = true } = {}) {
  const warnings = [];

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
    envFileFound,
    webhook: { concurrency: parseConcurrency(env.WEBHOOK_CONCURRENCY) },
    groq: {
      apiKey: clean(env.GROQ_API_KEY),
      model: clean(env.GROQ_MODEL) || 'openai/gpt-oss-120b',
      configured: Boolean(clean(env.GROQ_API_KEY)),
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
      baseUrl: clean(env.HINDSIGHT_BASE_URL) || 'https://api.hindsight.vectorize.io',
      configured: Boolean(hindsightKey && bankId),
    },
    paths: {
      root: ROOT,
      dataDir,
      memoriesFile: path.join(dataDir, 'memories.json'),
      reviewsFile: path.join(dataDir, 'reviews.json'),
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
    groq: { configured: cfg.groq.configured, model: cfg.groq.model },
    github: {
      tokenConfigured: cfg.github.tokenConfigured,
      webhookConfigured: cfg.github.webhookConfigured,
      repo: cfg.github.owner && cfg.github.repo ? `${cfg.github.owner}/${cfg.github.repo}` : null,
    },
    hindsight: { configured: cfg.hindsight.configured, bankIdSource: cfg.hindsight.bankIdSource },
    adminTokenConfigured: Boolean(cfg.adminToken),
    warnings: cfg.warnings,
  };
}

const envFileFound = loadEnvFile();
const config = buildConfig(process.env, { envFileFound });

module.exports = { config, buildConfig, publicSummary, loadEnvFile, ENV_FILE };
