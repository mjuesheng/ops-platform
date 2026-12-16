/**
 * HCI 集群自动注册流程
 * 对应 testclaw/.claude/skills/resource-helper/scripts/hci.py:HciRegister
 *
 * 流程：
 *   1. 收集集群信息（hci_collector.Cluster.collect）
 *   2. 查询是否已注册（按 cluster_ip 查 RESOURCE）
 *   3. 注册 NODE 资源（含全部服务端强制必填字段）
 *   4. 注册 RESOURCE 集群（关联 NODE）
 *   5. 注册 STORAGE（VS）资源
 *   6. 写入 resource_pool_mapping 表（cluster_ip ↔ resource_id）
 */

const logger = require('../../utils/logger');
const log = logger.createLogger('resource_pool');
const client = require('./client');
const { Cluster } = require('./hci_collector');

// SSH 密码后缀（与 hci.py 一致，写入 descriptor.ssh_password）
const SSH_PASSWORD_SUFFIX = 'sangfornetwork';

/**
 * 查询集群是否已注册
 * HCI 集群在远程资源池里 category=CLUSTER，descriptor 用 cluster_ip 字段（无 host/product 字段）
 * @param {string} clusterIp
 * @returns {Promise<Array>} 已注册的集群资源列表
 */
async function findExistingCluster(clusterIp) {
  return client.listResources({
    category: 'CLUSTER',
    'descriptor.cluster_ip': clusterIp
  });
}

/**
 * 构造 NODE 资源的 descriptor
 * 字段严格对应 hci.py:335-371，服务端强制校验
 */
function buildNodeDescriptor(node, clusterInfo) {
  return {
    host: node.ip,
    username: clusterInfo.user_name,
    password: clusterInfo.password,
    port: 443,
    protocol: 'https',
    ssh_username: 'root',
    ssh_password: `${clusterInfo.password}${SSH_PASSWORD_SUFFIX}`,
    ssh_port: 22,
    ip: node.ip,
    name: node.name,
    memory_size: node.memory_size,
    cpu_core: node.cpu_core,
    // NODE schema 可选字段（服务端强制校验，必须提供默认值）
    configurable_memory: 0.0,
    memory_rate: '0%',
    memory_rate_limit: '90%',
    cpu_rate: '0%',
    cpu_rate_limit: '90%',
    standalone: false,
    arbiter: false,
    is_virtual: clusterInfo.is_virtual,
    vm_name: '',
    host_cluster: '',
    host_cluster_username: '',
    host_cluster_password: '',
    usb_info: '',
    snapshot_name: '',
    config: '',
    is_controller: false,
    is_gpu: false,
    gpus: [],
    usb_devices: [],
    bond_flag: false,
    multi_mlx: false,
    multi_sfc: false
  };
}

/**
 * 构造 RESOURCE（集群）的 descriptor
 */
function buildClusterDescriptor(clusterInfo, version, registeredNodes, masterNodeId) {
  return {
    product: 'hci',
    cluster_ip: clusterInfo.cluster_ip,
    host: clusterInfo.cluster_ip,
    username: clusterInfo.user_name,
    password: clusterInfo.password,
    port: 443,
    protocol: 'https',
    ssh_username: 'root',
    ssh_password: `${clusterInfo.password}${SSH_PASSWORD_SUFFIX}`,
    ssh_port: 22,
    version: version,
    vxlan_interface: clusterInfo.vxlan_interface,
    manage_interface: clusterInfo.manage_interface,
    vs_interface: clusterInfo.vs_interface,
    gateway: clusterInfo.gateway,
    is_virtual: clusterInfo.is_virtual,
    serial_number: clusterInfo.serial_number,
    language: version.includes('EN') ? 'en' : 'zh',
    netmask: clusterInfo.netmask,
    master_node: masterNodeId,
    nodes: registeredNodes,
    vs: clusterInfo.vs
  };
}

/**
 * 构造 STORAGE（VS）的 descriptor
 */
