// Shadow Architect - Seed Script
// Pre-loads synthetic memories into Hindsight
// Run with: node src/seed.js

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const hindsightClient = require('./hindsightClient');

// ============================================================================
// 12 SYNTHETIC MEMORIES - Engineering-grade incidents and decisions
// ============================================================================

const memories = [
  // 1. JWT Token Expiry Leak
  {
    type: 'incident',
    severity: 'critical',
    title: 'JWT token expiry removal caused memory leak — Incident #41',
    files: ['src/auth/session.js', 'src/middleware/auth.js'],
    functions: ['createToken', 'signToken', 'generateSession'],
    description:
      'In Feb 2024, removing the expiresIn option from jwt.sign() caused tokens to accumulate indefinitely in Redis. Memory grew at 2GB/hour. Production was down for 4 hours.',
    resolution:
      'Always include expiresIn. Use refresh token pattern (see PR #88) to fix login timeout issues instead of removing expiry.',
    date: '2024-02-15',
    tags: ['jwt', 'auth', 'memory-leak', 'production-incident'],
  },

  // 2. Payment Retry Cap
  {
    type: 'hotfix',
    severity: 'warning',
    title: 'Payment retry MAX_RETRIES capped at 3 by Stripe requirement',
    files: ['src/payments/retry.js', 'src/services/paymentService.js'],
    functions: ['retryPayment', 'processPayment', 'handlePaymentError'],
    description:
      'Nov 2023: Stripe flagged our account for duplicate charge attempts during retries. We were retrying up to 15 times. Stripe threatened account suspension.',
    resolution:
      'MAX_RETRIES must stay at 3 or below. Use exponential backoff instead of increasing retries. Contact Stripe support for persistent failures.',
    date: '2023-11-10',
    tags: ['payments', 'stripe', 'retry', 'deliberate-limit'],
  },

  // 3. Monolith Split Abandoned
  {
    type: 'arch_decision',
    severity: 'warning',
    title: 'Monolith split abandoned after database coupling discovered',
    files: ['src/services/', 'src/models/'],
    functions: ['getUserOrders', 'syncUserData', 'fetchUserProfile'],
    description:
      'Q3 2023: Attempted to split user service into microservice. Discovered 47 direct database joins between user and order tables. Rollback took 2 weeks.',
    resolution:
      'Any service split must first go through the data decoupling RFC (docs/rfcs/service-split.md). Do not split services without completing that checklist.',
    date: '2023-08-20',
    tags: ['architecture', 'microservices', 'database', 'coupling'],
  },

  // 4. Float Arithmetic Legacy
  {
    type: 'wont_fix',
    severity: 'info',
    title: 'Legacy order calculation uses float arithmetic intentionally',
    files: ['src/orders/calculator.js', 'src/billing/invoiceGenerator.js'],
    functions: ['calculateTotal', 'applyDiscount', 'computeTax'],
    description:
      'The float arithmetic in order calculation looks wrong but matches our accounting system exactly. Switching to Decimal.js would break reconciliation with 4 years of historical invoices.',
    resolution:
      'Do NOT refactor to Decimal.js or BigDecimal. This is a known limitation documented in docs/decisions/float-arithmetic.md. Discuss with finance team first.',
    date: '2023-06-01',
    tags: ['billing', 'deliberate-debt', 'accounting', 'do-not-change'],
  },

  // 5. N+1 Query Dashboard
  {
    type: 'incident',
    severity: 'critical',
    title: 'N+1 query in user dashboard caused DB overload — Incident #67',
    files: ['src/dashboard/userDashboard.js', 'src/api/dashboardController.js'],
    functions: ['getDashboardData', 'fetchUserStats', 'loadDashboard'],
    description:
      'March 2024: Added a loop inside getDashboardData that called getUserOrders() per user. With 10k concurrent users, this fired 10k DB queries/second. DB CPU hit 100%. Site down 90 minutes.',
    resolution:
      'Always use batch queries or JOIN when fetching related data in dashboard routes. Use DataLoader pattern or include relations in the original query.',
    date: '2024-03-22',
    tags: ['performance', 'database', 'n+1', 'production-incident'],
  },

  // 6. Email Queue BullMQ
  {
    type: 'hotfix',
    severity: 'warning',
    title: 'Email queue uses BullMQ not the native emailService directly',
    files: ['src/notifications/emailService.js', 'src/workers/emailWorker.js'],
    functions: ['sendEmail', 'sendWelcomeEmail', 'sendPasswordReset'],
    description:
      'April 2024: Direct calls to sendEmail() in request handlers caused timeouts when SendGrid was slow (>5s). Moved all email to BullMQ queue. Calling sendEmail() directly again will cause request timeouts.',
    resolution:
      'Always use emailQueue.add() not sendEmail() directly in request handlers. Only the emailWorker should call sendEmail().',
    date: '2024-04-05',
    tags: ['email', 'queue', 'sendgrid', 'timeout'],
  },

  // 7. Rate Limiting Removed - DDoS
  {
    type: 'incident',
    severity: 'critical',
    title: 'Rate limiter removed causing DDoS vulnerability — Incident #82',
    files: ['src/middleware/rateLimit.js', 'src/api/routes.js'],
    functions: ['applyRateLimit', 'checkRateLimit', 'initializeRedisLimiter'],
    description:
      'May 2024: Developer removed rate limiting middleware thinking it was causing performance issues. Resulted in 2 hours of DDoS attacks from malicious actors. Database connection pool exhausted.',
    resolution:
      'NEVER remove rate limiting. If there are performance concerns, optimize the limiter logic or use a distributed cache. Rate limiting is critical security infrastructure.',
    date: '2024-05-10',
    tags: ['security', 'ddos', 'rate-limiting', 'production-incident'],
  },

  // 8. S3 Bucket Permissions
  {
    type: 'incident',
    severity: 'critical',
    title: 'S3 bucket permissions misconfigured — staging config copied to prod',
    files: ['src/services/s3Service.js', 'terraform/s3.tf'],
    functions: ['uploadFile', 'listBucketContents', 'configureBucketPolicy'],
    description:
      'July 2023: Staging environment had permissive S3 bucket policies for development. This configuration was accidentally copied to production bucket. Public-readable user data was exposed.',
    resolution:
      'Use different terraform workspaces for prod/staging. Add bucket policy validations in CI/CD. Never use permissive policies in production.',
    date: '2023-07-15',
    tags: ['security', 'aws', 's3', 'config-management'],
  },

  // 9. WebSocket Connection Leak
  {
    type: 'incident',
    severity: 'critical',
    title: 'WebSocket connections not closed on client disconnect — Incident #91',
    files: ['src/websocket/socketManager.js', 'src/realtime/connectionHandler.js'],
    functions: ['handleConnection', 'onDisconnect', 'closeConnection'],
    description:
      'August 2024: WebSocket connections were not properly cleaned up on client disconnect. Over time, thousands of zombie connections accumulated. Server ran out of file descriptors.',
    resolution:
      'Always listen to disconnect/close events. Clean up all resources. Use connection pooling limits. Monitor active connections in production.',
    date: '2024-08-20',
    tags: ['websocket', 'memory-leak', 'resource-management', 'real-time'],
  },

  // 10. Cron Job Double Fire
  {
    type: 'hotfix',
    severity: 'warning',
    title: 'Cron job executing twice on multi-instance deploy — Incident #73',
    files: ['src/jobs/cronScheduler.js', 'src/services/jobQueue.js'],
    functions: ['scheduleDailyJob', 'processJob', 'acquireLock'],
    description:
      'June 2024: After deploying to multiple instances without distributed locking, daily cron jobs executed twice. This doubled email sends and overcounted analytics.',
    resolution:
      'Use distributed lock (Redis or database) before executing critical jobs. Only one instance should acquire the lock. Document this requirement.',
    date: '2024-06-05',
    tags: ['cron', 'distributed-systems', 'locking', 'multi-instance'],
  },

  // 11. Search Index Blocking Main Thread
  {
    type: 'incident',
    severity: 'critical',
    title: 'Search index rebuild blocking main thread — Incident #88',
    files: ['src/search/indexManager.js', 'src/services/elasticsearchService.js'],
    functions: ['rebuildIndex', 'updateSearchIndex', 'initializeIndex'],
    description:
      'September 2024: Search index rebuild was running synchronously on request handler thread. Caused 30-second API timeouts affecting all users.',
    resolution:
      'Move heavy operations to background workers. Use job queues (Bull, Celery, etc). Never block request threads with long-running tasks.',
    date: '2024-09-12',
    tags: ['performance', 'blocking', 'search', 'async-operations'],
  },

  // 12. Redis Cache Invalidation Bug
  {
    type: 'hotfix',
    severity: 'warning',
    title: 'Redis cache invalidation bug causing stale data — Incident #79',
    files: ['src/cache/redisManager.js', 'src/models/User.js', 'src/models/Order.js'],
    functions: ['invalidateCache', 'updateUser', 'createOrder', 'getCachedUser'],
    description:
      'April 2024: Cache invalidation pattern was incomplete. When updating a user, order cache was not invalidated. Users saw stale order data for 24 hours.',
    resolution:
      'Document all cache keys and their dependencies. Use cache tagging or careful key naming. Add automated tests for cache invalidation logic.',
    date: '2024-04-18',
    tags: ['cache', 'redis', 'data-consistency', 'bug'],
  },
];

