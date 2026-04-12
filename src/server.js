// Shadow Architect - Express Server
// Webhook receiver, memory API, dashboard host

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

// Module imports (will be populated as we build)
let agentCore; // Lazy-loaded after other modules

const app = express();
const PORT = process.env.PORT || 3000;

// Review persistence
const REVIEWS_FILE = path.join(__dirname, '../data/reviews.json');

function loadReviews() {
  try {
    if (fs.existsSync(REVIEWS_FILE)) {
      return JSON.parse(fs.readFileSync(REVIEWS_FILE, 'utf8'));
    }
  } catch (e) {
    console.warn('[SERVER] Could not load reviews from disk:', e.message);
  }
  return [];
}

function saveReview(review) {
  recentReviews.unshift(review);
  if (recentReviews.length > 20) recentReviews = recentReviews.slice(0, 20);
  try {
    // Ensure data directory exists
    const dir = path.dirname(REVIEWS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(REVIEWS_FILE, JSON.stringify(recentReviews, null, 2));
  } catch (e) {
    console.warn('[SERVER] Could not save review to disk:', e.message);
  }
}

// In-memory storage for recent reviews (loaded from disk on startup)
let recentReviews = loadReviews();

// ============================================================================
// MIDDLEWARE
// ============================================================================

// Raw body parser for webhook signature verification
app.post('/webhook', express.raw({ type: 'application/json' }), webhookHandler);

// JSON parser for all other routes
app.use(express.json());

// Static files for dashboard
app.use(express.static(path.join(__dirname, '../public')));

// ============================================================================
// ROUTES
// ============================================================================

// Health check
app.get('/health', (req, res) => {
  console.log('[SERVER] Health check');
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Webhook endpoint - receives GitHub PR events
async function webhookHandler(req, res) {
  try {
    const signature = req.headers['x-hub-signature-256'];
    const event = req.headers['x-github-event'];
    const rawBody = req.body;

    console.log(`[SERVER] Received webhook: event=${event}, signature=${signature ? 'present' : 'missing'}`);

    // Step 1: Verify webhook signature
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    if (!secret) {
      console.error('[SERVER] GITHUB_WEBHOOK_SECRET not configured');
      return res.status(401).json({ error: 'Webhook secret not configured' });
    }

    const hash = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    if (signature !== hash) {
      console.log('[SERVER] Invalid signature');
      return res.status(401).json({ error: 'Invalid signature' });
    }

    // Step 2: Parse JSON payload
    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf-8'));
    } catch (e) {
      console.error('[SERVER] Failed to parse webhook payload:', e.message);
      return res.status(400).json({ error: 'Invalid JSON' });
    }

    // Step 3: Only process PR events (opened or synchronize)
    if (event !== 'pull_request') {
      console.log(`[SERVER] Ignoring non-PR event: ${event}`);
      return res.status(200).json({ message: 'Not a PR event' });
    }

    if (payload.action !== 'opened' && payload.action !== 'synchronize') {
      console.log(`[SERVER] Ignoring PR action: ${payload.action}`);
      return res.status(200).json({ message: 'Not an opened or synchronize event' });
    }

    // Step 4: Immediately return 200 (GitHub times out after 10s)
    res.status(200).json({ message: 'Webhook received, processing asynchronously' });

    // Step 5: Process PR asynchronously (do NOT await - GitHub shouldn't wait)
    if (!agentCore) {
      agentCore = require('./agentCore');
    }
    agentCore.processPR(payload).catch(err => {
      console.error('[SERVER] Error processing PR:', err);
    });

  } catch (err) {
    console.error('[SERVER] Webhook handler error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
}

// Get all stored memories
app.get('/api/memories', async (req, res) => {
  try {
    console.log('[SERVER] GET /api/memories');
    const hindsightClient = require('./hindsightClient');
    const memories = await hindsightClient.getAllMemories();
    res.json(memories || []);
  } catch (err) {
    console.error('[SERVER] Error fetching memories:', err);
    res.status(500).json({ error: 'Failed to fetch memories' });
  }
});

// Get recent reviews
app.get('/api/reviews', (req, res) => {
  try {
    console.log('[SERVER] GET /api/reviews');
    res.json(recentReviews);
  } catch (err) {
    console.error('[SERVER] Error fetching reviews:', err);
    res.status(500).json({ error: 'Failed to fetch reviews' });
  }
});

// ============================================================================
// EXPORT FUNCTION TO ADD REVIEWS
// ============================================================================

// Called by agentCore to log a review
function addReview(review) {
  saveReview(review);
  console.log(`[SERVER] Review logged: PR #${review.prNumber}`);
}

// ============================================================================
// START SERVER
// ============================================================================

app.listen(PORT, async () => {
  console.log(`[SERVER] Shadow Architect listening on port ${PORT}`);
  console.log(`[SERVER] Dashboard: http://localhost:${PORT}`);
  console.log(`[SERVER] Webhook ready: POST http://localhost:${PORT}/webhook`);
  
  // Preload memories on startup
  try {
    const hindsightClient = require('./hindsightClient');
    console.log(`[SERVER] Preloading memories...`);
    // Try loading from file first
    hindsightClient.loadMemoriesFromFile();
    // Then get all memories (will use file or API)
    await hindsightClient.getAllMemories();
    console.log(`[SERVER] ✓ Memories preloaded`);
  } catch (err) {
    console.warn(`[SERVER] Could not preload memories:`, err.message);
  }
});

// Export for agentCore to use
module.exports = { addReview };
