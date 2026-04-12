const axios = require('axios');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const HINDSIGHT_API_KEY = process.env.HINDSIGHT_API_KEY;
const BANK_ID = process.env.HINDSIGHT_PIPELINE_ID;
const BASE_URL = 'https://api.hindsight.vectorize.io';

const hindsightAPI = axios.create({
  baseURL: BASE_URL,
  headers: {
    'Authorization': `Bearer ${HINDSIGHT_API_KEY}`,
    'Content-Type': 'application/json',
  },
});

let memoryCache = [];

// ── Load Memories from File ──────────────────────────────────────────────────
function loadMemoriesFromFile() {
  const memoriesFile = path.join(__dirname, '../data/memories.json');
  if (fs.existsSync(memoriesFile)) {
    try {
      const content = fs.readFileSync(memoriesFile, 'utf-8');
      const memories = JSON.parse(content);
      memoryCache = memories;
      console.log(`[HINDSIGHT] Loaded ${memories.length} memories from file`);
      return true;
    } catch (err) {
      console.warn(`[HINDSIGHT] Failed to load memories from file:`, err.message);
    }
  }
  return false;
}

// ── Store Memory ──────────────────────────────────────────────────────────────
async function storeMemory(memoryObject) {
  try {
    console.log(`[HINDSIGHT] Storing memory: "${memoryObject.title}"`);

    const content = `
TITLE: ${memoryObject.title}
TYPE: ${memoryObject.type}
SEVERITY: ${memoryObject.severity}
FILES: ${(memoryObject.files || []).join(', ')}
FUNCTIONS: ${(memoryObject.functions || []).join(', ')}
DESCRIPTION: ${memoryObject.description}
RESOLUTION: ${memoryObject.resolution || ''}
SAFER PATH: ${memoryObject.saferPath || ''}
DATE: ${memoryObject.date || ''}
    `.trim();

    // Correct endpoint: POST /v1/default/banks/{bank_id}/memories
    // Body must have { items: [{ content }] }
    const response = await hindsightAPI.post(
      `/v1/default/banks/${BANK_ID}/memories`,
      {
        items: [{ content: content }],
        async: false
      }
    );

    console.log(`[HINDSIGHT] ✓ Memory stored successfully`);
    memoryCache.push({ ...memoryObject, id: Date.now() });
    return response.data;

  } catch (err) {
    console.warn('[HINDSIGHT] API call failed, caching locally:', err.message);
    console.error('[HINDSIGHT] Full error:', JSON.stringify(err.response?.data, null, 2));
    console.error('[HINDSIGHT] Status:', err.response?.status);
    console.error('[HINDSIGHT] URL attempted:', err.config?.url);
    const local = { id: `local_${Date.now()}`, ...memoryObject };
    memoryCache.push(local);
    return local;
  }
}

// ── DISPOSITION CONFIGURATION ──────────────────────────────────────────────────
// Shadow Architect traits: Highly skeptical, literal in applying rules, but fair
const DISPOSITION = {
  skepticism: 5,      // Highly skeptical - questions changes to security/payment/config
  literalism: 5,      // Literal - applies rules strictly, no exceptions
  empathy: 1,         // Low empathy - will block unsafe code regardless of intent
};

// ── DIRECTIVES - Hard rules that Shadow Architect enforces ────────────────────
// These are never violated, regardless of context
const DIRECTIVES = [
  'Never remove or weaken authentication mechanisms',
  'Payment retry logic must not be modified without security review',
  'Production configuration must never be committed to code',
  'Rate limiting must never be removed',
  'Database migrations require additional scrutiny',
  'Secret management changes require immediate escalation',
];