// ============================================================================
// SEED FUNCTION
// ============================================================================

async function seed() {
  console.log('[SEED] Starting memory seeding...');
  console.log(`[SEED] Will seed ${memories.length} memories`);

  let successCount = 0;
  let failCount = 0;

  for (const memory of memories) {
    try {
      await hindsightClient.storeMemory(memory);
      successCount++;
    } catch (err) {
      console.error(`[SEED] Failed to store memory: ${memory.title}`, err.message);
      failCount++;
    }
  }

  console.log(
    `\n[SEED] ✓ Seeded ${successCount} memories successfully!${failCount > 0 ? ` (${failCount} failed)` : ''}`
  );
  
  // Also save to local file for quick startup loading
  const memoriesFile = path.join(__dirname, '../data/memories.json');
  const dataDir = path.dirname(memoriesFile);
  
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  
  fs.writeFileSync(memoriesFile, JSON.stringify(memories, null, 2));
  console.log(`[SEED] Saved ${memories.length} memories to ${memoriesFile}`);
  
  console.log('[SEED] Done. Memories are now available for PR analysis.');

  process.exit(successCount > 0 ? 0 : 1);
}

// Run seed if this file is executed directly
seed().catch(err => {
  console.error('[SEED] Fatal error:', err);
  process.exit(1);
});
