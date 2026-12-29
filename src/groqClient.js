// Shadow Architect - Groq transport
//
// One place that talks to Groq: bounded retries with backoff, a cool-down after
// a failure so a rate-limited or broken service is not hammered, a daily request
// cap, and one request at a time (the free tier allows only a few thousand tokens
// a minute). It never throws: callers get { ok, text } or { ok:false, reason } and
// fall back to the deterministic comment.
//
// Parameters follow Groq's docs: max_completion_tokens; for gpt-oss models
// reasoning_effort (low | medium | high) and include_reasoning:false so reasoning
// tokens do not fill the answer. 429 answers carry a Retry-After in seconds.

const Groq = require('groq-sdk');
const { config } = require('./config');

const REASONING_MODEL = /gpt-oss/i;
const MIN_COOLDOWN_S = 1;
const MAX_COOLDOWN_S = 300;

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

function parseRetryAfter(headers) {
  const n = Number.parseFloat(readHeader(headers, 'retry-after'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function isTimeout(err) {
  return /timeout/i.test(err?.name || '') || /timed? ?out/i.test(err?.message || '');
}

function reasonFor(err) {
  if (err?.status) return `HTTP ${err.status}`;
  return isTimeout(err) ? 'timeout' : 'network error';
}

function createGroqClient({ cfg = config.groq, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), makeSdk } = {}) {
  let sdk = null;
  let cooldownUntil = 0;
  let cooldownReason = null;
  let lastError = null;
  let lastOkAt = null;
  let day = null;
  let callsToday = 0;
  let chain = Promise.resolve();

  const getSdk = () => {
    if (!sdk) {
      const opts = { apiKey: cfg.apiKey, maxRetries: 0, timeout: cfg.timeoutMs };
      if (cfg.baseUrl) opts.baseURL = cfg.baseUrl;
      sdk = makeSdk ? makeSdk(opts) : new Groq(opts);
    }
    return sdk;
  };

  const rollDay = () => {
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      callsToday = 0;
    }
  };

  const fail = (reason) => ({ ok: false, reason });

  function startCooldown(status, retryAfter, reason) {
    let seconds;
    if (status === 429) seconds = retryAfter ?? 60;
    else if (status === 401 || status === 403) seconds = 600;
    else if (status && status < 500 && status !== 408) seconds = 300; // bad request or model name: a retry will not help
    else seconds = 30;
    seconds = Math.min(Math.max(seconds, MIN_COOLDOWN_S), MAX_COOLDOWN_S);
    cooldownUntil = now() + seconds * 1000;
    cooldownReason = reason;
  }

  const body = ({ system, user }) => ({
    model: cfg.model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.2,
    max_completion_tokens: cfg.maxOutputTokens,
    ...(REASONING_MODEL.test(cfg.model) ? { reasoning_effort: cfg.reasoningEffort, include_reasoning: false } : {}),
  });

  async function attemptLoop(req) {
    if (now() < cooldownUntil) return fail('cooling-down');
    for (let attempt = 0; ; attempt++) {
      rollDay();
      if (callsToday >= cfg.dailyCap) return fail('daily-cap');
      callsToday++; // every HTTP request counts, including retries
      try {
        const res = await getSdk().chat.completions.create(body(req));
        const choice = res?.choices?.[0];
        lastError = null;
        lastOkAt = new Date(now()).toISOString();
        return {
          ok: true,
          text: String(choice?.message?.content ?? ''),
          finishReason: choice?.finish_reason ?? null,
          usage: res?.usage ? { inputTokens: res.usage.prompt_tokens ?? null, outputTokens: res.usage.completion_tokens ?? null } : null,
        };
      } catch (err) {
        const status = err?.status;
        const retryAfter = status === 429 ? parseRetryAfter(err.headers) : null;
        const reason = reasonFor(err);
        const transient = status ? status === 429 || status === 408 || status >= 500 : true;
        if (transient && attempt < cfg.retries) {
          const wait = retryAfter !== null ? retryAfter * 1000 : cfg.retryBaseMs * 2 ** attempt;
          if (wait <= cfg.maxWaitMs) {
            await sleep(wait);
            continue;
          }
        }
        lastError = reason;
        startCooldown(status, retryAfter, reason);
        return fail(reason);
      }
    }
  }

  // One request at a time, in order. attemptLoop never throws.
  function complete(req) {
    if (!cfg.configured) return Promise.resolve(fail('not-configured'));
    if (cfg.dailyCap <= 0) return Promise.resolve(fail('disabled'));
    const run = chain.then(() => attemptLoop(req));
    chain = run.catch(() => {});
    return run;
  }

  function getStatus() {
    rollDay();
    const cooling = now() < cooldownUntil;
    return {
      state: !cfg.configured ? 'disabled' : cooling ? 'cooling_down' : lastError ? 'error' : 'ready',
      lastError,
      lastOkAt,
      cooldownSeconds: cooling ? Math.ceil((cooldownUntil - now()) / 1000) : 0,
      callsToday,
      dailyCap: cfg.dailyCap,
    };
  }

  return { complete, getStatus };
}

const defaultClient = createGroqClient();

module.exports = { createGroqClient, complete: defaultClient.complete, getStatus: defaultClient.getStatus, parseRetryAfter };