// ── Reflect (Agentic Reasoning) ─────────────────────────────────────────────────
// Uses Hindsight's reflect() API to leverage agentic reasoning with disposition
// and directives for consistent, citeable code review decisions
async function reflectOnPR(queryContext) {
  try {
    // Load from file if cache is empty
    if (memoryCache.length === 0) {
      loadMemoriesFromFile();
    }
    
    const { files = [], functions = [], description = '', diff = '' } = queryContext;

    // Build the query context for Hindsight's reflect() API
    const query = [
      'Is this PR safe? Check against:',
      '- Authentication changes: ' + (files.some(f => f.includes('auth')) ? files.filter(f => f.includes('auth')).join(', ') : 'none'),
      '- Payment changes: ' + (files.some(f => f.includes('payment')) ? files.filter(f => f.includes('payment')).join(', ') : 'none'),
      '- Config/secrets: ' + (files.some(f => f.includes('config') || f.includes('env')) ? files.filter(f => f.includes('config') || f.includes('env')).join(', ') : 'none'),
      '- Rate limiting: ' + (files.some(f => f.includes('rate') || f.includes('limit')) ? 'YES' : 'no'),
      'PR Title: ' + description,
    ].filter(Boolean).join(' ');

    console.log(`[HINDSIGHT] Reflecting on PR safety with disposition...`);

    // Attempt to use Hindsight's reflect() API
    try {
      const response = await hindsightAPI.post(
        `/v1/default/banks/${BANK_ID}/reflect`,
        {
          query: query,
          disposition: DISPOSITION,
          directives: DIRECTIVES,
          include_trace: true,  // Get agentic loop trace for transparency
        }
      );

      // Response structure: { text, based_on: { memories, directives, mental_models }, trace }
      const reflection = response.data;
      
      if (reflection && reflection.based_on) {
        console.log(`[HINDSIGHT] ✓ Reflection complete with ${reflection.based_on.memories?.length || 0} cited memories`);
        
        return {
          reasoning: reflection.text,
          basedOn: reflection.based_on,
          trace: reflection.trace,
          source: 'reflect_api'
        };
      }
    } catch (reflectErr) {
      console.warn('[HINDSIGHT] reflect() API failed, falling back to recall + local reasoning:', reflectErr.message);
      console.error('[HINDSIGHT] Full error:', JSON.stringify(reflectErr.response?.data, null, 2));
      console.error('[HINDSIGHT] Status:', reflectErr.response?.status);
      console.error('[HINDSIGHT] URL attempted:', reflectErr.config?.url);
    }

    // Fallback: Use recall() and local reasoning to simulate agentic behavior
    console.log('[HINDSIGHT] Using fallback: recall() + local reasoning');
    const memories = await recallMemoriesInternal(queryContext);
    
    // Apply directives locally
    const triggeredDirectives = DIRECTIVES.filter(directive => {
      if (directive.includes('authentication') && files.some(f => f.includes('auth'))) return true;
      if (directive.includes('Payment') && files.some(f => f.includes('payment'))) return true;
      if (directive.includes('Production') && files.some(f => f.includes('config') || f.includes('env'))) return true;
      if (directive.includes('Rate limiting') && files.some(f => f.includes('rate') || f.includes('limit'))) return true;
      return false;
    });

    const reasoning = memories.length > 0 
      ? `Based on ${memories.length} relevant historical incidents and directives, this PR requires careful review.`
      : `No historical issues found, but standard directives apply to ${triggeredDirectives.length > 0 ? 'sensitive areas' : 'this PR'}.`;

    return {
      reasoning: reasoning,
      basedOn: {
        memories: memories,
        directives: triggeredDirectives,
      },
      source: 'fallback'
    };

  } catch (err) {
    console.error('[HINDSIGHT] Reflection failed:', err.message);
    
    // Ultimate fallback: return empty reflection
    return {
      reasoning: 'Unable to complete full reflection at this time.',
      basedOn: {
        memories: [],
        directives: [],
      },
      source: 'error'
    };
  }
}

