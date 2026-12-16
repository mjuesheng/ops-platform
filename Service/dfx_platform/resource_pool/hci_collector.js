/**
 * HCI 集群信息收集器
 * 对应 testclaw/.claude/skills/resource-helper/scripts/hci.py 的 Cluster/Node 类
 *
 * 通过 SSH 连接 HCI 集群，收集集群、节点、存储信息，用于注册到资源池。
 * SSH 凭证固定：用户名 root、端口 22、密码 = 前台密码 + sangfornetwork 后缀
 */

const { Client } = require('ssh2');
const logger = require('../../utils/logger');
const log = logger.createLogger('resource_pool');
const config = require('../../../config');

// ==================== 常量（与 hci.py 一致）====================
const SSH_PORT = 22;
const SSH_USER = 'root';
const PASSWORD_SUFFIX = 'sangfornetwork';

// HCI 文件路径（与 hci.py 一致）
const HCI_VERSION_FILE = '/sf/version';
const HCI_MEMBERS_FILE = '/cfs/.members';
const HCI_MASTER_FILE = '/cfs/cfgmaster.ini';
const HCI_CLUSTER_IP_FILE = '/cfs/clusterip.ini';

/**
 * 获取 SSH 超时配置（毫秒）
 */
function getSshTimeout() {
  return Number(config.loadResourcePoolConfig().resource_pool?.ssh_timeout || 30000);
}

/**
 * 通过 SSH 执行命令
 * 复用 inspection_service.js:28 的 sshExec 模式，超时改为可配置
 * @returns {Promise<string>} 命令输出（trim）
 */
function sshExec(host, password, command, options = {}) {
  const port = options.port || SSH_PORT;
  const user = options.user || SSH_USER;
  const fullPassword = password.endsWith(PASSWORD_SUFFIX) ? password : `${password}${PASSWORD_SUFFIX}`;
  const timeoutMs = options.timeout || getSshTimeout();

  return new Promise((resolve, reject) => {
    const conn = new Client();
    const timeout = setTimeout(() => {
      conn.end();
      reject(new Error(`SSH 命令超时（${timeoutMs}ms）: ${command.substring(0, 60)}`));
    }, timeoutMs);

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timeout);
          conn.end();
          return reject(new Error(`SSH 执行失败 [${command}]: ${err.message}`));
        }
        let output = '';
        let stderr = '';
        stream.on('data', data => { output += data.toString(); });
        stream.stderr.on('data', data => { stderr += data.toString(); });
        stream.on('close', () => {
          clearTimeout(timeout);
          conn.end();
          resolve((output || stderr).trim());
        });
      });
    }).on('error', err => {
      clearTimeout(timeout);
      reject(new Error(`SSH 连接失败 ${host}:${port}: ${err.message}`));
    }).connect({
      host,
      port,
      username: user,
      password: fullPassword,
      readyTimeout: timeoutMs
    });
  });
}

// ==================== Node 信息收集 ====================

/**
 * 节点信息收集（对应 hci.py:Node）
 */
class Node {
  constructor(ip, password) {
    this.ip = ip;
    this.password = password;
    this._cpuCore = null;
    this._memorySize = null;
  }

  get name() {
    return this.ip;
  }

  async cpuCore() {
    if (this._cpuCore !== null) return this._cpuCore;
    try {
      const output = await sshExec(this.ip, this.password, 'cat /proc/cpuinfo | grep processor | wc -l');
      this._cpuCore = parseInt(output.trim(), 10) || 0;
    } catch (e) {
      log.warn(`[Node ${this.ip}] cpu_core 收集失败: ${e.message}`);
      this._cpuCore = 0;
    }
    return this._cpuCore;
  }

  async memorySize() {
    if (this._memorySize !== null) return this._memorySize;
    try {
      const output = await sshExec(this.ip, this.password, "free -g | grep Mem | awk '{print $2}'");
      this._memorySize = parseInt(output.trim(), 10) || 0;
    } catch (e) {
      log.warn(`[Node ${this.ip}] memory_size 收集失败: ${e.message}`);
      this._memorySize = 0;
    }
    return this._memorySize;
  }

  async descriptor() {
    return {
      ip: this.ip,
      name: this.name,
      cpu_core: await this.cpuCore(),
      memory_size: await this.memorySize()
    };
  }
}

// ==================== Cluster 信息收集 ====================

