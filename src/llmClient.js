// Shadow Architect - LLM Client
// Generates warning comments using Groq API
// Model: openai/gpt-oss-120b

const Groq = require('groq-sdk');

// Initialize Groq client
const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

// ============================================================================
// SYSTEM PROMPT - Define Shadow Architect's role
// ============================================================================

const SYSTEM_PROMPT = `You are Shadow Architect, the institutional memory guardian for an engineering team. You review Pull Requests and warn developers when they are about to repeat historical mistakes. You have access to past incidents, architectural decisions, hotfixes, and deliberate technical debt stored in team memory. Be direct, specific, and helpful. Never be condescending. Always provide the safe alternative path if one exists. Format your response in clean Markdown suitable for a GitHub PR comment.`;

// ============================================================================
// Function: Generate Warning
// ============================================================================
// Main function that generates LLM-based warnings OR returns safe default
// Input: { prTitle, prAuthor, changedFiles, memories, hasMemories }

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
    } = context;

    console.log(`[LLM] Generating warning for PR: "${prTitle}"`);

    // If no memories and no directives flagged, return safe default without calling LLM (save API costs)
    if (!hasMemories && !hasDirectives) {
      console.log('[LLM] No memories or directives triggered - returning safe default');
      return `## Shadow Architect
No historical flags found for the files changed in this PR.
Proceeding looks safe based on team memory.

*Powered by Shadow Architect — your team's digital tribal historian*
*[Hindsight reflection: ${reflectionSource}]*`;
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
      model: 'llama-3.3-70b-versatile', // Updated from deprecated mixtral-8x7b-32768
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
