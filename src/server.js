// Shadow Architect - entry point
// Starts the HTTP server, prints an honest startup report, shuts down cleanly.

const { config } = require('./config');
const { createApp } = require('./app');
const hindsightClient = require('./hindsightClient');
const { describeStartup } = require('./status');
const { getReflectStatus } = require('./reflect');

const SHUTDOWN_GRACE_MS = 8000;

async function start() {
  const app = createApp();

  const server = app.listen(config.port, async () => {
    console.log(`[SERVER] Shadow Architect listening on http://localhost:${config.port}`);
    console.log(`[SERVER] Webhook: POST http://localhost:${config.port}/webhook`);
    console.log(`[SERVER] Status:  GET  http://localhost:${config.port}/api/status`);

    // The report below states what actually happened, including failures.
    try {
      await hindsightClient.getAllMemories();
    } catch (err) {
      console.warn('[STARTUP] ! Memory load threw:', err.message);
    }
    describeStartup(config, hindsightClient.getStatus(), getReflectStatus(), require('./llmClient').getStatus()).forEach((l) => console.log(l));
  });

  server.on('error', (err) => {
    console.error(`[SERVER] Could not start on port ${config.port}: ${err.message}`);
    process.exit(1);
  });

  // Stop accepting requests, let in-flight PR reviews finish (bounded), then exit.
  let closing = false;
  async function shutdown(signal) {
    if (closing) return;
    closing = true;
    console.log(`[SERVER] ${signal} received, shutting down`);
    const timer = setTimeout(() => {
      console.warn('[SERVER] Grace period over, exiting with reviews still running');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    timer.unref();
    server.close();
    await app.locals.queue.idle();
    process.exit(0);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

if (require.main === module) start();

module.exports = { start };
