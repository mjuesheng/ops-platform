'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createNonOverlappingRunner, createScheduler } = require('../Service/api_server/scheduler-runtime');

function dependencies() {
  return {
    ops: { checkScheduledTasks: async () => undefined },
    opsWatchdog: {
      createWatchdog: () => ({
        params: () => ({ scanIntervalMs: 60 * 60 * 1000 }),
        runOnce: async () => undefined,
      }),
    },
    reviewBatch: { reclaimStale: async () => undefined },
    db: {},
    cfg: {},
    logger: { cleanupOldLogs: () => undefined },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  };
}

test('scheduler remains disabled for test instances', () => {
  const scheduler = createScheduler({ ...dependencies(), disabled: true });
  assert.equal(scheduler.start(), false);
  assert.equal(scheduler.start(), false);
  scheduler.stop();
});

test('scheduled task runner skips overlap and resets after completion', async () => {
  let resolveFirst;
  let runCount = 0;
  const skipped = [];
  const runner = createNonOverlappingRunner(
    () => {
      runCount += 1;
      if (runCount === 1) return new Promise((resolve) => { resolveFirst = resolve; });
      return Promise.resolve('done');
    },
    { onSkip: () => skipped.push(true) },
  );
  const first = runner();
  assert.deepEqual(await runner(), { skipped: true });
  assert.equal(skipped.length, 1);
  resolveFirst('done');
  assert.deepEqual(await first, { skipped: false, value: 'done' });
  assert.deepEqual(await runner(), { skipped: false, value: 'done' });
});

test('scheduler owns its timers and can be stopped', () => {
  const scheduler = createScheduler({
    ...dependencies(),
    disabled: false,
    checkIntervalMs: 60 * 60 * 1000,
    logCleanupDelayMs: 60 * 60 * 1000,
  });
  assert.equal(scheduler.start(), true);
  assert.equal(scheduler.start(), false);
  scheduler.stop();
  assert.equal(scheduler.start(), true);
  scheduler.stop();
});