// ── Fallback Memory Relevance Scoring ─────────────────────────────────────────
function scoreMemoryRelevance(memory, files, functions) {
  const memoryText = JSON.stringify(memory).toLowerCase();
  let score = 0;
  
  // Exact file match = high score
  files.forEach(f => {
    const filename = f.toLowerCase().replace(/.*\//, ''); // basename only
    if (memoryText.includes(f.toLowerCase())) score += 10;
    else if (memoryText.includes(filename)) score += 5;
  });
  
  // Function match = medium score  
  functions.forEach(fn => {
    if (memoryText.includes(fn.toLowerCase())) score += 8;
    // Also check for partial matches (e.g. "refreshToken" matches "refresh")
    const partial = fn.toLowerCase().replace(/([A-Z])/g, ' $1').trim().split(' ')[0];
    if (partial.length > 3 && memoryText.includes(partial)) score += 3;
  });
  
  // Severity boost — critical memories surface first
  if (memory.severity === 'critical') score += 5;
  if (memory.severity === 'warning') score += 2;
  
  return score;
}

// ── Recall Memories (Internal Helper) ───────────────────────────────────────────
// Internal function used by both reflect() and fallback paths
async function recallMemoriesInternal(queryContext) {
  try {
    const { files = [], functions = [] } = queryContext;
    
    return memoryCache
      .map(m => ({ memory: m, score: scoreMemoryRelevance(m, files, functions) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(item => item.memory);
  } catch (err) {
    console.warn('[HINDSIGHT] recallMemoriesInternal failed:', err.message);
    return [];
  }
}

// ── Legacy Recall Memories (for backward compatibility) ───────────────────────
// Kept for backward compatibility but should migrate to reflect()
async function recallMemories(queryContext) {
  const reflection = await reflectOnPR(queryContext);
  return reflection.basedOn.memories || [];
}

// ── Get All Memories (dashboard) ──────────────────────────────────────────────
async function getAllMemories() {
  try {
    // If cache is empty, try to load from file first, then from API
    if (memoryCache.length === 0) {
      const loaded = loadMemoriesFromFile();
      if (loaded) {
        return memoryCache;
      }
      
      console.log('[HINDSIGHT] Cache empty, fetching from API...');
      const response = await hindsightAPI.get(
        `/v1/default/banks/${BANK_ID}/memories/list`
      );

      const items = response.data.items || [];
      console.log(`[HINDSIGHT] ✓ Fetched ${items.length} memories from API`);
      
      // Parse the content and populate cache
      if (items && Array.isArray(items)) {
        memoryCache = items.map(item => {
          // Try to parse structured content
          const content = item.content || '';
          const parsed = parseMemoryContent(content);
          return { id: item.id, ...parsed };
        });
      }
    }

    return memoryCache;

  } catch (err) {
    console.warn('[HINDSIGHT] getAllMemories failed, returning cache:', err.message);
    console.error('[HINDSIGHT] Full error:', JSON.stringify(err.response?.data, null, 2));
    console.error('[HINDSIGHT] Status:', err.response?.status);
    console.error('[HINDSIGHT] URL attempted:', err.config?.url);
    return memoryCache;
  }
}

// ── Helper: Parse memory content from text format ─────────────────────────────
function parseMemoryContent(content) {
  const lines = content.split('\n');
  const memory = {};
  
  lines.forEach(line => {
    if (line.includes('TITLE:')) memory.title = line.replace('TITLE:', '').trim();
    if (line.includes('TYPE:')) memory.type = line.replace('TYPE:', '').trim();
    if (line.includes('SEVERITY:')) memory.severity = line.replace('SEVERITY:', '').trim();
    if (line.includes('FILES:')) memory.files = line.replace('FILES:', '').trim().split(',').map(f => f.trim()).filter(Boolean);
    if (line.includes('FUNCTIONS:')) memory.functions = line.replace('FUNCTIONS:', '').trim().split(',').map(f => f.trim()).filter(Boolean);
    if (line.includes('DESCRIPTION:')) memory.description = line.replace('DESCRIPTION:', '').trim();
    if (line.includes('RESOLUTION:')) memory.resolution = line.replace('RESOLUTION:', '').trim();
    if (line.includes('DATE:')) memory.date = line.replace('DATE:', '').trim();
  });
  
  return memory;
}

module.exports = { 
  storeMemory, 
  recallMemories, 
  reflectOnPR,      // NEW: Agentic reflection API
  getAllMemories, 
  loadMemoriesFromFile 
};

// ── TEST CONNECTION ───────────────────────────────────────────────────────────
if (require.main === module) {
  async function testConnection() {
    try {
      console.log('[TEST] Checking Hindsight API connection...');
      const res = await hindsightAPI.get(`/v1/default/banks/${BANK_ID}/memories/list`);
      console.log('[TEST] Connection successful. Items:', res.data.items?.length);
    } catch (err) {
      console.error('[TEST] Failed:', err.response?.status, JSON.stringify(err.response?.data, null, 2));
    }
  }
  testConnection();
}