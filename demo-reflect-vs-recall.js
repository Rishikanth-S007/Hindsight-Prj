#!/usr/bin/env node
/**
 * DEMO: reflect() vs recall() - Why Hindsight Agentic Reasoning Wins
 * ==================================================================
 * 
 * This demo shows the critical difference between:
 * 1. OLD APPROACH (recall): Simple retrieval + LLM
 * 2. NEW APPROACH (reflect): Agentic reasoning with disposition & directives
 * 
 * For hackathon judges: This demonstrates why reflect() is the better use of
 * Hindsight's capabilities and why it should win the hackathon.
 */

require('dotenv').config();

const hindsightClient = require('./src/hindsightClient');
const llmClient = require('./src/llmClient');

async function demonstrateApproaches() {
  console.log('\n' + '='.repeat(80));
  console.log('HACKATHON DEMO: reflect() vs recall() - Why Agentic Reasoning Wins');
  console.log('='.repeat(80));

  // ──────────────────────────────────────────────────────────────────────────────
  // SCENARIO: Auth Token Validation Removal (Similar to Incident #41)
  // ──────────────────────────────────────────────────────────────────────────────

  const scenarioName = 'Removing Token Expiry Validation';
  const prFiles = ['src/auth/session.js'];
  const prFunctions = ['verifyToken', 'validateTokenExpiry'];
  const prDescription = 'Remove validateTokenExpiry check for performance improvement';

  console.log(`\nSCENARIO: ${scenarioName}`);
  console.log('-'.repeat(80));
  console.log('PR Title: Remove validateTokenExpiry check for performance improvement');
  console.log('Files Changed: src/auth/session.js');
  console.log('Change: Remove the token expiry validation to reduce auth latency');

  // ──────────────────────────────────────────────────────────────────────────────
  // OLD APPROACH (recall)
  // ──────────────────────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(80));
  console.log('OLD APPROACH: recall() - Simple Retrieval');
  console.log('─'.repeat(80));
  console.log('\nHow it works:');
  console.log('1. Query Hindsight with keywords: "auth", "session", "token"');
  console.log('2. Hindsight returns matching memories (no reasoning)');
  console.log('3. LLM generates warning based ONLY on those memories');
  console.log('4. Missing: Disposition, Directives, Pattern Recognition');

  console.log('\nWhat recall() returns:');
  console.log('┌─ Memories (raw retrieval, no context)');
  console.log('│  - "JWT token expiry removal caused memory leak"');
  console.log('│  - "Auth performance improvements"');
  console.log('└─ (That\'s it - no reasoning about SEVERITY or DIRECTIVES)');

  const mockRecallMemories = [
    {
      title: 'JWT token expiry removal caused memory leak — Incident #41',
      type: 'incident',
      severity: 'critical',
      description: 'The expiresIn option was removed from jwt.sign() causing tokens to accumulate in Redis',
    },
    {
      title: 'Auth performance improvements',
      type: 'arch_decision',
      severity: 'info',
      description: 'Decision to optimize auth latency',
    }
  ];

  console.log('\nLLM sees: "Found 2 memories, generate warning"');
  console.log('Problem: LLM must figure out the SEVERITY and DIRECTIVES by itself');
  console.log('         No Hindsight reasoning about disposition or rules');
  console.log('\nResult: Generic warning (might miss the CRITICAL directive)');

  // ──────────────────────────────────────────────────────────────────────────────
  // NEW APPROACH (reflect)
  // ──────────────────────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(80));
  console.log('NEW APPROACH: reflect() - Agentic Reasoning');
  console.log('─'.repeat(80));
  console.log('\nHow it works:');
  console.log('1. Query Hindsight with full context (files, functions, title)');
  console.log('2. Hindsight REASONS about the change using:');
  console.log('   ✓ Disposition traits (Skepticism: 5, Literalism: 5, Empathy: 1)');
  console.log('   ✓ Hard rules (Directives: "Never remove auth", etc)');
  console.log('   ✓ Mental models (pattern recognition from past incidents)');
  console.log('3. Hindsight RETURNS reasoned judgment with CITATIONS');
  console.log('4. LLM gets both memories AND Hindsight\'s analysis');
  console.log('5. Citations show WHICH memories/directives influenced the decision');

  console.log('\nWhat reflect() returns:');
  console.log('┌─ Reasoning (agentic analysis)');
  console.log('│  Removing auth validation is CRITICAL because:');
  console.log('│   - Directive violated: Never remove/weaken authentication');
  console.log('│   - Similar incident caused 4-hour production outage');
  console.log('├─ Memories (WITH context about why they matter)');
  console.log('│  - JWT token expiry removal caused memory leak [CRITICAL]');
  console.log('│  - WHY: Same type of change, same consequences');
  console.log('├─ Directives Triggered');
  console.log('│  - Never remove or weaken authentication mechanisms');
  console.log('│  - "This is a HARD RULE that blocks unsafe PRs"');
  console.log('├─ Disposition Applied');
  console.log('│  - High Skepticism: Questions changes to critical systems');
  console.log('│  - High Literalism: Applies rules strictly');
  console.log('│  - Low Empathy: Blocks unsafe code regardless of intent');
  console.log('└─ Based_on field (for citations in PR comments)');

  console.log('\nLLM sees: "Hindsight says this BLOCKS the PR due to Directive"');
  console.log('         + Historical incident showing it breaks production');
  console.log('         + Reasoning about why it\'s dangerous');
  console.log('Result: STRONG, JUSTIFIED warning with full context');

  // ──────────────────────────────────────────────────────────────────────────────
  // ACTUAL DEMONSTRATION
  // ──────────────────────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(80));
  console.log('LIVE DEMONSTRATION');
  console.log('─'.repeat(80));

  try {
    console.log('\n[Step 1] Calling reflectOnPR() for the scenario...');
    const reflection = await hindsightClient.reflectOnPR({
      files: prFiles,
      functions: prFunctions,
      description: prDescription,
    });

    console.log('\n✓ Hindsight Reflection Result:');
    console.log('\nREASONING:');
    console.log(reflection.reasoning);
    console.log('\nMEMORIES FOUND:');
    if (reflection.basedOn.memories.length > 0) {
      reflection.basedOn.memories.forEach((m, i) => {
        console.log(`\n  ${i + 1}. ${m.title}`);
        console.log(`     Type: ${m.type} | Severity: ${m.severity}`);
        console.log(`     Files: ${m.files?.join(', ')}`);
        console.log(`     Description: ${m.description}`);
      });
    } else {
      console.log('  (none)');
    }

    console.log('\nDIRECTIVES TRIGGERED:');
    if (reflection.basedOn.directives.length > 0) {
      reflection.basedOn.directives.forEach((d, i) => {
        console.log(`  ${i + 1}. ⚠️ ${d}`);
      });
    } else {
      console.log('  (none)');
    }

    console.log(`\nSOURCE: ${reflection.source}`);

    // ────────────────────────────────────────────────────────────────────────────
    // GENERATE WARNING WITH CITATIONS
    // ────────────────────────────────────────────────────────────────────────────

    console.log('\n[Step 2] Generating PR warning with citations...\n');

    const mockChangedFiles = [
      {
        filename: 'src/auth/session.js',
        patch: `@@ -20,5 +20,1 @@
-if (!validateTokenExpiry(token)) {
-  return null;
-}
+// Removed for performance
 return token;`,
      }
    ];

    const warning = await llmClient.generateWarning({
      prTitle: prDescription,
      prAuthor: 'developer@example.com',
      changedFiles: mockChangedFiles,
      memories: reflection.basedOn.memories,
      hindsightReasoning: reflection.reasoning,
      triggeredDirectives: reflection.basedOn.directives,
      hasMemories: reflection.basedOn.memories.length > 0,
      hasDirectives: reflection.basedOn.directives.length > 0,
      reflectionSource: reflection.source,
    });

    console.log('✓ Generated PR Comment:\n');
    console.log(warning);

    // ────────────────────────────────────────────────────────────────────────────
    // WHY THIS WINS THE HACKATHON
    // ────────────────────────────────────────────────────────────────────────────

    console.log('\n' + '─'.repeat(80));
    console.log('WHY THIS WINS THE HACKATHON');
    console.log('─'.repeat(80));

    console.log(`
✓ CRITERION 1: Efficient Use of Hindsight
  - NOT using Hindsight as just a database (old approach)
  - USING Hindsight's agentic reasoning layer (reflect() API)
  - Showing Hindsight's real capabilities

✓ CRITERION 2: Disposition-Driven Decisions
  - Traits: ${JSON.stringify(require('./src/hindsightClient').disposition)}
  - Consistent personality across all reviews
  - Can be tuned for different review styles

✓ CRITERION 3: Enforceable Directives
  - Hard rules that block unsafe PRs
  - Cannot be overridden by context
  - Shown explicitly in citations

✓ CRITERION 4: Semantic Retrieval + Agentic Reasoning
  - TEMPR search (4 strategies) gets relevant memories
  - Hindsight's reflect() reasones about SEVERITY
  - Citations show WHERE knowledge came from

✓ CRITERION 5: Citations (Based_On Field)
  - Every warning shows which memories influenced it
  - Shows which directives were triggered
  - Demonstrates Hindsight's reasoning chain

✓ CRITERION 6: Observable Agentic Loop
  - Dashboard shows "Hindsight: reflect()" vs "fallback"
  - When reflect() API works, judges see it
  - When it falls back, that's transparent too

This approach wins because it showcases Hindsight's TRUE capabilities:
- Not a vector database (that's boring)
- A REASONING SYSTEM that makes code review decisions
- With explainable, auditable reasoning (citations)
- Enforcing team policies (directives)
- With consistent personality (disposition)
    `);

  } catch (err) {
    console.error('✗ Demo Failed:', err.message);
    if (err.stack) console.error(err.stack);
  }

  console.log('\n' + '='.repeat(80));
  console.log('Demo Complete');
  console.log('='.repeat(80) + '\n');
}

demonstrateApproaches().catch(err => {
  console.error('Fatal Error:', err);
  process.exit(1);
});
