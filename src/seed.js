// Shadow Architect - Seed Script
// Loads the FICTIONAL sample memories (see src/sampleMemories.js).
//
//   npm run seed
//
// Always writes data/memories.json. Also pushes to Hindsight, but only when
// Hindsight is configured (HINDSIGHT_API_KEY + HINDSIGHT_BANK_ID). Otherwise it
// stays local-only and says so.

const { config } = require('./config');
const hindsightClient = require('./hindsightClient');
const { sampleMemories } = require('./sampleMemories');
const { writeJsonAtomic } = require('./jsonFile');

async function seed() {
  console.log(`[SEED] ${sampleMemories.length} sample memories (fictional sample data)`);

  let pushed = 0;
  let failed = 0;
  if (config.hindsight.configured) {
    for (const memory of sampleMemories) {
      const result = await hindsightClient.storeMemory(memory);
      if (result && result.stored === 'hindsight') pushed++;
      else failed++;
    }
    console.log(`[SEED] Hindsight: ${pushed} stored, ${failed} failed`);
  } else {
    console.log('[SEED] Hindsight not configured: writing the local file only');
  }

  writeJsonAtomic(config.paths.memoriesFile, sampleMemories);
  console.log(`[SEED] Wrote ${sampleMemories.length} memories to ${config.paths.memoriesFile}`);
  return { pushed, failed };
}

if (require.main === module) {
  seed()
    .then(({ failed }) => process.exit(failed > 0 ? 1 : 0))
    .catch((err) => {
      console.error('[SEED] Fatal error:', err.message);
      process.exit(1);
    });
}

module.exports = { seed };
