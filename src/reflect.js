// Shadow Architect - gated Hindsight reflection
//
// reflect is a billed call, and its answer is generated text. So:
//   - it runs only when Hindsight is configured, reflect is enabled, and the LOCAL
//     matcher already found something strong (warning or critical, with a medium or
//     high confidence match or a standing-rule hit);
//   - it runs at most once per pull request head commit, and at most
//     HINDSIGHT_REFLECT_DAILY_CAP times a day (counted per attempt, because a failed
//     call may still be billed);
//   - it only ever adds a labelled section. It never changes severity or the
//     deterministic matches, and a failure never fails the review;
//   - the question contains file paths, memory titles and rule text only, never code.

const { config } = require('./config');
const hindsightClient = require('./hindsightClient');
const { defang, sanitizeModelText } = require('./textSafety');

const STRONG_SEVERITY = new Set(['warning', 'critical']);

function hasSignal(analysis) {
  if (!analysis || !STRONG_SEVERITY.has(analysis.severity)) return false;
  return analysis.directives.length > 0 || analysis.matches.some((m) => m.confidence !== 'low');
}

function createReflectGate({ dailyCap, now = () => new Date(), maxKeys = 500 } = {}) {
  let day = null;
  let used = 0;
  const seen = new Map();
  const roll = () => {
    const today = now().toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      used = 0;
    }
  };
  return {
    check({ analysis, key, enabled = true }) {
      if (!enabled || dailyCap <= 0) return { allow: false, reason: 'disabled' };
      if (!hasSignal(analysis)) return { allow: false, reason: 'no-signal' };
      if (seen.has(key)) return { allow: false, reason: 'already-reflected' };
      roll();
      if (used >= dailyCap) return { allow: false, reason: 'daily-cap' };
      return { allow: true };
    },
    commit(key) {
      roll();
      used++;
      seen.set(key, now().toISOString());
      if (seen.size > maxKeys) seen.delete(seen.keys().next().value);
    },
    usage() {
      roll();
      return { usedToday: used, dailyCap };
    },
  };
}

const defaultGate = createReflectGate({ dailyCap: config.hindsight.reflect.dailyCap });

// Control characters and quotes out of attacker-controlled text; short.
const plain = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f"`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function buildReflectRequest({ pr, analysis }) {
  const paths = [...new Set(analysis.annotations.map((a) => a.file))].slice(0, 15);
  const titles = analysis.matches.map((m) => plain(m.memory.title, 120)).slice(0, 8);
  const rules = analysis.directives.map((d) => plain(d.text, 120)).slice(0, 6);
  return {
    query:
      `A pull request titled "${plain(pr.title, 120)}" changes the files listed in the context. ` +
      'Using only the recorded team memories, which past incidents, hotfixes or decisions are relevant, and what should the reviewer check before merging? ' +
      'If nothing recorded applies, say so plainly. Do not guess.',
    context:
      `Files changed: ${paths.join(', ') || 'none matched'}.\n` +
      `Already matched locally: ${titles.join('; ') || 'none'}.\n` +
      `Standing rules triggered: ${rules.join('; ') || 'none'}.`,
  };
}

const SKIP_TEXT = {
  'not-configured': 'Hindsight is not connected.',
  disabled: 'Hindsight reflection is turned off.',
  'no-signal': 'No strong local match, so no reflect call was made.',
  'already-reflected': 'Already reflected on this commit.',
  'daily-cap': 'The daily reflect limit was reached.',
};

function describeReflection(reflection) {
  if (!reflection) return '';
  if (reflection.status === 'ok') return 'Hindsight reflection';
  if (reflection.status === 'skipped') return SKIP_TEXT[reflection.reason] || `Skipped (${reflection.reason}).`;
  return `Hindsight reflection failed (${reflection.reason}). The matches above are unaffected.`;
}

// Runs the gate and, if allowed, one reflect call. Never throws.
async function maybeReflect({ pr, analysis, key, deps = {} }) {
  const cfg = deps.config || config.hindsight;
  const gate = deps.gate || defaultGate;
  const client = deps.hindsight || hindsightClient;

  if (!cfg.configured) return { status: 'skipped', reason: 'not-configured' };
  const verdict = gate.check({ analysis, key, enabled: cfg.reflect.enabled });
  if (!verdict.allow) return { status: 'skipped', reason: verdict.reason };

  gate.commit(key); // count the attempt before the call: a failed call can still be billed
  const req = buildReflectRequest({ pr, analysis });
  const res = await client.reflect({ ...req, budget: cfg.reflect.budget });
  const at = new Date().toISOString();
  if (!res.ok) return { status: 'failed', reason: res.reason, at };
  return { status: 'ok', text: res.text, basedOn: res.basedOn, usage: res.usage, budget: cfg.reflect.budget, at };
}

function reflectionSection(reflection) {
  if (!reflection || reflection.status !== 'ok') return '';
  // Same cleaning as the Groq summary (links, images, HTML and @mentions removed), cut at a
  // sentence instead of mid-word, and emphasis markers dropped so a cut can never leave a
  // half-open **bold** that would swallow the rest of the comment.
  const clean = sanitizeModelText(String(reflection.text || '').replace(/\*\*|__|`/g, ''), { max: 1200 });
  const quoted = clean.split('\n').map((l) => `> ${l}`).join('\n');
  const lines = [
    '**Hindsight reflection** (generated from team memory; check it against the matches above)',
    quoted,
  ];
  if (reflection.basedOn.length) lines.push('', `Based on: ${reflection.basedOn.map(defang).join('; ')}`);
  return lines.join('\n');
}

function appendReflection(comment, reflection) {
  const section = reflectionSection(reflection);
  return section ? `${comment}\n\n${section}` : comment;
}

function getReflectStatus(deps = {}) {
  const cfg = deps.config || config.hindsight;
  const gate = deps.gate || defaultGate;
  return {
    enabled: cfg.configured && cfg.reflect.enabled && cfg.reflect.dailyCap > 0,
    budget: cfg.reflect.budget,
    ...gate.usage(),
  };
}

module.exports = {
  hasSignal,
  createReflectGate,
  buildReflectRequest,
  maybeReflect,
  reflectionSection,
  appendReflection,
  describeReflection,
  getReflectStatus,
};
