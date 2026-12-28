// Shadow Architect - comment writer
//
// Builds the PR comment from the matcher's analysis. With a Groq key the model
// writes a short summary; without one, or if it fails, a deterministic comment
// lists the same matches. Patches reach the model already redacted.
// Model: set with GROQ_MODEL (default openai/gpt-oss-120b).

const Groq = require('groq-sdk');
const { config } = require('./config');

// Created on first use so a missing GROQ_API_KEY never crashes the server at import.
let groqClient = null;
function getGroq() {
  if (!config.groq.configured) return null;
  if (!groqClient) groqClient = new Groq({ apiKey: config.groq.apiKey });
  return groqClient;
}

const SYSTEM_PROMPT = `You are Shadow Architect, the institutional memory guardian for an engineering team. You review Pull Requests and warn developers when they are about to repeat historical mistakes. You have access to past incidents, architectural decisions, hotfixes, and deliberate technical debt stored in team memory. Be direct, specific, and helpful. Never be condescending. Always provide the safe alternative path if one exists. Format your response in clean Markdown suitable for a GitHub PR comment.`;

const SEVERITY_LABEL = { critical: 'Critical', warning: 'Warning', info: 'Note', clear: 'Nothing matched' };

// "src/a.js line 43", "src/a.js line 43 (removed)" or just "src/a.js".
function where(file, line, side) {
  if (line === null || line === undefined) return file;
  return `${file} line ${line}${side === 'old' ? ' (removed)' : ''}`;
}

function memoryLocations(analysis, memoryId) {
  return analysis.annotations
    .filter((a) => a.kind === 'memory' && a.refId === memoryId)
    .map((a) => where(a.file, a.line, a.side));
}

// The comment used when there is no LLM: the same facts, no prose.
function deterministicWarning({ analysis, note }) {
  const lines = ['## Shadow Architect', ''];
  lines.push(`**${SEVERITY_LABEL[analysis.severity] || 'Review'}.** ${note || 'This pull request touches code with recorded history.'}`, '');

  if (analysis.directives.length > 0) {
    lines.push('**Standing rules triggered**');
    for (const d of analysis.directives) {
      lines.push(`- ${d.text}`);
      for (const h of d.hits) lines.push(`  - ${where(h.file, h.line, h.side)}: ${h.reason}`);
    }
    lines.push('');
  }

  if (analysis.matches.length > 0) {
    lines.push('**Related history**');
    for (const m of analysis.matches) {
      const mem = m.memory;
      lines.push(`- **${mem.title}** (${m.effectiveSeverity}${mem.date ? `, ${mem.date}` : ''})${mem.sample ? ' - sample data' : ''}`);
      const locs = memoryLocations(analysis, mem.id || mem.title);
      if (locs.length) lines.push(`  - Where: ${[...new Set(locs)].join(', ')}`);
      if (m.confidence !== 'high') lines.push(`  - Match confidence: ${m.confidence}`);
      if (mem.resolution) lines.push(`  - Safer path: ${mem.resolution}`);
    }
    lines.push('');
  }

  lines.push('*Matched by Shadow Architect against stored team memory. A match is a prompt to look closer, not a verdict.*');
  return lines.join('\n');
}

function noMatchComment({ memoryCount, filesWithoutPatch }) {
  if (memoryCount === 0) {
    return `## Shadow Architect
No team memory is loaded, so this PR was **not** checked against any history.
This is not a safety signal. Record incidents and decisions, or run \`npm run seed\` for the sample set.

*Powered by Shadow Architect*`;
  }
  const noDiff = filesWithoutPatch > 0
    ? `\n${filesWithoutPatch} changed file(s) had no text diff and were checked by path only.`
    : '';
  return `## Shadow Architect
No stored incident, decision or rule matched the files changed in this PR (checked against ${memoryCount} memories).
That means nothing known, not that the change is risk-free.${noDiff}

*Powered by Shadow Architect*`;
}

function buildFocusedDiff(files) {
  const top = files
    .filter((f) => f.patch)
    .sort((a, b) => (b.additions + b.deletions) - (a.additions + a.deletions))
    .slice(0, 3);

  let diff = top
    .map((f) => {
      const patchLines = f.patch.split('\n');
      const added = patchLines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).slice(0, 30).join('\n');
      const removed = patchLines.filter((l) => l.startsWith('-') && !l.startsWith('---')).slice(0, 15).join('\n');
      return `FILE: ${f.filename} (+${f.additions} -${f.deletions})\nADDED:\n${added}\nREMOVED:\n${removed}`;
    })
    .join('\n\n---\n\n');

  if (diff.length > 2000) diff = diff.substring(0, 2000) + '\n[diff truncated]';
  return diff;
}

function buildUserPrompt({ prTitle, prAuthor, changedFiles, analysis }) {
  const directives = analysis.directives.length
    ? `STANDING RULES TRIGGERED:\n${analysis.directives
        .map((d) => `- ${d.text} (${d.hits.map((h) => where(h.file, h.line, h.side)).join('; ')})`)
        .join('\n')}\n`
    : '';

  const memories = analysis.matches.length
    ? analysis.matches
        .map((m) => {
          const mem = m.memory;
          return `### [${String(mem.type || '').toUpperCase()}] ${mem.title} (Severity: ${m.effectiveSeverity}, match confidence: ${m.confidence})
**Where it matches:** ${[...new Set(memoryLocations(analysis, mem.id || mem.title))].join(', ')}
**Description:** ${mem.description}
**Resolution:** ${mem.resolution}`;
        })
        .join('\n\n')
    : 'No historical incidents matched.';

  return `PR Title: ${prTitle} by ${prAuthor}

Changed files and their diffs:
${buildFocusedDiff(changedFiles)}

${directives}
HISTORICAL CONTEXT FROM TEAM MEMORY:
${memories}

Write a Shadow Architect warning comment for this PR. Structure it as:

## Shadow Architect Warning
**What this PR changes:** (1-2 sentences)
**Why this is flagged:** (explain the historical incident/decision or rule)
**What happened before:** (specific details from memory)
**The safe path forward:** (concrete recommendation)

Make it clear and actionable. Only use facts given above.`;
}

// context: { prTitle, prAuthor, changedFiles (redacted), analysis, memoryCount }
async function generateWarning(context) {
  const { prTitle, prAuthor, changedFiles = [], analysis, memoryCount = 0 } = context;

  const nothing = analysis.matches.length === 0 && analysis.directives.length === 0;
  if (nothing) {
    return noMatchComment({ memoryCount, filesWithoutPatch: analysis.stats.filesWithoutPatch });
  }

  const groq = getGroq();
  if (!groq) {
    console.log('[LLM] GROQ_API_KEY not set - posting the deterministic comment');
    return deterministicWarning({ analysis });
  }

  try {
    const completion = await groq.chat.completions.create({
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt({ prTitle, prAuthor, changedFiles, analysis }) },
      ],
      model: config.groq.model,
      max_tokens: 800,
      temperature: 0.3,
    });
    const text = (completion.choices[0]?.message?.content || '').trim();
    if (!text) throw new Error('empty completion');
    return `${text}\n\n---\n${deterministicWarning({ analysis, note: 'Matches behind this summary:' }).split('\n').slice(2).join('\n')}`;
  } catch (err) {
    console.error('[LLM] Groq call failed, using the deterministic comment:', err.message);
    return deterministicWarning({ analysis, note: 'The summary service was unavailable, so the matches are listed without one.' });
  }
}

module.exports = { generateWarning, deterministicWarning, noMatchComment };
