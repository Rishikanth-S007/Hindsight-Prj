// Shadow Architect - LLM Client
// Generates warning comments using Groq API
// Model: set with GROQ_MODEL (default openai/gpt-oss-120b)

const Groq = require('groq-sdk');
const { config } = require('./config');

// Created on first use so a missing GROQ_API_KEY never crashes the server at import.
let groqClient = null;
function getGroq() {
  if (!config.groq.configured) return null;
  if (!groqClient) groqClient = new Groq({ apiKey: config.groq.apiKey });
  return groqClient;
}

// ============================================================================
// SYSTEM PROMPT - Define Shadow Architect's role
// ============================================================================

const SYSTEM_PROMPT = `You are Shadow Architect, the institutional memory guardian for an engineering team. You review Pull Requests and warn developers when they are about to repeat historical mistakes. You have access to past incidents, architectural decisions, hotfixes, and deliberate technical debt stored in team memory. Be direct, specific, and helpful. Never be condescending. Always provide the safe alternative path if one exists. Format your response in clean Markdown suitable for a GitHub PR comment.`;

// ============================================================================
// Function: Generate Warning
// ============================================================================
// Main function that generates LLM-based warnings OR returns safe default
// Input: { prTitle, prAuthor, changedFiles, memories, hasMemories }

// Used when Groq is not configured: lists exactly what matched, with no LLM prose.
function deterministicWarning({ memories = [], triggeredDirectives = [], reflectionSource }) {
  const lines = ['## Shadow Architect', '*LLM summary unavailable (GROQ_API_KEY not set). Matched history is listed below.*', ''];
  if (triggeredDirectives.length > 0) {
    lines.push('**Directives triggered:**');
    triggeredDirectives.forEach((d) => lines.push(`- ${d}`));
    lines.push('');
  }
  if (memories.length > 0) {
    lines.push('**Related history:**');
    memories.forEach((m) => {
      lines.push(`- **${m.title}** [${String(m.type || '').toUpperCase()}] (${m.severity})${m.sample ? ' - sample data' : ''}`);
      if (m.resolution) lines.push(`  - ${m.resolution}`);
    });
    lines.push('');
  }
  lines.push('*Powered by Shadow Architect*');
  lines.push(`*[Hindsight reflection: ${reflectionSource}]*`);
  return lines.join('\n');
}

async function generateWarning(context) {
  try {
    const { 
      prTitle, 
      prAuthor, 
      changedFiles = [], 
      memories = [], 
      hindsightReasoning = '',
      triggeredDirectives = [],
      hasMemories,
      hasDirectives,
      reflectionSource,
      memoryCount = 0,
    } = context;

    console.log(`[LLM] Generating warning for PR: "${prTitle}"`);

    // If no memories and no directives flagged, return safe default without calling LLM (save API costs)
    if (!hasMemories && !hasDirectives) {
      // Only claim "no flags" when there was memory to check against.
      if (memoryCount === 0) {
        console.log('[LLM] No memories loaded - posting an honest "nothing to check" note');
        return `## Shadow Architect
No team memory is loaded, so this PR was **not** checked against any history.
This is not a safety signal. Record incidents and decisions, or run \`npm run seed\` for the sample set.

*Powered by Shadow Architect*`;
      }
      console.log('[LLM] No memories or directives triggered - returning default note');
      return `## Shadow Architect
No stored incident or decision matched the files changed in this PR (checked against ${memoryCount} memories).
That means nothing known, not that the change is risk-free.

*Powered by Shadow Architect — your team's digital tribal historian*
*[Hindsight reflection: ${reflectionSource}]*`;
    }

    const groq = getGroq();
    if (!groq) {
      console.log('[LLM] GROQ_API_KEY not set - posting a deterministic summary');
      return deterministicWarning({ memories, triggeredDirectives, reflectionSource });
    }

    // Build user prompt with context
    const userPrompt = buildUserPrompt(prTitle, prAuthor, changedFiles, memories, hindsightReasoning, triggeredDirectives);

    console.log('[LLM] Calling Groq API...');

    // Call Groq API
    const completion = await groq.chat.completions.create({
      messages: [
        {
          role: 'system',
          content: SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: userPrompt,
        },
      ],
      model: config.groq.model,
      max_tokens: 800,  // Increased for citations section
      temperature: 0.3, // Low temperature for factual, deterministic output
    });

    let warningText = completion.choices[0]?.message?.content || '';

    // Append citations section if we have memories or directives
    if (memories.length > 0 || triggeredDirectives.length > 0) {
      warningText += '\n\n---\n\n### Based on Hindsight Analysis\n';
      
      if (triggeredDirectives.length > 0) {
        warningText += `**Directives Triggered:** ${triggeredDirectives.length}\n`;
        triggeredDirectives.forEach(d => {
          warningText += `- ⚠️ ${d}\n`;
        });
        warningText += '\n';
      }
      
      if (memories.length > 0) {
        warningText += `**Historical Context:** ${memories.length} relevant incident(s)\n`;
        memories.forEach(m => {
          warningText += `- **${m.title}** [${m.type.toUpperCase()}] (${m.severity})\n`;
          if (m.files?.length > 0) {
            warningText += `  - Files: ${m.files.join(', ')}\n`;
          }
        });
      }

      warningText += `\n*Powered by Shadow Architect — your team's digital tribal historian*`;
      warningText += `\n*Hindsight Reasoning Source: ${reflectionSource}*`;
    }

    console.log('[LLM] Warning generated successfully');
    return warningText;
  } catch (err) {
    console.error('[LLM] Error generating warning:', err.message);

    // Fallback message on LLM error
    return `## Shadow Architect
*Unable to retrieve institutional memory at this time.*
Please review the related incidents manually and proceed with caution.
*Powered by Shadow Architect — your team's digital tribal historian*`;
  }
}

