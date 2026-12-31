// Shadow Architect - learning loop
//
// When a pull request is MERGED and looks like a revert, a hotfix or an incident fix, draft a
// candidate memory from it and put it in the approval queue. Nothing becomes a memory until a
// person approves it (and writes the resolution). The draft is deterministic: no model is
// called, so this costs nothing and cannot be steered by the pull request text.

const githubClient = require('./githubClient');
const candidateStore = require('./candidateStore');
const { parseMergedPullRequest } = require('./webhook');
const { sanitizeModelText } = require('./textSafety');
const { redactLine } = require('./secrets');

const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const clip = (v, n) => (v.length > n ? `${v.slice(0, n - 3).trimEnd()}...` : v);

// Priority: incident, then revert, then hotfix. All reasons that matched are kept.
function classifyMergedPR({ title = '', body = '', headRef = '', labels = [] }) {
  const lower = labels.map((l) => l.toLowerCase());
  const has = (re) => lower.find((l) => re.test(l));
  const reasons = { incident: [], revert: [], hotfix: [] };

  const incidentLabel = has(/^(incident|post-?mortem|outage|sev-?[12])$/);
  if (incidentLabel) reasons.incident.push(`It has the label "${incidentLabel}".`);
  if (/^[\[(]?\s*(incident|post-?mortem|outage)\b/i.test(title)) reasons.incident.push('The title starts with "incident", "postmortem" or "outage".');
  if (/\b(incident|post-?mortem)\s*#?\d+/i.test(body)) reasons.incident.push('The description refers to a numbered incident or postmortem.');

  if (/^revert\b/i.test(title)) reasons.revert.push('The title starts with "Revert".');
  if (/^revert[-_/]/i.test(headRef)) reasons.revert.push('The branch name starts with "revert".');
  if (has(/^revert$/)) reasons.revert.push('It has the label "revert".');

  const hotfixLabel = has(/^hot-?fix$/);
  if (hotfixLabel) reasons.hotfix.push(`It has the label "${hotfixLabel}".`);
  if (/^[\[(]?\s*hot-?fix\b/i.test(title)) reasons.hotfix.push('The title starts with "hotfix".');
  if (/^hot-?fix[-_/]/i.test(headRef)) reasons.hotfix.push('The branch name starts with "hotfix".');

  const signal = ['incident', 'revert', 'hotfix'].find((k) => reasons[k].length) || null;
  const m = /^\s*Reverts?\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)/im.exec(body);
  return { signal, reasons: signal ? reasons[signal] : [], revertsPr: signal === 'revert' && m ? Number(m[1]) : null };
}

const NOISE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$|(^|\/)(dist|build|node_modules|vendor)\/|\.(png|jpe?g|gif|svg|ico|woff2?|pdf)$/i;

const DRAFT_TYPE = { incident: 'incident', revert: 'incident', hotfix: 'hotfix' };
const DRAFT_SEVERITY = { incident: 'critical', revert: 'warning', hotfix: 'warning' };

function draftTitle(signal, title) {
  const t = oneLine(title);
  if (signal === 'revert') return clip(`Reverted: ${t.replace(/^revert(?:s|ed)?\s*[:\-]?\s*"?(.*?)"?\s*$/i, '$1') || t}`, 120);
  if (signal === 'hotfix') return clip(`Hotfix: ${t.replace(/^[\[(]?\s*hot-?fix\s*[\])]?\s*[:\-]?\s*/i, '') || t}`, 120);
  return clip(`Incident: ${t.replace(/^[\[(]?\s*(incident|post-?mortem|outage)\s*[\])]?\s*[:\-]?\s*/i, '') || t}`, 120);
}

function candidateId({ owner, repo, number }) {
  return `${owner}__${repo}__${number}`;
}

// Pure. `files` are the pull request's changed files (may be empty if GitHub could not be asked).
function buildCandidate({ pr, cls, files = [], note = null, now = new Date(), sample = false }) {
  const changed = files
    .map((f) => f.filename)
    .filter((f) => f && !NOISE.test(f));
  const byChange = new Map(files.map((f) => [f.filename, (f.additions || 0) + (f.deletions || 0)]));
  const paths = [...new Set(changed)].sort((a, b) => (byChange.get(b) || 0) - (byChange.get(a) || 0)).slice(0, 15);

  const bodyLines = sanitizeModelText(pr.body, { max: 600 }).split('\n').map(redactLine);
  const bodyText = oneLine(bodyLines.join(' ')).replace(/^Reverts?\s+[\w./-]*#\d+\.?\s*/i, '');
  const label = { incident: 'an incident fix', revert: 'a revert', hotfix: 'a hotfix' }[cls.signal];
  const description = clip(
    `PR #${pr.number} "${oneLine(pr.title)}" was merged as ${label}.${cls.revertsPr ? ` It reverts #${cls.revertsPr}.` : ''}${bodyText ? ` ${bodyText}` : ''}`,
    1000
  );

  return {
    id: candidateId(pr),
    status: 'pending',
    sample,
    signal: cls.signal,
    reasons: cls.reasons,
    repo: `${pr.owner}/${pr.repo}`,
    prNumber: pr.number,
    prTitle: clip(oneLine(pr.title), 200),
    prAuthor: pr.author,
    prUrl: pr.url,
    mergedAt: pr.mergedAt || null,
    createdAt: now.toISOString(),
    decidedAt: null,
    decision: null,
    memoryId: null,
    note,
    // Suggestions only. The resolution is left empty on purpose: only a person knows what the fix means.
    draft: {
      title: draftTitle(cls.signal, pr.title),
      type: DRAFT_TYPE[cls.signal],
      severity: DRAFT_SEVERITY[cls.signal],
      files: paths,
      functions: [],
      description,
      resolution: '',
      saferPath: '',
      date: (pr.mergedAt || now.toISOString()).slice(0, 10),
    },
  };
}

// Runs once per merged-PR webhook. Returns what happened; throws only when the payload is bad.
async function processMerged(payload, deps = {}) {
  const github = deps.githubClient || githubClient;
  const store = deps.store || candidateStore;
  const now = deps.now || new Date();

  const pr = parseMergedPullRequest(payload);
  if (!pr) throw new Error('Malformed merged pull_request payload');

  const cls = classifyMergedPR(pr);
  if (!cls.signal) {
    console.log(`[LEARN] ${pr.owner}/${pr.repo}#${pr.number} merged: not a revert, hotfix or incident fix, nothing to learn`);
    return { status: 'ignored', reason: 'no-signal' };
  }
  const id = candidateId(pr);
  if (store.get(id)) return { status: 'duplicate', id };

  let files = [];
  let note = null;
  try {
    ({ files } = await github.getPRFiles({ owner: pr.owner, repo: pr.repo }, pr.number));
  } catch (err) {
    note = 'The changed files could not be fetched from GitHub. Add the files this affects before approving.';
    console.warn(`[LEARN] Could not fetch files for #${pr.number}: ${err.status || err.message}`);
  }
  if (files.length === 0 && !note) note = 'GitHub listed no changed files. Add the files this affects before approving.';

  const candidate = buildCandidate({ pr, cls, files, note, now });
  if (!store.add(candidate)) return { status: 'duplicate', id };
  console.log(`[LEARN] Candidate ${id} (${cls.signal}) added to the approval queue`);
  return { status: 'created', candidate };
}

module.exports = { classifyMergedPR, buildCandidate, processMerged, candidateId, draftTitle, NOISE };
