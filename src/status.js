// Shadow Architect - status report
// Pure functions: turn config + live state into (a) the /api/status payload and
// (b) the startup log lines. No secrets ever pass through here.

const { publicSummary } = require('./config');

function hindsightMode(cfg, st) {
  if (!cfg.hindsight.configured) return 'local-only';
  return st.hindsight.state === 'connected' ? 'connected' : st.hindsight.state; // configured | error
}

function buildStatus(cfg, st, now = new Date(), reflect = null, groq = null, candidates = null) {
  const pub = publicSummary(cfg);
  return {
    app: 'shadow-architect',
    time: now.toISOString(),
    demoMode: pub.demoMode,
    hindsight: {
      configured: cfg.hindsight.configured,
      state: st.hindsight.state, // disabled | configured | connected | error
      mode: hindsightMode(cfg, st),
      lastError: st.hindsight.lastError,
      lastOkAt: st.hindsight.lastOkAt,
      reflect: reflect || { enabled: false, budget: cfg.hindsight.reflect.budget, usedToday: 0, dailyCap: cfg.hindsight.reflect.dailyCap },
    },
    memories: {
      source: st.memories.source, // none | file | hindsight | sample
      count: st.memories.count,
      sampleData: st.memories.sample,
      skipped: st.memories.skipped || 0,
    },
    admin: { tokenConfigured: Boolean(cfg.adminToken) },
    candidates: candidates || { pending: 0, approved: 0, rejected: 0 },
    groq: {
      ...pub.groq,
      ...(groq
        ? { state: groq.state, lastError: groq.lastError, cooldownSeconds: groq.cooldownSeconds, callsToday: groq.callsToday }
        : { state: cfg.groq.configured ? 'ready' : 'disabled', lastError: null, cooldownSeconds: 0, callsToday: 0 }),
    },
    github: pub.github,
    warnings: pub.warnings,
  };
}

function describeStartup(cfg, st, reflect = null, groq = null) {
  const lines = [];
  const warn = (t) => lines.push(`[STARTUP] ! ${t}`);
  const info = (t) => lines.push(`[STARTUP] ${t}`);

  cfg.warnings.forEach(warn);

  if (!cfg.hindsight.configured) {
    info('Hindsight: not connected (local-only mode, no network calls)');
  } else if (st.hindsight.state === 'connected') {
    info('Hindsight: connected');
  } else if (st.hindsight.state === 'error') {
    warn(`Hindsight: configured but the last call failed (${st.hindsight.lastError})`);
  } else {
    info('Hindsight: configured (no call made yet)');
  }
  info(
    cfg.adminToken
      ? 'Admin token: set (approving candidates and POST /api/memories are enabled)'
      : 'Admin token: not set (approving candidates and POST /api/memories are disabled)'
  );
  if (cfg.hindsight.configured) {
    const r = cfg.hindsight.reflect;
    info(
      r.enabled && r.dailyCap > 0
        ? `Hindsight reflect: on (only for strong local matches, max ${r.dailyCap}/day, budget ${r.budget}${reflect ? `, ${reflect.usedToday} used today` : ''})`
        : 'Hindsight reflect: off'
    );
  }

  const { source, count, sample } = st.memories;
  if (count === 0) {
    warn('Memories: 0 loaded. Run `npm run seed` for the sample set, or set DEMO_MODE=1.');
  } else if (source === 'file') {
    info(`Memories: ${count} loaded from data/memories.json${sample ? ' (sample data)' : ''}`);
  } else if (source === 'hindsight') {
    info(`Memories: ${count} loaded from Hindsight`);
  } else if (source === 'sample') {
    info(`Memories: ${count} sample memories in memory (DEMO_MODE, nothing written to disk)`);
  }

  info(
    cfg.groq.configured
      ? `Groq: configured (model ${cfg.groq.model}, max ${cfg.groq.dailyCap} requests/day, prompt budget ${cfg.groq.maxInputTokens} tokens${groq && groq.state === 'cooling_down' ? `, cooling down ${groq.cooldownSeconds}s after ${groq.lastError}` : ''})`
      : 'Groq: GROQ_API_KEY not set. PR comments will list matches without an LLM summary.'
  );
  info(
    cfg.github.webhookConfigured
      ? 'Webhook: secret configured'
      : 'Webhook: GITHUB_WEBHOOK_SECRET not set. POST /webhook will reject every request.'
  );
  if (!cfg.github.tokenConfigured) warn('GitHub: GITHUB_TOKEN not set. Posting PR comments will fail.');
  if (cfg.github.owner && cfg.github.repo) {
    info(`GitHub: reviewing ${cfg.github.owner}/${cfg.github.repo} only`);
  } else {
    info('GitHub: GITHUB_OWNER / GITHUB_REPO not set, so any repository that signs with the webhook secret is reviewed.');
  }

  return lines;
}

module.exports = { buildStatus, describeStartup };
