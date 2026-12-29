// Shadow Architect - Express app (no listen() here, so tests can import it)

const express = require('express');
const { config } = require('./config');
const hindsightClient = require('./hindsightClient');
const reviewStore = require('./reviewStore');
const { buildStatus } = require('./status');
const { getReflectStatus } = require('./reflect');
const { createCoalescingQueue } = require('./queue');
const {
  verifySignature,
  parsePullRequest,
  isRepoAllowed,
  createDeliveryTracker,
  HANDLED_ACTIONS,
} = require('./webhook');

const WEBHOOK_BODY_LIMIT = '1mb';

function createApp(deps = {}) {
  const cfg = deps.config || config;
  const processPR = deps.processPR || ((payload) => require('./agentCore').processPR(payload));
  const deliveries = deps.deliveries || createDeliveryTracker();
  const queue =
    deps.queue ||
    createCoalescingQueue({
      concurrency: cfg.webhook.concurrency,
      run: async (payload, meta) => {
        try {
          await processPR(payload);
        } catch (err) {
          // Allow GitHub to redeliver a delivery that failed.
          if (meta && meta.deliveryId) deliveries.forget(meta.deliveryId);
          throw err;
        }
      },
      onError: (err) => console.error('[SERVER] Error processing PR:', err.message),
    });

  const app = express();
  app.disable('x-powered-by');
  app.locals.queue = queue;
  app.locals.deliveries = deliveries;

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  function webhookHandler(req, res) {
    const secret = cfg.github.webhookSecret;
    if (!secret) {
      console.error('[SERVER] GITHUB_WEBHOOK_SECRET not configured; rejecting webhook');
      return res.status(401).json({ error: 'Webhook secret not configured' });
    }

    const rawBody = req.body;
    if (!Buffer.isBuffer(rawBody)) {
      return res.status(415).json({ error: 'Content-Type must be application/json' });
    }
    if (!verifySignature(secret, rawBody, req.headers['x-hub-signature-256'])) {
      console.log('[SERVER] Invalid webhook signature');
      return res.status(401).json({ error: 'Invalid signature' });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf-8'));
    } catch (e) {
      return res.status(400).json({ error: 'Invalid JSON' });
    }

    const event = req.headers['x-github-event'];
    if (event === 'ping') return res.status(200).json({ message: 'pong' });
    if (event !== 'pull_request') return res.status(200).json({ message: 'Ignored: not a pull_request event' });
    if (!HANDLED_ACTIONS.has(payload.action)) {
      return res.status(200).json({ message: `Ignored: pull_request action "${payload.action}"` });
    }

    const pr = parsePullRequest(payload);
    if (!pr) return res.status(400).json({ error: 'Malformed pull_request payload' });

    if (!isRepoAllowed(cfg, pr.owner, pr.repo)) {
      console.log(`[SERVER] Ignoring ${pr.owner}/${pr.repo}: not the configured repository`);
      return res.status(200).json({ message: 'Ignored: repository not allowed' });
    }

    const deliveryId = req.headers['x-github-delivery'];
    if (deliveryId) {
      if (deliveries.has(deliveryId)) {
        return res.status(200).json({ message: 'Ignored: duplicate delivery' });
      }
      deliveries.add(deliveryId);
    }

    const state = queue.push(`${pr.owner}/${pr.repo}#${pr.number}`, payload, { deliveryId });
    return res.status(202).json({ message: 'Accepted', queue: state });
  }

  // Raw body is needed to verify the GitHub signature.
  app.post('/webhook', express.raw({ type: 'application/json', limit: WEBHOOK_BODY_LIMIT }), webhookHandler);
  app.use(express.json());
  app.use(express.static(cfg.paths.publicDir));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Booleans and non-secret values only.
  app.get('/api/status', (req, res) => {
    res.json(buildStatus(cfg, hindsightClient.getStatus(), new Date(), getReflectStatus(), require('./llmClient').getStatus()));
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

  // Body-parser and other errors: JSON, no stack traces.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'Bad request' });
    console.error('[SERVER] Unhandled error:', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
