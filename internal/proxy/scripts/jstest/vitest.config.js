import { defineConfig } from 'vitest/config';

// jsdom, not a real browser: these tests read stylesheets, computed styles and
// element attributes, which jsdom serves faithfully. A real-Chrome tier already
// exists for the things jsdom cannot answer for (layout, paint, renderer
// timing) and is deliberately kept out of the default suite — see AGENTS.md
// § Testing, Browser E2E loud-skip policy.
function workerCount() {
  const booked = Number(process.env.FLEET_RUN_CORES);
  if (booked > 0) return Math.max(1, Math.min(8, Math.floor(booked)));
  const asked = Number(process.env.AGNT_JS_WORKERS);
  if (asked > 0) return asked;
  return 1;
}

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['*.test.js'],
    restoreMocks: true,
    // Only a guard against a hang: tests await events, never the clock. The
    // board tests need 2-4 s each on a free runner, so vitest's 5 s default
    // failed correct tests on a loaded one.
    testTimeout: 20000,
    // Large jsdom fixtures can release closed realms between batches.
    execArgv: ['--expose-gc'],
    // One worker per booked core under fleet-run (FLEET_RUN_CORES). Outside
    // fleet-run (a focused run on the hub or a laptop) one worker, unless
    // AGNT_JS_WORKERS asks for more: a jsdom worker holding the bundles needs
    // roughly 400 MB, and the old fallback of up to 8 workers took a focused
    // three-file run on the hub to 1.2 GB. vitest's own default (host CPUs - 1)
    // ran a 32-core runner past its memory cap.
    maxWorkers: workerCount()
  }
});
