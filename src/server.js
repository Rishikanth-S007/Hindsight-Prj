// Shadow Architect - entry point
// Starts the HTTP server and prints an honest startup report.

const { config } = require('./config');
const { createApp } = require('./app');
const hindsightClient = require('./hindsightClient');
const { describeStartup } = require('./status');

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
    describeStartup(config, hindsightClient.getStatus()).forEach((l) => console.log(l));
  });

  server.on('error', (err) => {
    console.error(`[SERVER] Could not start on port ${config.port}: ${err.message}`);
    process.exit(1);
  });

  return server;
}

if (require.main === module) start();

module.exports = { start };