function buildVsDescriptor(vs, clusterResourceId) {
  return {
    product: 'hci',
    name: vs.name || '',
    cluster: clusterResourceId,
    replica: vs.replica || 1,
    usage_rate: vs.usage_rate || '',
    type: 'vs',
    is_distribute: vs.is_distribute !== undefined ? vs.is_distribute : true,
    size: vs.size || 0
  };
}

/**
 * 注册 HCI 集群（含 NODE/STORAGE 关联资源）
 * @param {Object} descriptor - { cluster_ip, password, version?, overrides? }
 *   - overrides: 用户在模态中编辑过的字段，会覆盖 SSH 收集的 clusterInfo
 * @param {string} updater - 注册人
 * @param {Object} mapping - 映射表模块（避免循环依赖，由调用方注入）
 * @returns {Promise<Object>} { success, data, error, message }
 */
async function registerHci(descriptor, updater, mapping) {
  const result = { success: false, data: null, error: null, message: null };
  const clusterIp = descriptor.cluster_ip;
  const password = descriptor.password;
  const overrides = descriptor.overrides || null;

  if (!clusterIp || !password) {
    result.error = '未指定集群 IP 和密码';
    return result;
  }

  try {
    // 0. 幂等检查（先查远程是否已注册，已注册直接返回，避免无谓的 SSH 收集）
    // 注意：HCI 在远程资源池里 category=CLUSTER，descriptor 用 cluster_ip 字段
    log.info(`[HCI注册] 先查远程是否已注册: ${clusterIp}`);
    const existing = await findExistingCluster(clusterIp);
    if (existing && existing.length > 0) {
      result.success = true;
      result.data = { cluster_id: existing[0]._id, cluster_ip: clusterIp, existing: true };
      result.message = '资源已存在';
      if (mapping) {
        await mapping.upsert(clusterIp, existing[0]._id, 'hci', updater);
      }
      log.info(`[HCI注册] 集群已注册，跳过 SSH 收集: ${clusterIp}, _id=${existing[0]._id}`);
      return result;
    }

    // 1. SSH 收集集群信息（仅在未注册时进行）
    log.info(`[HCI注册] 开始收集集群信息: ${clusterIp}`);
    const cluster = new Cluster(clusterIp, password);
    const clusterInfo = await cluster.collect();

    // 2. 应用用户覆盖（仅覆盖允许编辑的字段）
    if (overrides && typeof overrides === 'object') {
      const editableKeys = ['version', 'cluster_ip', 'gateway', 'netmask', 'manage_interface',
        'vs_interface', 'vxlan_interface', 'is_virtual', 'serial_number', 'arch',
        'master_node', 'user_name', 'password', 'ssh_password', 'language', 'vs'];
      for (const k of editableKeys) {
        if (overrides[k] !== undefined && overrides[k] !== null && overrides[k] !== '') {
          clusterInfo[k] = overrides[k];
        }
      }
    }

    // 3. 二次幂等检查（防止 SSH 期间被其他进程注册）
    if (clusterInfo.cluster_ip !== clusterIp) {
      const reCheck = await findExistingCluster(clusterInfo.cluster_ip);
      if (reCheck && reCheck.length > 0) {
        result.success = true;
        result.data = { cluster_id: reCheck[0]._id, cluster_ip: clusterInfo.cluster_ip, existing: true };
        result.message = '资源已存在';
        if (mapping) {
          await mapping.upsert(clusterInfo.cluster_ip, reCheck[0]._id, 'hci', updater);
        }
        return result;
      }
    }

    if (!clusterInfo.all_nodes || Object.keys(clusterInfo.all_nodes).length === 0) {
      result.error = '未获取到节点信息';
      return result;
    }

    // 4. 版本标识
    const version = descriptor.version || clusterInfo.version;

    // 5. 注册 NODE 资源（预检：已存在的 NODE 复用其 _id，不存在才创建）
    log.info(`[HCI注册] 处理 ${clusterInfo.nodes.length} 个 NODE 资源（先查远程是否已存在）`);
    const registeredNodes = [];
    let masterNodeId = null;

    for (const node of clusterInfo.nodes) {
      const nodeDescriptor = buildNodeDescriptor(node, clusterInfo);

      // 先按 ip 查远程资源池是否已有该 NODE（避免重复创建导致脏数据）
      let nodeId = null;
      try {
        const existing = await client.listResources({
          category: 'NODE',
          'descriptor.ip': node.ip
        });
        if (existing && existing.length > 0) {
          nodeId = existing[0]._id;
          log.info(`[HCI注册] NODE ${node.ip} 已存在，复用 _id=${nodeId}`);
        }
      } catch (e) {
        log.warn(`[HCI注册] NODE ${node.ip} 查询失败，将走创建流程: ${e.message}`);
      }

      // 不存在则创建
      if (!nodeId) {
        nodeId = await client.registerResource('NODE', nodeDescriptor, updater);
        log.info(`[HCI注册] NODE ${node.ip} 创建成功，_id=${nodeId}`);
      }

      registeredNodes.push(nodeId);
      if (node.ip === clusterInfo.master_node_ip) {
        masterNodeId = nodeId;
      }
    }
    if (!masterNodeId && registeredNodes.length > 0) {
      masterNodeId = registeredNodes[0];
    }

    // 4. 注册 CLUSTER 集群（HCI 集群在资源池里 category=CLUSTER，不是 RESOURCE）
    //    注意：远程 CLUSTER 类目的 schema 字段是 nodes（UUID 数组），与 buildClusterDescriptor 一致
    log.info(`[HCI注册] 注册 CLUSTER 集群: ${clusterInfo.cluster_ip}`);
    const clusterDescriptor = buildClusterDescriptor(clusterInfo, version, registeredNodes, masterNodeId);
    const clusterResourceId = await client.registerResource('CLUSTER', clusterDescriptor, updater);

    // 5. 注册 STORAGE（VS）资源
    if (clusterInfo.vs && clusterInfo.vs_info && clusterInfo.vs_info.length > 0) {
      log.info(`[HCI注册] 注册 ${clusterInfo.vs_info.length} 个 STORAGE 资源`);
      for (const vs of clusterInfo.vs_info) {
        try {
          const vsDescriptor = buildVsDescriptor(vs, clusterResourceId);
          await client.registerResource('STORAGE', vsDescriptor, updater);
        } catch (e) {
          // VS 注册失败不阻塞主流程
          log.warn(`[HCI注册] VS 存储注册失败: ${vs.name || 'unknown'}, 错误: ${e.message}`);
        }
      }
    }

    // 6. 写入映射表
    if (mapping && clusterResourceId) {
      await mapping.upsert(clusterInfo.cluster_ip, clusterResourceId, 'hci', updater);
    }

    result.success = true;
    result.data = {
      cluster_ip: clusterInfo.cluster_ip,
      cluster_id: clusterResourceId,
      version: version,
      node_count: registeredNodes.length,
      registered_at: new Date().toISOString()
    };
    result.message = 'HCI 集群注册成功';
    log.info(`[HCI注册] 注册成功: ${clusterInfo.cluster_ip}, cluster_id=${clusterResourceId}`);
  } catch (e) {
    log.error(`[HCI注册] 注册失败 ${clusterIp}: ${e.message}`);
    result.error = e.message;
  }

  return result;
}

