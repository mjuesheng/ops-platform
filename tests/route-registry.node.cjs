'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isStrictPipelineRoute } = require('../Service/api_server/route-registry');

test('strict pipeline route matcher normalizes trailing slashes', () => {
  assert.equal(isStrictPipelineRoute('/api/pipelines/sync-builds-batch/'), true);
  assert.equal(isStrictPipelineRoute('/api/pipelines/sync-builds-progress'), true);
  assert.equal(isStrictPipelineRoute('/api/pipelines/42/spec-results/'), true);
  assert.equal(isStrictPipelineRoute('/api/pipelines/42/builds'), false);
});
