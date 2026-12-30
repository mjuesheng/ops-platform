'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isWorkerProcess, shouldRunScheduler } = require('../Service/worker/process-role');

test('API 默认保留内嵌调度器', () => {
  assert.equal(isWorkerProcess({}), false);
  assert.equal(shouldRunScheduler({}), true);
});

test('API external 模式交给独立 worker', () => {
  assert.equal(shouldRunScheduler({ OPS_SCHEDULER_MODE: 'external' }), false);
});

test('worker 角色拥有调度器', () => {
  const env = { OPS_PROCESS_ROLE: 'worker', OPS_SCHEDULER_MODE: 'external' };
  assert.equal(isWorkerProcess(env), true);
  assert.equal(shouldRunScheduler(env), true);
});

test('全局禁用开关优先于 worker 角色', () => {
  assert.equal(shouldRunScheduler({ OPS_PROCESS_ROLE: 'worker', OPS_DISABLE_SCHEDULER: '1' }), false);
});
