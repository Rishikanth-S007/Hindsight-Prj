// Shadow Architect - Express app (no listen() here, so tests can import it)

const express = require('express');
const crypto = require('crypto');
const { config } = require('./config');
const hindsightClient = require('./hindsightClient');
const reviewStore = require('./reviewStore');
const { buildStatus } = require('./status');

function createApp(deps = {}) {
  const cfg = deps.config || config;
  const processPR = deps.processPR || ((payload) => require('./agentCore').processPR(payload));
  const app = express();

  async function webhookHandler(req, res) {
    try {
      const signature = req.headers['x-hub-signature-256'];
      const event = req.headers['x-github-event'];
      const rawBody = req.body;

      const secret = cfg.github.webhookSecret;
      if (!secret) {
        console.error('[SERVER] GITHUB_WEBHOOK_SECRET not configured');
        return res.status(401).json({ error: 'Webhook secret not configured' });
      }

      const hash = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      if (signature !== hash) {
        console.log('[SERVER] Invalid webhook signature');
        return res.status(401).json({ error: 'Invalid signature' });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody.toString('utf-8'));
      } catch (e) {
        return res.status(400).json({ error: 'Invalid JSON' });
      }

      if (event !== 'pull_request') {
        return res.status(200).json({ message: 'Not a PR event' });
      }
      if (payload.action !== 'opened' && payload.action !== 'synchronize') {
        return res.status(200).json({ message: 'Not an opened or synchronize event' });
      }

      res.status(200).json({ message: 'Webhook received, processing asynchronously' });
      Promise.resolve(processPR(payload)).catch((err) => {
        console.error('[SERVER] Error processing PR:', err);
      });
    } catch (err) {
      console.error('[SERVER] Webhook handler error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  // Raw body is needed to verify the GitHub signature.
  app.post('/webhook', express.raw({ type: 'application/json' }), webhookHandler);
  app.use(express.json());
  app.use(express.static(cfg.paths.publicDir));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Booleans and non-secret values only.
  app.get('/api/status', (req, res) => {
    res.json(buildStatus(cfg, hindsightClient.getStatus()));
  });

  app.get('/api/memories', async (req, res) => {
    try {
      res.json((await hindsightClient.getAllMemories()) || []);
    } catch (err) {
      console.error('[SERVER] Error fetching memories:', err.message);
      res.status(500).json({ error: 'Failed to fetch memories' });
    }
  });

  app.get('/api/reviews', (req, res) => {
    res.json(reviewStore.getReviews());
  });

  return app;
}

module.exports = { createApp };
