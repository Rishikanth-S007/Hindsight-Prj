// Shadow Architect - Express app (no listen() here, so tests can import it)

const express = require('express');
const { config } = require('./config');
const hindsightClient = require('./hindsightClient');
const reviewStore = require('./reviewStore');
const { buildStatus } = require('./status');
const { getReflectStatus } = require('./reflect');
const candidateStore = require('./candidateStore');
const { addMemory, MemoryError } = require('./memoryService');
const { createAdminGuard } = require('./admin');
const { createCoalescingQueue } = require('./queue');
const {
  verifySignature,
  parsePullRequest,
  parseMergedPullRequest,
  isRepoAllowed,
  createDeliveryTracker,
  HANDLED_ACTIONS,
} = require('./webhook');

const WEBHOOK_BODY_LIMIT = '1mb';

function createApp(deps = {}) {
  const cfg = deps.config || config;
  const processPR = deps.processPR || ((payload) => require('./agentCore').processPR(payload));
  const processMerged = deps.processMerged || ((payload) => require('./learning').processMerged(payload));
  const deliveries = deps.deliveries || createDeliveryTracker();
  const queue =
    deps.queue ||
    createCoalescingQueue({
      concurrency: cfg.webhook.concurrency,
      run: async (payload, meta) => {
        try {
          await (payload.action === 'closed' ? processMerged(payload) : processPR(payload));
        } catch (err) {
          // Allow GitHub to redeliver a delivery that failed.
          if (meta && meta.deliveryId) deliveries.forget(meta.deliveryId);
          throw err;
        }
      },
      onError: (err) => console.error('[SERVER] Error processing pull request event:', err.message),
    });

  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', cfg.trustProxy);
  const requireAdmin = deps.adminGuard || createAdminGuard(() => cfg.adminToken);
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
    const merged = payload.action === 'closed';
    if (merged && !(payload.pull_request && payload.pull_request.merged === true)) {
      return res.status(200).json({ message: 'Ignored: pull request closed without merging' });
    }
    if (!merged && !HANDLED_ACTIONS.has(payload.action)) {
      return res.status(200).json({ message: `Ignored: pull_request action "${payload.action}"` });
    }

    // A merged pull request is read for lessons (reverts, hotfixes, incidents); any other handled
    // action is a review. They use separate queue keys so one never replaces the other.
    const pr = merged ? parseMergedPullRequest(payload) : parsePullRequest(payload);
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

    const state = queue.push(`${pr.owner}/${pr.repo}#${pr.number}${merged ? ':merged' : ''}`, payload, { deliveryId });
    return res.status(202).json({ message: 'Accepted', queue: state });
  }

  // Raw body is needed to verify the GitHub signature.
  app.post('/webhook', express.raw({ type: 'application/json', limit: WEBHOOK_BODY_LIMIT }), webhookHandler);
  app.use(express.json({ limit: '50kb' }));
  app.use(express.static(cfg.paths.publicDir));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Booleans and non-secret values only.
  app.get('/api/status', (req, res) => {
    res.json(buildStatus(cfg, hindsightClient.getStatus(), new Date(), getReflectStatus(), require('./llmClient').getStatus(), candidateStore.counts()));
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

  app.get('/api/candidates', (req, res) => {
    res.json(candidateStore.list());
  });

  const memoryErrorResponse = (res, err) => {
    if (err instanceof MemoryError) return res.status(err.status).json({ error: err.message, errors: err.errors });
    console.error('[SERVER] Memory write failed:', err.message);
    return res.status(500).json({ error: 'Could not save the memory.' });
  };

  // ── Writes: all need ADMIN_TOKEN ───────────────────────────────────────────
  app.post('/api/memories', requireAdmin, async (req, res) => {
    try {
      const { memory, stored } = await addMemory(req.body, { source: { kind: 'api' } });
      res.status(201).json({ memory, stored });
    } catch (err) {
      memoryErrorResponse(res, err);
    }
  });

  // Approve: the draft plus the reviewer's edits becomes a memory. Approving twice is a 409.
  app.post('/api/candidates/:id/approve', requireAdmin, async (req, res) => {
    const candidate = candidateStore.get(req.params.id);
    if (!candidate) return res.status(404).json({ error: 'No such candidate.' });
    if (candidate.status !== 'pending') return res.status(409).json({ error: `This candidate was already ${candidate.status}.` });
    const edits = req.body && typeof req.body.edits === 'object' && req.body.edits ? req.body.edits : {};
    try {
      const { memory, stored } = await addMemory({ ...candidate.draft, ...edits }, { source: { kind: 'candidate', repo: candidate.repo, prNumber: candidate.prNumber } });
      const decided = candidateStore.decide(candidate.id, 'approved', { memoryId: memory.id });
      if (!decided) return res.status(409).json({ error: 'This candidate was decided by someone else a moment ago.' });
      res.json({ candidate: decided, memory, stored });
    } catch (err) {
      memoryErrorResponse(res, err);
    }
  });

  app.post('/api/candidates/:id/reject', requireAdmin, (req, res) => {
    const candidate = candidateStore.get(req.params.id);
    if (!candidate) return res.status(404).json({ error: 'No such candidate.' });
    const reason = String((req.body && req.body.reason) || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const decided = candidateStore.decide(candidate.id, 'rejected', { decision: reason || null });
    if (!decided) return res.status(409).json({ error: `This candidate was already ${candidate.status}.` });
    res.json({ candidate: decided });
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
