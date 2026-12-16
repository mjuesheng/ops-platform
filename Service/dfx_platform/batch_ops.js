/**
 * 批量操作模块 - 对多个环境串行执行命令或上传文件
 */

const express = require('express');
const router = express.Router();
const { execCommand, uploadFile } = require('../api_server/modules/ssh');
const hardwareDb = require('../export_service/hardware_db');
const logger = require('../utils/logger');
const log = logger.createLogger('batch_ops');

const TIMEOUT = 3 * 60 * 1000; // 3分钟/环境

/**
 * 获取环境认证信息
 */
async function getEnvAuth(envIp) {
  const authInfo = await hardwareDb.getClusterAuthInfo(envIp);
  if (!authInfo) return null;

  const password = authInfo.password;
  if (!password) return null;

  // SSH密码加后缀（通用规则）
  const sshPassword = password.includes('sangfornetwork')
    ? password
    : `${password}sangfornetwork`;

  return {
    sshUser: authInfo.ssh_user || 'root',
    sshPort: authInfo.ssh_port || 22,
    sshPassword,
    productType: authInfo.productType
  };
}

// ==================== 批量执行命令 ====================
router.post('/api/batch-ops/execute', async (req, res) => {
  try {
    const { env_ips, command, exec_target = 'controller', all_nodes } = req.body;
    const isAllNodes = exec_target === 'all_nodes' || all_nodes;

    if (!env_ips || !Array.isArray(env_ips) || env_ips.length === 0) {
      return res.status(400).json({ error: '请选择至少一个环境' });
    }
    if (!command || !command.trim()) {
      return res.status(400).json({ error: '请输入要执行的命令' });
    }

    log.info(`[批量执行] 开始执行命令，目标环境: ${env_ips.join(', ')}，exec_target: ${exec_target}`);
    log.info(`[批量执行] 命令内容: ${command.trim().substring(0, 100)}...`);

    const results = [];

    for (const envIp of env_ips) {
      const auth = await getEnvAuth(envIp);
      if (!auth) {
        results.push({
          env_ip: envIp,
          status: 'failed',
          error: '未找到认证信息（密码缺失）'
        });
        continue;
      }

      // 获取所有节点IP列表
      let nodeIps = [];
      if (isAllNodes) {
        try {
          const nodeIpsStr = await hardwareDb.getClusterNodeIps(envIp);
          nodeIps = nodeIpsStr ? nodeIpsStr.split(',').filter(ip => ip && ip.trim()) : [];
        } catch (e) {
          log.warn(`[批量执行] 获取节点列表失败 ${envIp}:`, e.message);
        }
      }

      // 如果 isAllNodes=true 且有多个节点，对每个节点执行
      if (isAllNodes && nodeIps.length > 0) {
        log.info(`[批量执行] ${envIp} 共有 ${nodeIps.length} 个节点`);

        // 对每个节点执行命令
        for (const nodeIp of nodeIps) {
          const nodeAuth = await getNodeAuthForNode(envIp, nodeIp, auth);
          if (!nodeAuth) {
            results.push({
              env_ip: envIp,
              node_ip: nodeIp,
              status: 'failed',
              error: '未找到节点认证信息'
            });
            continue;
          }

          const startTime = Date.now();
          try {
            const result = await execCommand(
              nodeIp,
              nodeAuth.sshUser,
              nodeAuth.sshPassword,
              command.trim(),
              nodeAuth.sshPort,
              TIMEOUT
            );

            const duration = Math.round((Date.now() - startTime) / 1000);

            if (result.code === 0) {
              results.push({
                env_ip: envIp,
                node_ip: nodeIp,
                status: 'success',
                output: result.output || '(无输出)',
                error: null,
                duration_seconds: duration
              });
            } else {
              results.push({
                env_ip: envIp,
                node_ip: nodeIp,
                status: result.error?.includes('timeout') ? 'timeout' : 'failed',
                output: result.output || '',
                error: result.error || `执行失败 (退出码: ${result.code})`,
                duration_seconds: duration
              });
            }
          } catch (err) {
            const duration = Math.round((Date.now() - startTime) / 1000);
            results.push({
              env_ip: envIp,
              node_ip: nodeIp,
              status: err.message.includes('timeout') ? 'timeout' : 'failed',
              output: '',
              error: err.message,
              duration_seconds: duration
            });
          }
        }
      } else if (exec_target === 'mysql_master') {
        // 通过主机名跳转到 mysql-master
        const safeCmd = command.trim().replace(/'/g, "'\\''");
        const startTime = Date.now();
        try {
          const result = await execCommand(
            envIp,
            auth.sshUser,
            auth.sshPassword,
            `ssh mysql-master '${safeCmd}'`,
            auth.sshPort,
            TIMEOUT
          );

          const duration = Math.round((Date.now() - startTime) / 1000);

          if (result.code === 0) {
            results.push({
              env_ip: envIp,
              env_type: auth.productType,
              status: 'success',
              output: result.output || '(无输出)',
              error: null,
              duration_seconds: duration
            });
          } else {
            results.push({
              env_ip: envIp,
              env_type: auth.productType,
              status: result.error?.includes('timeout') ? 'timeout' : 'failed',
              output: result.output || '',
              error: result.error || `执行失败 (退出码: ${result.code})`,
              duration_seconds: duration
            });
          }
        } catch (err) {
          const duration = Math.round((Date.now() - startTime) / 1000);
          results.push({
            env_ip: envIp,
            env_type: auth.productType,
            status: err.message.includes('timeout') ? 'timeout' : 'failed',
            output: '',
            error: err.message,
            duration_seconds: duration
          });
        }
      } else {
        // 主控模式：直接连接集群IP
        const startTime = Date.now();
        try {
          const result = await execCommand(
            envIp,
            auth.sshUser,
            auth.sshPassword,
            command.trim(),
            auth.sshPort,
            TIMEOUT
          );

          const duration = Math.round((Date.now() - startTime) / 1000);

          if (result.code === 0) {
            results.push({
              env_ip: envIp,
              env_type: auth.productType,
              status: 'success',
              output: result.output || '(无输出)',
              error: null,
              duration_seconds: duration
            });
          } else {
            results.push({
              env_ip: envIp,
              env_type: auth.productType,
              status: result.error?.includes('timeout') ? 'timeout' : 'failed',
              output: result.output || '',
              error: result.error || `执行失败 (退出码: ${result.code})`,
              duration_seconds: duration
            });
          }
        } catch (err) {
          const duration = Math.round((Date.now() - startTime) / 1000);
          results.push({
            env_ip: envIp,
            env_type: auth.productType,
            status: err.message.includes('timeout') ? 'timeout' : 'failed',
            output: '',
            error: err.message,
            duration_seconds: duration
          });
        }
      }
    }

    const successCount = results.filter(r => r.status === 'success').length;
    log.info(`[批量执行] 完成: ${successCount}/${results.length} 成功`);

    res.json({
      success: true,
      total: results.length,
      success_count: successCount,
      results
    });
  } catch (error) {
    log.error('[批量执行] 异常:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取指定节点的认证信息
 */
async function getNodeAuthForNode(clusterIp, nodeIp, clusterAuth) {
  // 节点使用与集群相同的认证信息（密码相同）
  return {
    sshUser: clusterAuth.sshUser,
    sshPort: clusterAuth.sshPort,
    sshPassword: clusterAuth.sshPassword,
    productType: clusterAuth.productType
  };
}

// ==================== 批量上传文件 ====================
router.post('/api/batch-ops/upload', async (req, res) => {
  try {
    const { env_ips, remote_path, run_after_upload } = req.body;

    if (!env_ips || !Array.isArray(env_ips) || env_ips.length === 0) {
      return res.status(400).json({ error: '请选择至少一个环境' });
    }
    if (!remote_path || !remote_path.trim()) {
      return res.status(400).json({ error: '请输入远程目标路径' });
    }

    // 文件内容（base64）
    let fileContent = null;
    let fileName = 'script';
    if (req.body.file_content) {
      fileContent = Buffer.from(req.body.file_content, 'base64');
      fileName = req.body.file_name || 'script';
    } else if (req.body.file_data) {
      // 直接的 base64 数据
      fileContent = Buffer.from(req.body.file_data, 'base64');
      fileName = req.body.file_name || 'script';
    }

    // 优先从 multipart form-data 取文件
    if (req.file) {
      fileContent = req.file.buffer;
      fileName = req.file.originalname;
    }

    if (!fileContent) {
      return res.status(400).json({ error: '请提供要上传的文件内容' });
    }

    // 保存临时文件用于上传
    const os = require('os');
    const fs = require('fs');
    const path = require('path');
    const tmpDir = os.tmpdir();
    const tmpFile = path.join(tmpDir, `batch_upload_${Date.now()}_${fileName}`);

    // 根据扩展名判断是否可执行
    const isScript = fileName.endsWith('.sh') || fileName.endsWith('.py');
    fs.writeFileSync(tmpFile, fileContent);
    if (isScript) {
      try { fs.chmodSync(tmpFile, 0o755); } catch {}
    }

    log.info(`[批量上传] 开始上传 ${fileName} 到 ${env_ips.length} 个环境，路径: ${remote_path}`);
    log.info(`[批量上传] 临时文件: ${tmpFile}`);

    const results = [];

    for (const envIp of env_ips) {
      const auth = await getEnvAuth(envIp);
      if (!auth) {
        results.push({
          env_ip: envIp,
          status: 'failed',
          error: '未找到认证信息（密码缺失）'
        });
        continue;
      }

      const startTime = Date.now();
      try {
        const result = await uploadFile(
          envIp,
          auth.sshUser,
          auth.sshPassword,
          tmpFile,
          remote_path,
          auth.sshPort,
          TIMEOUT
        );

        const duration = Math.round((Date.now() - startTime) / 1000);

        if (result.code === 0) {
          // 上传成功后，检查是否需要执行
          let execResult = null;
          if (run_after_upload && isScript) {
            const interpreter = fileName.endsWith('.py') ? 'python3' : 'bash';
            const execCmd = `${interpreter} ${remote_path}`;
            try {
              const execExecResult = await execCommand(
                envIp,
                auth.sshUser,
                auth.sshPassword,
                execCmd,
                auth.sshPort,
                TIMEOUT
              );
              execResult = {
                status: execExecResult.code === 0 ? 'success' : 'failed',
                output: execExecResult.output || '',
                error: execExecResult.error
              };
            } catch (execErr) {
              execResult = {
                status: 'failed',
                output: '',
                error: execErr.message
              };
            }
          }

          results.push({
            env_ip: envIp,
            env_type: auth.productType,
            status: 'success',
            upload_error: null,
            exec_result: execResult,
            duration_seconds: duration
          });
        } else {
          results.push({
            env_ip: envIp,
            env_type: auth.productType,
            status: 'failed',
            upload_error: result.error || `上传失败 (退出码: ${result.code})`,
            exec_result: null,
            duration_seconds: duration
          });
        }
      } catch (err) {
        const duration = Math.round((Date.now() - startTime) / 1000);
        results.push({
          env_ip: envIp,
          env_type: auth.productType,
          status: 'failed',
          upload_error: err.message,
          exec_result: null,
          duration_seconds: duration
        });
      }
    }

    // 清理临时文件
    try { fs.unlinkSync(tmpFile); } catch {}

    const successCount = results.filter(r => r.status === 'success').length;
    log.info(`[批量上传] 完成: ${successCount}/${env_ips.length} 成功`);

    res.json({
      success: true,
      total: env_ips.length,
      success_count: successCount,
      results
    });
  } catch (error) {
    log.error('[批量上传] 异常:', error.message);
    res.status(500).json({ error: error.message });
  }
});

module.exports = { router };