function buildFocusedDiff(files) {
  const top3 = files
    .filter(f => f.patch)
    .sort((a, b) => (b.additions + b.deletions) - (a.additions + a.deletions))
    .slice(0, 3);
  
  let diff = top3.map(f => {
    const addedLines = (f.patch || '')
      .split('\n')
      .filter(l => l.startsWith('+') && !l.startsWith('+++'))
      .slice(0, 30)
      .join('\n');
    const removedLines = (f.patch || '')
      .split('\n')
      .filter(l => l.startsWith('-') && !l.startsWith('---'))
      .slice(0, 15)
      .join('\n');
    return `FILE: ${f.filename} (+${f.additions} -${f.deletions})\nADDED:\n${addedLines}\nREMOVED:\n${removedLines}`;
  }).join('\n\n---\n\n');
  
  if (diff.length > 2000) {
    diff = diff.substring(0, 2000) + '\n[diff truncated]';
  }
  
  return diff;
}

// ============================================================================
// Helper: Build User Prompt
// ============================================================================

function buildUserPrompt(prTitle, prAuthor, changedFiles, memories, hindsightReasoning, triggeredDirectives) {
  // Format changed files with patches using focused diff
  const filesSection = buildFocusedDiff(changedFiles);

  // Format triggered directives
  const directivesSection = triggeredDirectives.length > 0
    ? `HINDSIGHT DIRECTIVES TRIGGERED:\n${triggeredDirectives.map(d => `- ${d}`).join('\n')}\n`
    : '';

  // Format Hindsight's agentic reasoning
  const hindsightSection = hindsightReasoning
    ? `HINDSIGHT AGENTIC REASONING:\n${hindsightReasoning}\n`
    : '';

  // Format memories with full context
  const memoriesSection = memories.length > 0
    ? memories
        .map(memory => {
          return `### [${memory.type.toUpperCase()}] ${memory.title} (Severity: ${memory.severity})
**Files:** ${memory.files?.join(', ') || 'N/A'}
**Description:** ${memory.description}
**Resolution:** ${memory.resolution}`;
        })
        .join('\n\n')
    : 'No historical incidents found for these file changes.';

  return `PR Title: ${prTitle} by ${prAuthor}

Changed files and their diffs:
${filesSection}

${directivesSection}
${hindsightSection}
HISTORICAL CONTEXT FROM TEAM MEMORY:
${memoriesSection}

Based on this historical context and Hindsight's agentic analysis, write a Shadow Architect warning comment for this PR. Structure it as:

## Shadow Architect Warning
**What this PR changes:** (1-2 sentences)
**Why this is flagged:** (explain the historical incident/decision or directive concern)
**What happened before:** (specific details from memory)
**The safe path forward:** (concrete recommendation)

Make it clear and actionable. If directives were triggered, emphasize the critical nature of the concerns.`;
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  generateWarning,
};