/**
 * 查询 HCI 集群的关联资源（用于删除前 dry-run 确认）
 * @param {string} clusterResourceId - RESOURCE._id
 * @returns {Promise<{nodes: Array, storages: Array}>}
 */
async function getRelatedResources(clusterResourceId) {
  // 查询集群 RESOURCE
  const clusters = await client.listResources({ _id: clusterResourceId });
  if (!clusters || clusters.length === 0) {
    return { cluster: null, nodes: [], storages: [] };
  }
  const cluster = clusters[0];
  const nodeIds = (cluster.descriptor && cluster.descriptor.nodes) || [];
  // 查询关联 STORAGE
  const storages = await client.listResources({ 'descriptor.cluster': clusterResourceId });
  return {
    cluster,
    nodes: nodeIds,
    storages
  };
}

/**
 * 级联删除 HCI 集群及关联资源
 * 顺序：STORAGE → NODE → RESOURCE
 * @param {string} clusterResourceId
 * @returns {Promise<Object>} { deleted_storages, deleted_nodes, deleted_cluster }
 */
async function cascadeDeleteHci(clusterResourceId) {
  const related = await getRelatedResources(clusterResourceId);
  const deletedStorages = [];
  const deletedNodes = [];
  let deletedCluster = false;

  // 1. 删除 STORAGE
  for (const storage of related.storages) {
    try {
      await client.deleteResource(storage._id);
      deletedStorages.push(storage._id);
    } catch (e) {
      log.warn(`[HCI删除] STORAGE 删除失败 ${storage._id}: ${e.message}`);
    }
  }

  // 2. 删除 NODE
  for (const nodeId of related.nodes) {
    try {
      await client.deleteResource(nodeId);
      deletedNodes.push(nodeId);
    } catch (e) {
      log.warn(`[HCI删除] NODE 删除失败 ${nodeId}: ${e.message}`);
    }
  }

  // 3. 删除 RESOURCE
  try {
    await client.deleteResource(clusterResourceId);
    deletedCluster = true;
  } catch (e) {
    log.error(`[HCI删除] RESOURCE 删除失败 ${clusterResourceId}: ${e.message}`);
    throw e;
  }

  return {
    deleted_storages: deletedStorages,
    deleted_nodes: deletedNodes,
    deleted_cluster: deletedCluster
  };
}

