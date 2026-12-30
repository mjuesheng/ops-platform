'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../Service/export_service/hardware-domain');

test('hardware environment records expose one stable domain shape', () => {
  const item = domain.toEnvironmentRecord({
    id: 12,
    env_scale: 'SINGLE',
    cluster_ip: null,
    manage_ip: '10.0.0.12',
    env_name: '单节点环境',
    env_type: 'HCI',
    version: '6.12.0',
    arch: 'X86',
    status: 'ACTIVE',
    resource_group: 'DFX_STABILITY',
    user_name: '张三',
    username: '1001',
  }, { envKey: 'single-12' });

  assert.deepEqual(item, {
    envKey: 'single-12',
    envType: 'SINGLE',
    clusterIp: null,
    envId: 12,
    manageIp: '10.0.0.12',
    displayName: '10.0.0.12',
    envName: '单节点环境',
    sourceProduct: 'hci',
    product: 'hci',
    version: '6.12.0',
    arch: 'x86_64',
    node_count: undefined,
    status: 'busy',
    rawStatus: 'ACTIVE',
    purpose: undefined,
    group_info: 'DFX_STABILITY',
    user_info: '张三1001',
  });
});

test('batch records preserve source product overrides', () => {
  const item = domain.toBatchRecord({ id: 4, env_type: '', env_scale: 'CLUSTER', cluster_ip: '10.0.0.4' }, {
    envKey: 'cluster-10.0.0.4',
    sourceProduct: null,
  });
  assert.equal(item.envKey, 'cluster-10.0.0.4');
  assert.equal(item.envType, 'CLUSTER');
  assert.equal(item.product, 'hci');
  assert.equal(item.sourceProduct, null);
});

test('hardware enum mappings stay centralized', () => {
  assert.equal(domain.mapArch('ARM'), 'arm');
  assert.equal(domain.mapStatus('RELEASED'), 'idle');
  assert.equal(domain.mapGroupInfo('DFX_SCC'), '兼容性');
});
