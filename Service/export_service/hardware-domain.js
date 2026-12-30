'use strict';

/**
 * 硬件环境领域模型。
 *
 * hardware_db 和硬件信息平台的字段差异集中在这里处理，业务模块只接收
 * envKey、envType、product、version 等稳定字段。
 */

const ARCH_MAP = { X86: 'x86_64', ARM: 'arm', C86: 'c86' };
const GROUP_MAP = {
  DFX_STABILITY: '稳定性',
  DFX_PERFORMANCE: '性能',
  DFX_RELIABILITY: '可靠性',
  DFX_LARGE_CLUSTER: '大集群',
  AUTOMATION: '自动化',
  PLATFORM: '计算&平台',
  DFX_SCC: '兼容性',
};

function normalizeProduct(value) {
  const normalized = value === null || value === undefined ? '' : String(value).trim().toLowerCase();
  return normalized || 'hci';
}

function mapArch(value) {
  if (!value) return null;
  return ARCH_MAP[value] || String(value).toLowerCase();
}

function mapStatus(value) {
  if (!value) return null;
  return ({ ACTIVE: 'busy', RELEASED: 'idle', ERROR: 'warning' })[value]
    || String(value).toLowerCase();
}

function mapGroupInfo(value) {
  return GROUP_MAP[value] || value || '';
}

function buildUserInfo(record) {
  return record.username || record.user_name
    ? `${record.user_name || ''}${record.username || ''}`
    : '';
}

function toEnvironmentRecord(record, { envKey, sourceProduct } = {}) {
  const product = normalizeProduct(record.env_type);
  const displayName = record.cluster_ip || record.manage_ip || record.env_name || `单节点 #${record.id}`;
  return {
    envKey,
    envType: record.env_scale === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
    clusterIp: record.cluster_ip || null,
    envId: record.id,
    manageIp: record.manage_ip || null,
    displayName,
    envName: record.env_name || null,
    sourceProduct: sourceProduct === undefined ? (record.env_type ? String(record.env_type).trim().toLowerCase() : null) : sourceProduct,
    product,
    version: record.version,
    arch: mapArch(record.arch),
    node_count: record.node_count,
    status: mapStatus(record.status),
    rawStatus: record.status,
    purpose: record.purpose,
    group_info: record.resource_group,
    user_info: buildUserInfo(record),
  };
}

function toBatchRecord(record, { envKey, sourceProduct } = {}) {
  const item = toEnvironmentRecord(record, { envKey, sourceProduct });
  return {
    envKey: item.envKey,
    envType: item.envType,
    clusterIp: item.clusterIp,
    envId: item.envId,
    manageIp: item.manageIp,
    displayName: item.displayName,
    sourceProduct: item.sourceProduct,
    product: item.product,
    node_count: item.node_count,
    version: item.version,
  };
}

module.exports = {
  ARCH_MAP,
  GROUP_MAP,
  normalizeProduct,
  mapArch,
  mapStatus,
  mapGroupInfo,
  buildUserInfo,
  toEnvironmentRecord,
  toBatchRecord,
};