/**
 * 仅 SSH 收集集群信息，不写库
 * 用于注册前预填表单：用户输 SSH 密码 → 收集 → 前端弹模态预填 → 用户编辑后提交注册
 * @param {string} clusterIp
 * @param {string} password - 集群登录密码（不含后缀，后端会自动拼 sangfornetwork）
 * @returns {Promise<Object>} { success, data, error }
 *   data = { cluster_info: {...}, editable_fields: { ... 可编辑字段及默认值 } }
 */
async function collectHci(clusterIp, password) {
  const result = { success: false, data: null, error: null };
  if (!clusterIp || !password) {
    result.error = '未指定集群 IP 和密码';
    return result;
  }
  try {
    log.info(`[HCI收集] SSH 收集集群信息: ${clusterIp}`);
    const cluster = new Cluster(clusterIp, password);
    const clusterInfo = await cluster.collect();

    // 编辑表单字段（与 registerHci 的 editableKeys 保持一致）
    const editableFields = {
      cluster_ip: clusterInfo.cluster_ip || clusterIp,
      version: clusterInfo.version || '',
      arch: clusterInfo.arch || 'x86',
      gateway: clusterInfo.gateway || '',
      netmask: clusterInfo.netmask || '',
      manage_interface: clusterInfo.manage_interface || '',
      vs_interface: clusterInfo.vs_interface || '',
      vxlan_interface: clusterInfo.vxlan_interface || '',
      is_virtual: clusterInfo.is_virtual,
      serial_number: clusterInfo.serial_number || '',
      master_node: clusterInfo.master_node || '',
      user_name: clusterInfo.user_name || '',
      password: clusterInfo.password || password,
      ssh_password: clusterInfo.ssh_password || password,
      language: clusterInfo.language || 'zh',
      vs: clusterInfo.vs
    };

    result.success = true;
    result.data = {
      cluster_info: {
        cluster_ip: clusterInfo.cluster_ip,
        master_node_ip: clusterInfo.master_node_ip,
        node_count: (clusterInfo.nodes || []).length,
        vs_count: (clusterInfo.vs_info || []).length,
        raw_version: clusterInfo.version
      },
      editable_fields: editableFields
    };
    log.info(`[HCI收集] 收集成功: ${clusterIp}, nodes=${(clusterInfo.nodes || []).length}`);
  } catch (e) {
    log.error(`[HCI收集] 收集失败 ${clusterIp}: ${e.message}`);
    result.error = e.message;
  }
  return result;
}

