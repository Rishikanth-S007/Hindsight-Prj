#!/usr/bin/env node
// Hindsight helper commands.
//   npm run hindsight:check       connect, report the bank and how many memories parse
//   npm run hindsight:bootstrap   create the bank if it does not exist (never touches an existing one)
//   npm run hindsight:bootstrap -- --seed-sample --yes
//                                 also retain the 12 FICTIONAL sample memories (marked SAMPLE)
//   npm run hindsight:sync        copy the bank's memories into data/memories.json
//
// Nothing here runs unless HINDSIGHT_API_KEY and HINDSIGHT_BANK_ID are set.

const { config } = require('../src/config');
const hc = require('../src/hindsightClient');
const { sampleMemories } = require('../src/sampleMemories');

const out = (m) => console.log(m);

async function check() {
  const bank = await hc.ensureBank({ create: false });
  if (!bank.ok) {
    out(bank.reason === 'bank-missing' ? `Bank "${config.hindsight.bankId}" does not exist. Run: npm run hindsight:bootstrap` : `Could not reach the bank: ${bank.reason}`);
    return 1;
  }
  const r = await hc.bankStats();
  if (!r.ok) {
    out(`Bank exists, but listing it failed: ${r.reason}`);
    return 1;
  }
  out(`Connected to bank "${config.hindsight.bankId}" at ${config.hindsight.baseUrl}`);
  out(`The bank holds ${r.facts} extracted facts${r.truncated ? ' (list truncated at 2000)' : ''}.`);
  out('Hindsight keeps facts it extracts, not the text we send, so memories are read from data/memories.json. The bank is used for reflection only.');
  return 0;
}

async function bootstrap(args) {
  const bank = await hc.ensureBank({ create: true });
  if (!bank.ok) {
    out(`Could not create or reach the bank: ${bank.reason}`);
    return 1;
  }
  out(bank.created ? `Created bank "${config.hindsight.bankId}".` : `Bank "${config.hindsight.bankId}" already exists; left unchanged.`);

  if (args.includes('--seed-sample')) {
    if (!args.includes('--yes')) {
      out('--seed-sample retains 12 FICTIONAL memories into this bank. They are marked SAMPLE, but they will sit beside real ones.');
      out('Re-run with --seed-sample --yes if you want that.');
      return 1;
    }
    const existing = await hc.bankStats();
    if (existing.ok && existing.facts > 0) {
      out(`The bank already holds ${existing.facts} facts; not seeding.`);
      return 1;
    }
    let stored = 0;
    for (const m of sampleMemories) {
      const res = await hc.storeMemory({ ...m, sample: true });
      if (res.stored === 'hindsight') stored++;
    }
    out(`Retained ${stored} of ${sampleMemories.length} sample memories.`);
    return stored === sampleMemories.length ? 0 : 1;
  }
  return 0;
}

// Sends every real memory in data/memories.json to Hindsight. Each goes in under its own id, so
// running this again replaces the earlier facts for that memory instead of adding a copy.
async function sync() {
  const bank = await hc.ensureBank({ create: false });
  if (!bank.ok) {
    out(bank.reason === 'bank-missing' ? `Bank "${config.hindsight.bankId}" does not exist. Run: npm run hindsight:bootstrap` : `Could not reach the bank: ${bank.reason}`);
    return 1;
  }
  const all = await hc.getAllMemories();
  const real = all.filter((m) => !m.sample);
  if (real.length === 0) {
    out('There are no real memories in data/memories.json to send (sample memories are never sent by sync).');
    return 1;
  }
  let sent = 0;
  for (const m of real) {
    if (await hc.retainMemory(m)) sent++;
    else out(`Could not send "${m.title}".`);
  }
  out(`Sent ${sent} of ${real.length} memories to Hindsight.`);
  return sent === real.length ? 0 : 1;
}

(async () => {
  const [cmd, ...args] = process.argv.slice(2);
  if (!config.hindsight.configured) {
    out('Hindsight is not configured: set HINDSIGHT_API_KEY and HINDSIGHT_BANK_ID in .env. Nothing was contacted.');
    process.exit(1);
  }
  const run = { check, bootstrap, sync }[cmd];
  if (!run) {
    out('Usage: node scripts/hindsight.js check | bootstrap [--seed-sample --yes] | sync');
    process.exit(2);
  }
  process.exit(await run(args));
})();
