/**
 * API请求封装
 */

const API_BASE = window.__OPS_BASE__ || window.location.origin;

const api = {
    // GET请求（带 credentials 确保 cookie 能发送）
    async get(url, params = {}) {
        const query = new URLSearchParams(params).toString();
        const fullUrl = query ? `${API_BASE}${url}?${query}` : `${API_BASE}${url}`;
        // 自动重试以应对 keep-alive 连接被服务端关闭导致 "Failed to fetch"
        // 重试间隔逐步增加（500ms / 1500ms / 3000ms）
        let lastErr;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                const response = await fetch(fullUrl, { credentials: 'include' });
                return response.json();
            } catch (e) {
                lastErr = e;
                if (attempt < 2) await new Promise(r => setTimeout(r, 500 * (attempt + 1) * (attempt + 1)));
            }
        }
        throw lastErr;
    },

    // POST请求
    async post(url, data = {}, extraHeaders = {}) {
        const headers = { 'Content-Type': 'application/json', ...extraHeaders };
        const response = await fetch(`${API_BASE}${url}`, {
            method: 'POST',
            headers,
            credentials: 'include',
            body: JSON.stringify(data)
        });
        return response.json();
    },

    // PUT请求
    async put(url, data = {}) {
        const response = await fetch(`${API_BASE}${url}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(data)
        });
        return response.json();
    },

    // PATCH请求
    async patch(url, data = {}) {
        const response = await fetch(`${API_BASE}${url}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(data)
        });
        return response.json();
    },

    // DELETE请求
    async delete(url, params = {}) {
        const query = new URLSearchParams(params).toString();
        const fullUrl = query ? `${API_BASE}${url}?${query}` : `${API_BASE}${url}`;
        const response = await fetch(fullUrl, { method: 'DELETE', credentials: 'include' });
        return response.json();
    },

    // ===== 业务API =====

    // ===== 认证API =====

    // 获取当前用户信息
    async getUserInfo() {
        const result = await this.get('/api/auth/userinfo');
        console.log('[Auth] IDTrust 用户信息响应:', result);
        return result;
    },

    // ===== Dashboard API =====

    // 异常聚合
    async getAnomalies(limit = 6) {
        return this.get('/api/dashboard/anomalies', { limit });
    },

    // 环境最新AI巡检统计
    async getEnvStats() {
        return this.get('/api/testclaw/env-stats');
    },

    // 触发登录
    async triggerLogin() {
        return this.get('/api/auth/login');
    },

    // 登出
    async logout() {
        return this.post('/api/auth/logout');
    },

    // 获取所有失败数据
    async getFailures(params = {}) {
        return this.get('/api/failures/all', params);
    },

    // 获取筛选选项
    async getFilterOptions() {
        return this.get('/api/failures/filter-options');
    },

    // 获取失败详情（构建列表）
    // 传 group_real_case_name + group_failure_reason 时按分组跨 pipeline_id 聚合
    async getFailureBuilds(id, opts = {}) {
        const qs = new URLSearchParams();
        if (opts.group_real_case_name) qs.set('group_real_case_name', opts.group_real_case_name);
        if (opts.group_failure_reason) qs.set('group_failure_reason', opts.group_failure_reason);
        const query = qs.toString();
        return this.get(`/api/failures/${id}/builds${query ? '?' + query : ''}`);
    },

    // 更新失败分类
    async updateFailure(id, data) {
        return this.put(`/api/failures/${id}`, data);
    },

    // 创建Issue
    async createIssue(id, data) {
        return this.post(`/api/failures/${id}/issue`, data);
    },

    // 获取配置
    async getConfig(key) {
        return this.get(`/api/config/${key}`);
    },

    // 保存配置
    async saveConfig(key, value) {
        return this.put(`/api/config/${key}`, { value });
    },

    // 获取流水线列表
    async getPipelines(params = {}) {
        return this.get('/api/pipelines', params);
    },

    // 获取流水线详情
    async getPipeline(id) {
        return this.get(`/api/pipelines-detail/${id}`);
    },

    // 获取统计数据
    async getStats() {
        return this.get('/api/stats');
    },

    // ===== 监控 API =====

    // 查询容量
    async getMonitorCapacity() {
        return this.get('/api/monitor/capacity');
    },

    // 查询监控列表
    async getMonitorList() {
        return this.get('/api/monitor/list');
    },

    // 查询监控列表（实时状态）
    async getMonitorListLive() {
        return this.get('/api/monitor/list?live=1');
    },

    // 启用监控（clusterIp + 可选进程列表）
    async enableMonitor(clusterIp, monitor_port, monitor_processes) {
        return this.post('/api/monitor/enable', {
            clusterIp,
            monitor_port: monitor_port || 9100,
            monitor_processes,
        });
    },

    // 禁用监控
    async disableMonitor(clusterIp) {
        return this.post('/api/monitor/disable', { clusterIp });
    },

    // 查询监控状态
    async getMonitorStatus(clusterIp) {
        return this.get(`/api/monitor/status/${encodeURIComponent(clusterIp)}`);
    },

    // 查询指标
    async queryMonitorMetrics(clusterIp, expr) {
        return this.get('/api/monitor/query', { clusterIp, expr });
    },

    // 获取目标机器运行进程列表（支持 allNodes=true 获取所有节点合并列表）
    async getMonitorProcesses(clusterIp, nodeIp, allNodes = false) {
        const params = { clusterIp };
        if (nodeIp) params.nodeIp = nodeIp;
        if (allNodes) params.allNodes = 'true';
        return this.get('/api/monitor/processes', params);
    },

    // 获取环境节点列表（用于多节点显示）
    async getClusterNodes(clusterIp) {
        return this.get(`/api/monitor/nodes/${encodeURIComponent(clusterIp)}`);
    },

    // 进程配置页面数据
    async getMonitorProcessesConfig(clusterIp, params = {}) {
        return this.get('/api/monitor/processes/config', { clusterIp, ...params });
    },

    // ===== 资源泄露检测 =====
    async getResourceLeakCheck(clusterIp, days = 7) {
        return this.get('/api/monitor/resource-leak-check', { clusterIp, days });
    },

    async getResourceLeakLatest(clusterIp) {
        return this.get('/api/monitor/resource-leak-latest', clusterIp ? { clusterIp } : {});
    },

    async getResourceLeakHistory(clusterIp, limit = 30) {
        return this.get('/api/monitor/resource-leak-history', { clusterIp, limit });
    },

    async getLeakList(clusterIp, type = 'all', threshold = 0.9, riseThresholds = null) {
        const params = { threshold };
        if (clusterIp) params.clusterIp = clusterIp;
        if (type && type !== 'all') params.type = type;
        // riseThresholds: { annualRise, dailyRise, totalRise }（可选，均为数值；dailyRise 单位 MB，annual/total 为绝对值如 0.5 表示 50%）
        if (riseThresholds) {
            if (riseThresholds.annualRise != null) params.minAnnualRise = riseThresholds.annualRise;
            if (riseThresholds.dailyRise != null) params.minDailyRise = riseThresholds.dailyRise;
            if (riseThresholds.totalRise != null) params.minTotalRise = riseThresholds.totalRise;
        }
        return this.get('/api/monitor/leak-list', params);
    },

    async getLeakExcludedProcesses() {
        return this.get('/api/monitor/leak-excluded-processes');
    },

    async getAllPrometheusProcesses() {
        return this.get('/api/monitor/processes/all');
    },

    async addLeakExcludedProcess(pattern, reason) {
        return this.post('/api/monitor/leak-excluded-processes', { pattern, reason });
    },

    async removeLeakExcludedProcess(pattern) {
        return this.delete('/api/monitor/leak-excluded-processes', { pattern });
    },

    // 已知泄露标注（is_known=1：保留在泄露列表显示，仅打标签用于人工对比）
    async getLeakKnownAnnotations() {
        return this.get('/api/monitor/leak-known-annotations');
    },
    async addLeakKnownAnnotation(pattern, reason, td_id) {
        return this.post('/api/monitor/leak-known-annotations', { pattern, reason, td_id });
    },
    async updateLeakKnownAnnotation(pattern, reason, td_id) {
        return this.put('/api/monitor/leak-known-annotations', { pattern, reason, td_id });
    },
    async removeLeakKnownAnnotation(pattern) {
        return this.delete('/api/monitor/leak-known-annotations', { pattern });
    },

    async getNodeProcessCount(nodeIp) {
        return this.get('/api/monitor/node-process-count', { nodeIp });
    },

    async submitLeakIssue(data) {
        return this.post('/api/monitor/leak-issue', data);
    },

    // 保存进程配置
    async saveMonitorProcessesConfig(clusterIp, monitor_processes, monitor_port) {
        return this.post('/api/monitor/processes/config', { clusterIp, monitor_processes, monitor_port });
    },

    // 获取主机监控展示项
    async getMonitorMetrics(clusterIp) {
        return this.get(`/api/monitor/metrics/${encodeURIComponent(clusterIp)}`);
    },

    // 保存主机监控展示项
    async saveMonitorMetrics(clusterIp, metrics) {
        return this.put(`/api/monitor/metrics/${encodeURIComponent(clusterIp)}`, { metrics });
    },

    // 重启监控（exporter 进程）
    async restartMonitor(clusterIp) {
        return this.post('/api/monitor/restart', { clusterIp });
    },

    // 获取进程模板列表
    async getProcessTemplates() {
        return this.get('/api/monitor/processes/templates');
    },

    // 保存进程模板
    async saveProcessTemplate(product, name, data) {
        return this.post('/api/monitor/processes/templates', { product, name, ...data });
    },

    // 复制进程模板
    async copyProcessTemplate(product, sourceName, targetName) {
        return this.post('/api/monitor/processes/templates/copy', { product, sourceName, targetName });
    },

    // 删除进程模板
    async deleteProcessTemplate(product, name) {
        return this.delete('/api/monitor/processes/templates', { product, name });
    },


    // ===== 升级 API =====

    // 上传升级包文件（支持进度回调）
    uploadUpgradeFile(file, onProgress) {
        return new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            const formData = new FormData();
            formData.append('file', file);

            xhr.upload.onprogress = (e) => {
                if (e.lengthComputable && onProgress) {
                    const percent = Math.round((e.loaded / e.total) * 100);
                    const loadedMB = Math.round(e.loaded / (1024 * 1024) * 100) / 100;
                    const totalMB = Math.round(e.total / (1024 * 1024) * 100) / 100;
                    onProgress({ percent, loadedMB, totalMB });
                }
            };

            xhr.onload = () => {
                try {
                    resolve(JSON.parse(xhr.responseText));
                } catch (e) {
                    reject(new Error('解析响应失败'));
                }
            };

            xhr.onerror = () => reject(new Error('网络错误'));
            xhr.open('POST', `${API_BASE}/api/upgrade/upload`);
            xhr.send(formData);
        });
    },

    // 获取已有升级包列表
    async getUpgradePackages() {
        return this.get('/api/upgrade/packages');
    },

    // 获取升级记录列表
    async getUpgradeRecords(clusterIp) {
        return this.get('/api/upgrade/records', { clusterIp });
    },

    // 获取环境升级信息（从hardware_db）
    async getUpgradeEnvInfo(clusterIp) {
        return this.get('/api/upgrade/env-info', { clusterIp });
    },

    // 获取环境认证信息（用户名/密码，从hardware_db）
    async getUpgradeAuthInfo(clusterIp) {
        return this.get('/api/upgrade/auth-info', { clusterIp });
    },

    // 启动升级
    async startUpgrade(data) {
        return this.post('/api/upgrade/start', data);
    },

    // 暂停升级
    async pauseUpgrade(recordId) {
        return this.post('/api/upgrade/pause', { recordId });
    },

    // 查询升级状态
    async getUpgradeStatus(recordId) {
        return this.get(`/api/upgrade/status/${recordId}`);
    },

    // 从URL下载升级包
    async startDownloadUpgradePkg(url) {
        return this.post('/api/upgrade/download', { url });
    },

    // 获取下载进度
    async getDownloadProgress(taskId) {
        return this.get('/api/upgrade/download/progress', { task_id: taskId });
    },

    // 设置升级中断
    async setUpgradeInterrupt(recordId, step, reason, options) {
        return this.post('/api/upgrade/interrupt', { record_id: recordId, step, reason, options });
    },

    // 响应中断（用户选择）
    async respondUpgradeInterrupt(recordId, action) {
        return this.post('/api/upgrade/interrupt/respond', { record_id: recordId, action });
    },

    // 获取用户中断响应（脚本轮询）
    async getUpgradeInterruptResponse(recordId) {
        return this.get(`/api/upgrade/interrupt/response/${recordId}`);
    },

    // 获取进程维度总览
    async getProcessOverview() {
        return this.get('/api/monitor/process-overview');
    },

    // 获取节点维度总览
    async getNodeOverview() {
        return this.get('/api/monitor/node-overview');
    },

    // 获取存储维度总览
    async getStorageOverview() {
        return this.get('/api/monitor/storage-overview');
    },

    // 获取网络维度总览
    async getNetworkOverview() {
        return this.get('/api/monitor/network-overview');
    },

    // ===== 升级预检测 API =====

    // 检测并修复挂起虚拟机
    async checkAndFixSuspendedVMs(clusterIp, username, password) {
        return this.post('/api/upgrade/check-vms', { clusterIp, username, password });
    },
};