/**
 * 注册 SCP 资源到资源池
 * SCP 在远程资源池里 category=SCP，必填字段（来自远程 schema）：
 *   ip, user_name, password, version, language, serial_number, clusters
 * clusters 是 acmp 纳管的 HCI 集群 UUID 列表（用户通过 HCI IP 查找后填入）
 *
 * @param {Object} descriptor - { ip, password, version, user_name, language, serial_number, clusters: [hciUuid, ...], overrides? }
 * @param {string} updater
 * @param {Object} mapping
 * @returns {Promise<Object>} { success, data, error, message }
 */
async function registerScp(descriptor, updater, mapping) {
  const result = { success: false, data: null, error: null, message: null };
  const ip = descriptor.ip;
  const password = descriptor.password;

  if (!ip || !password) {
    result.error = '未指定 SCP IP 和密码';
    return result;
  }

  try {
    // 幂等检查：按 ip 查远程 SCP 是否已注册
    log.info(`[SCP注册] 查询已注册资源: ${ip}`);
    const existing = await client.listResources({
      category: 'SCP',
      'descriptor.ip': ip
    });
    if (existing && existing.length > 0) {
      result.success = true;
      result.data = { scp_id: existing[0]._id, ip, existing: true };
      result.message = 'SCP 资源已存在';
      if (mapping) {
        await mapping.upsert(ip, existing[0]._id, 'scp', updater);
      }
      return result;
    }

    // 构造 SCP descriptor
    // CRH 端 _verify 会遍历整个 schema 字段并直接 dict access，缺失字段会 KeyError
    // 所以即使 schema 标 required=false 的字段，也要传默认值（参考已注册 SCP 的实际 descriptor shape）
    const scpDescriptor = {
      ip,
      user_name: descriptor.user_name || 'admin',
      password,
      version: descriptor.version || '',
      language: descriptor.language || 'zh',
      serial_number: descriptor.serial_number || 'free',
      clusters: Array.isArray(descriptor.clusters) ? descriptor.clusters : [],
      // ip_info 是 dict，CRH 校验时会展开访问所有 child（dual_nic/acmp_port/org_port/org_ip）
      ip_info: descriptor.ip_info || {
        dual_nic: false,
        acmp_port: 4430,
        org_port: 443,
        org_ip: ''
      },
      // 其他可选字段也传默认值避免 KeyError
      running_position: descriptor.running_position || '',
      // elastic_ip_pool 是嵌套 dict，CRH 校验时会递归访问 publicservice/storeservice/external 三个子 dict
      elastic_ip_pool: descriptor.elastic_ip_pool || {
        publicservice: { start: '', end: '', netmask: '', gateway: '' },
        storeservice: { start: '', end: '', netmask: '', gateway: '' },
        external: { start: '', end: '', netmask: '', gateway: '' }
      },
      related_ske: descriptor.related_ske || '',
      deploy_ske: descriptor.deploy_ske !== undefined ? descriptor.deploy_ske : false,
      // publicservice: CRH 端 schema 要求的字段（已注册的旧 SCP 没有这个字段，但新建时 CRH 会校验）
      publicservice: descriptor.publicservice !== undefined ? descriptor.publicservice : false
    };

    log.info(`[SCP注册] 注册 SCP 资源: ${ip}, clusters=${scpDescriptor.clusters.length}`);
    const scpId = await client.registerResource('SCP', scpDescriptor, updater);

    // 写入映射表
    if (mapping && scpId) {
      await mapping.upsert(ip, scpId, 'scp', updater);
    }

    result.success = true;
    result.data = {
      ip,
      scp_id: scpId,
      clusters: scpDescriptor.clusters,
      registered_at: new Date().toISOString()
    };
    result.message = 'SCP 资源注册成功';
    log.info(`[SCP注册] 注册成功: ${ip}, scp_id=${scpId}`);
  } catch (e) {
    log.error(`[SCP注册] 注册失败 ${ip}: ${e.message}`);
    result.error = e.message;
  }

  return result;
}

module.exports = {
  registerHci,
  registerScp,
  collectHci,
  findExistingCluster,
  getRelatedResources,
  cascadeDeleteHci
};