/**
 * 集群信息收集（对应 hci.py:Cluster）
 * SSH 命令与解析逻辑严格对应 hci.py
 */
class Cluster {
  constructor(ip, password) {
    this.ip = ip;
    this.user_name = 'admin';
    this.password = password;
    // 缓存
    this._version = null;
    this._clusterIp = null;
    this._masterNodeIdCache = null;
    this._allNodesCache = null;   // 不能叫 _allNodes，会和方法名冲突
    this._masterNodeIp = null;
    this._nodes = null;
    this._gateway = null;
    this._netmask = null;
    this._isVirtual = null;
    this._serialNumber = null;
    this._vs = null;
    this._interface = null;
    this._vsInfo = null;
  }

  async version() {
    if (this._version !== null) return this._version;
    try {
      const output = await sshExec(this.ip, this.password, `cat ${HCI_VERSION_FILE}`);
      const lines = output.split('\n');
      if (lines.length < 2) {
        log.warn(`[Cluster ${this.ip}] 版本文件格式异常: ${output}`);
        this._version = 'unknown';
        return this._version;
      }
      const line1 = lines[0];
      const line2 = lines[1];
      const match = line2.match(/(\d+-\d+-\d+)/);
      const dateStr = match ? match[1] : 'unknown';
      const ver = line1.replace(/[.|_]/g, '');
      this._version = `${ver}_${dateStr}`;
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] version 收集失败: ${e.message}`);
      this._version = 'unknown';
    }
    return this._version;
  }

  async clusterIp() {
    if (this._clusterIp !== null) return this._clusterIp;
    try {
      const output = await sshExec(this.ip, this.password, `cat ${HCI_CLUSTER_IP_FILE} | grep 'ip='`);
      if (output.includes('ip=')) {
        this._clusterIp = output.split('ip=').pop().trim();
      } else {
        this._clusterIp = this.ip;
      }
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] cluster_ip 收集失败: ${e.message}`);
      this._clusterIp = this.ip;
    }
    return this._clusterIp;
  }

  async _masterNodeId() {
    if (this._masterNodeIdCache !== null) return this._masterNodeIdCache;
    try {
      const output = await sshExec(this.ip, this.password, `cat ${HCI_MASTER_FILE} | grep cfg | awk -F '=' '{print $2}'`);
      this._masterNodeIdCache = output.trim();
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] master_node_id 收集失败: ${e.message}`);
      this._masterNodeIdCache = '';
    }
    return this._masterNodeIdCache;
  }

  async _allNodes() {
    if (this._allNodesCache !== null) return this._allNodesCache;
    try {
      const output = await sshExec(this.ip, this.password, `cat ${HCI_MEMBERS_FILE}`);
      const members = JSON.parse(output.trim());
      const nodes = {};
      const nodelist = (members && members.nodelist) || {};
      for (const [hostId, nodeInfo] of Object.entries(nodelist)) {
        nodes[hostId] = nodeInfo.ip;
      }
      this._allNodesCache = nodes;
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] all_nodes 收集失败: ${e.message}`);
      this._allNodesCache = {};
    }
    return this._allNodesCache;
  }

  async masterNodeIp() {
    if (this._masterNodeIp !== null) return this._masterNodeIp;
    const allNodes = await this._allNodes();
    const masterId = await this._masterNodeId();
    this._masterNodeIp = allNodes[masterId] || null;
    return this._masterNodeIp;
  }

  async nodes() {
    if (this._nodes !== null) return this._nodes;
    const allNodes = await this._allNodes();
    this._nodes = Object.values(allNodes).map(ip => new Node(ip, this.password));
    return this._nodes;
  }

  async gateway() {
    if (this._gateway !== null) return this._gateway;
    try {
      const output = await sshExec(this.ip, this.password, 'ip route show | head -1');
      const match = output.match(/\d+\.\d+\.\d+\.\d+/);
      this._gateway = match ? match[0] : '';
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] gateway 收集失败: ${e.message}`);
      this._gateway = '';
    }
    return this._gateway;
  }

  async manageInterface() {
    const iface = await this._interfaces();
    return iface.mgmt;
  }

  async vxlanInterface() {
    const iface = await this._interfaces();
    return iface.vxlan;
  }

  async vsInterface() {
    const iface = await this._interfaces();
    return iface.vs;
  }

  async _interfaces() {
    if (this._interface !== null) return this._interface;
    const roles = { vxlan: 'eth3', mgmt: 'eth0', vs: 'eth5' };
    try {
      const output = await sshExec(this.ip, this.password, 'curl -sk https://127.0.0.1/vapi/json/cluster/network/ifaces 2>/dev/null || echo "{}"');
      const data = JSON.parse(output);
      const ifaces = data.ifaces || [];
      for (const iface of ifaces) {
        const role = iface.role || '';
        const name = iface.name || '';
        if (role === 'vxlan') roles.vxlan = name;
        else if (role === 'mgmt') roles.mgmt = name;
        else if (role === 'vs') roles.vs = name;
      }
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] interfaces 收集失败: ${e.message}`);
    }
    this._interface = roles;
    return roles;
  }

  async netmask() {
    if (this._netmask !== null) return this._netmask;
    try {
      const iface = await this.manageInterface();
      const output = await sshExec(this.ip, this.password, `ifconfig ${iface || 'eth0'} | grep netmask`);
      const match = output.match(/netmask (\d+\.\d+\.\d+\.\d+)/);
      this._netmask = match ? match[1] : '';
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] netmask 收集失败: ${e.message}`);
      this._netmask = '';
    }
    return this._netmask;
  }

  async isVirtual() {
    if (this._isVirtual !== null) return this._isVirtual;
    try {
      const output = await sshExec(this.ip, this.password, "dmidecode -s system-product-name 2>/dev/null || echo 'unknown'");
      this._isVirtual = output.includes('VMware') || output.includes('Bochs');
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] is_virtual 收集失败: ${e.message}`);
      this._isVirtual = false;
    }
    return this._isVirtual;
  }

  async serialNumber() {
    if (this._serialNumber !== null) return this._serialNumber;
    try {
      const output = await sshExec(this.ip, this.password, "vtsn_tool -o 2>/dev/null || echo ''");
      this._serialNumber = output.trim().length > 0 ? 'pro' : 'free';
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] serial_number 收集失败: ${e.message}`);
      this._serialNumber = 'free';
    }
    return this._serialNumber;
  }

  async vs() {
    if (this._vs !== null) return this._vs;
    try {
      const output = await sshExec(this.ip, this.password, 'df | grep vs_vol >/dev/null 2>&1; echo $?');
      this._vs = output.trim() === '0';
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] vs 收集失败: ${e.message}`);
      this._vs = false;
    }
    return this._vs;
  }

  async vsInfo() {
    if (this._vsInfo !== null) return this._vsInfo;
    try {
      const output = await sshExec(this.ip, this.password, 'ssh -p 22346 127.0.0.1 "vsmgr volume get-volume-info" 2>/dev/null || echo "[]"');
      this._vsInfo = JSON.parse(output);
    } catch (e) {
      log.warn(`[Cluster ${this.ip}] vs_info 收集失败: ${e.message}`);
      this._vsInfo = [];
    }
    return this._vsInfo;
  }

  /**
   * 收集完整集群信息（一次调用，便于注册流程使用）
   */
  async collect() {
    const [
      clusterIp, version, masterNodeIp, allNodes,
      nodes, gateway, netmask, isVirtual,
      serialNumber, vs, vsInfo,
      manageInterface, vxlanInterface, vsInterface
    ] = await Promise.all([
      this.clusterIp(),
      this.version(),
      this.masterNodeIp(),
      this._allNodes(),
      this.nodes(),
      this.gateway(),
      this.netmask(),
      this.isVirtual(),
      this.serialNumber(),
      this.vs(),
      this.vsInfo(),
      this.manageInterface(),
      this.vxlanInterface(),
      this.vsInterface()
    ]);

    // 节点详情（cpu/memory）
    const nodeDetails = await Promise.all(nodes.map(n => n.descriptor()));

    return {
      cluster_ip: clusterIp,
      version,
      master_node_ip: masterNodeIp,
      all_nodes: allNodes,
      nodes: nodeDetails,
      gateway,
      netmask,
      is_virtual: isVirtual,
      serial_number: serialNumber,
      vs,
      vs_info: vsInfo,
      manage_interface: manageInterface,
      vxlan_interface: vxlanInterface,
      vs_interface: vsInterface,
      user_name: this.user_name,
      password: this.password
    };
  }
}

module.exports = {
  sshExec,
  Cluster,
  Node,
  // 常量复用
  SSH_USER,
  SSH_PORT,
  PASSWORD_SUFFIX
};
