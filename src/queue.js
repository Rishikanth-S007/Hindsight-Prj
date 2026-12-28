// Shadow Architect - bounded work queue that coalesces by key
//
// - At most `concurrency` jobs run at once (protects the Groq and GitHub rate limits).
// - Pushing a key that is already waiting replaces its payload: the newest wins.
// - Pushing a key that is running queues exactly one follow-up run after it ends,
//   so a burst of pushes to one PR costs one review, not one per push.

function createCoalescingQueue({ concurrency = 2, run, onError = () => {} }) {
  const waiting = new Map(); // key -> { payload, meta }
  const running = new Set();
  let idleResolvers = [];

  function settleIdle() {
    if (waiting.size === 0 && running.size === 0) {
      idleResolvers.forEach((resolve) => resolve());
      idleResolvers = [];
    }
  }

  function pump() {
    while (running.size < concurrency) {
      const key = [...waiting.keys()].find((k) => !running.has(k));
      if (key === undefined) break;
      const item = waiting.get(key);
      waiting.delete(key);
      running.add(key);
      Promise.resolve()
        .then(() => run(item.payload, item.meta))
        .catch((err) => onError(err, item))
        .finally(() => {
          running.delete(key);
          pump();
        });
    }
    settleIdle();
  }

  return {
    push(key, payload, meta) {
      const state = waiting.has(key) || running.has(key) ? 'coalesced' : 'queued';
      waiting.set(key, { payload, meta });
      pump();
      return state;
    },
    idle() {
      if (waiting.size === 0 && running.size === 0) return Promise.resolve();
      return new Promise((resolve) => idleResolvers.push(resolve));
    },
    size: () => waiting.size + running.size,
  };
}

module.exports = { createCoalescingQueue };
