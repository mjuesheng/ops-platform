/**
 * 设置页面模块
 */

// 定时任务配置数据
let settingsScheduleConfig = null;

// 任务名称映射
const TASK_NAME_MAP = {
    'collect': '日志采集',
    'inspect': '自动巡检',
    'pipeline_sync': '流水线同步',
    'resource_leak': '资源泄露检测',
    'env_probe': '环境探活（ACG）'
};

const WEEK_DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 技能 slug 的来源：shenma 工作流 web 的技能管理
const SHENMA_WORKFLOW_WEB_URL = 'https://shenma.sangfor.com.cn/workflow-web';

// ==================== 初始化 ====================
async function initSettingsPage() {
    loadSettingsScheduleConfig();
    loadGitLabTokensConfig();
    loadSettingsCrhConfig();
    loadSettingsAIConfig();
    // 支持 #settings?tab=gitlab 直达某个标签（新窗口打开时用）。
    // 先读 pageParams（nav.js 切页时会写入），读不到再从 hash 兜底解析。
    let wanted = (typeof getPageParams === 'function' ? getPageParams('settings') || {} : {}).tab;
    if (!wanted) {
        const qs = (location.hash || '').split('?')[1] || '';
        wanted = new URLSearchParams(qs).get('tab');
    }
    if (wanted) settingsSwitchTab(wanted);
    else if (document.getElementById('settings-tab-monitor')?.classList.contains('active')) {
        settingsSwitchTab('ai');
    }
}

/**
 * 在新窗口打开设置页并直达某个标签。
 * 引导里「去添加凭据」用它：用户正在「我的执行机」里配置，
 * 直接在同一个页面切 tab 会把他刚填了一部分的表单挤掉，
 * 新窗口还能并排对照着填。
 */
function settingsOpenTab(tabName) {
    const url = `${location.origin}${location.pathname}#settings?tab=${encodeURIComponent(tabName)}`;
    window.open(url, '_blank', 'noopener');
}

function destroySettingsPage() {}

// ==================== Tab切换 ====================
function settingsSwitchTab(tabName, syncRoute = false) {
    if (!document.getElementById('settings-tab-' + tabName)) return;
    if (syncRoute) window.ConsoleRouter.replaceTab('#settings?tab=' + encodeURIComponent(tabName));
    // 更新Tab按钮状态
    document.querySelectorAll('#page-settings .tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    // 切换Tab内容
    document.querySelectorAll('#page-settings .tab-content').forEach(content => {
        content.classList.toggle('active', content.id === `settings-tab-${tabName}`);
    });
    if (tabName === 'monitor') void loadSettingsMonitorConnection();
}

// ==================== 监控接入 ====================
const SETTINGS_MONITOR_CONNECTION_API = '/api/platform-monitor/configuration';
const SETTINGS_MONITOR_FIELDS = {
    prometheus_url: { id: 'settings-monitor-prometheus', environment: 'OPS_PROMETHEUS_URL', example: 'http://prometheus.example.test:9090' },
    console_url: { id: 'settings-monitor-console', environment: 'OPS_ACG_CONSOLE_URL', example: 'http://monitor.example.test:8081' }
};
const SETTINGS_MONITOR_SOURCE_LABELS = {
    saved: '已保存', environment: '服务端环境变量', file: '服务端配置文件', default: '服务端默认', unset: '未配置'
};
let settingsMonitorBusy = false;

function setSettingsMonitorStatus(message, kind = '') {
    const status = document.getElementById('settings-monitor-status');
    status.textContent = message;
    status.dataset.kind = kind;
}

function settingsMonitorConnectionEdited() {
    document.getElementById('settings-monitor-results').hidden = true;
    setSettingsMonitorStatus('');
}

async function runSettingsMonitorAction(action, method = 'GET', suffix = '', body) {
    const fields = document.getElementById('settings-monitor-form');
    if (!fields || settingsMonitorBusy) return;
    const retry = document.getElementById('settings-monitor-retry');
    const results = document.getElementById('settings-monitor-results');
    settingsMonitorBusy = true;
    fields.disabled = true;
    retry.hidden = true;
    results.hidden = true;
    setSettingsMonitorStatus(action);
    try {
        const response = await fetch(SETTINGS_MONITOR_CONNECTION_API + suffix, {
            method,
            credentials: 'same-origin',
            headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        if (response.status === 403) {
            fields.hidden = true;
            setSettingsMonitorStatus('需要平台管理员权限才能管理监控接入配置。', 'error');
            return;
        }
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '监控接入请求失败。');
        if (suffix) {
            for (const name of ['prometheus', 'console']) {
                const item = data[name];
                const result = document.getElementById('settings-monitor-test-' + name);
                result.textContent = (item.ok ? '通过：' : '失败：') + item.message;
                result.dataset.kind = item.ok ? 'success' : 'error';
            }
            results.hidden = false;
            setSettingsMonitorStatus('');
            return;
        }
        for (const [key, { id, environment, example }] of Object.entries(SETTINGS_MONITOR_FIELDS)) {
            const input = document.getElementById(id);
            const source = data.source?.[key] || 'unset';
            const effective = data[key] || '';
            const configured = source === 'saved';
            input.value = configured ? effective : '';
            input.placeholder = effective || example;
            const label = source === 'environment'
                ? '服务端环境变量 ' + environment : SETTINGS_MONITOR_SOURCE_LABELS[source];
            document.getElementById(id + '-source').textContent = !configured && effective
                ? '当前使用' + label + '：' + effective : label;
        }
        applySettingsMonitorSync(data);
        fields.hidden = false;
        setSettingsMonitorStatus(method === 'PUT' ? '配置已保存。' : '', 'success');
    } catch (error) {
        setSettingsMonitorStatus(error.message || '监控接入请求失败。', 'error');
        retry.hidden = !fields.hidden;
    } finally {
        settingsMonitorBusy = false;
        fields.disabled = fields.hidden;
    }
}

function loadSettingsMonitorConnection() {
    return runSettingsMonitorAction('正在加载接入配置…');
}

function settingsSaveMonitorConnection() {
    const fields = document.getElementById('settings-monitor-form');
    if (!fields || fields.hidden || fields.disabled) return;
    const body = {};
    for (const [key, { id }] of Object.entries(SETTINGS_MONITOR_FIELDS)) {
        const input = document.getElementById(id);
        const value = input.value.trim();
        if (value && (!input.validity.valid || !/^https?:\/\//i.test(value))) {
            const label = input.labels[0].querySelector('span').textContent;
            setSettingsMonitorStatus('请输入有效的 ' + label + '，以 http:// 或 https:// 开头。', 'error');
            input.focus();
            return;
        }
        body[key] = value;
    }
    Object.assign(body, collectSettingsMonitorSync());
    return runSettingsMonitorAction('正在保存接入配置…', 'PUT', '', body);
}

function settingsTestMonitorConnection() {
    const fields = document.getElementById('settings-monitor-form');
    if (!fields || fields.hidden || fields.disabled) return;
    return runSettingsMonitorAction('正在测试已生效的配置…', 'POST', '/test', {});
}

// ---- 采集目标同步（把监控平台已接入的环境写成本机 Prometheus 目标） ----
function applySettingsMonitorSync(data) {
    const enabled = document.getElementById('settings-monitor-sync-enabled');
    const interval = document.getElementById('settings-monitor-sync-interval');
    if (!enabled || !interval) return;
    enabled.checked = data.sync_environments !== false;
    interval.value = data.sync_interval_minutes || 30;
    const chosen = String(data.sync_products || '').split(',').map(item => item.trim());
    document.querySelectorAll('.settings-monitor-sync-product').forEach(box => {
        box.checked = chosen.includes(box.value);
    });
    renderSettingsMonitorSyncInfo(data);
}

function renderSettingsMonitorSyncInfo(data) {
    const info = document.getElementById('settings-monitor-sync-info');
    if (!info) return;
    const last = data && data.last_sync;
    if (!last || !last.at) {
        info.textContent = '尚未同步过采集目标。';
        return;
    }
    const when = new Date(last.at).toLocaleString('zh-CN', { hour12: false });
    const by = last.actor === 'scheduler' ? '自动' : (last.actor ? '手动' : '');
    info.textContent = '上次同步：' + when + (by ? '（' + by + '）' : '')
        + ' · 环境 ' + (last.environments || 0) + ' 个 · 节点 ' + (last.nodes || 0) + ' 个'
        + ' · 监控平台集群 ' + (last.remote_clusters || 0) + ' 个';
}

function collectSettingsMonitorSync() {
    const enabled = document.getElementById('settings-monitor-sync-enabled');
    const interval = document.getElementById('settings-monitor-sync-interval');
    const minutes = Number(interval?.value || 30);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
        setSettingsMonitorStatus('自动同步周期请填 1~1440 之间的整数分钟。', 'error');
        interval?.focus();
        return null;
    }
    const products = [...document.querySelectorAll('.settings-monitor-sync-product')]
        .filter(box => box.checked)
        .map(box => box.value);
    return {
        sync_environments: !!enabled?.checked,
        sync_interval_minutes: minutes,
        sync_products: products
    };
}

async function settingsMonitorSyncNow() {
    const fields = document.getElementById('settings-monitor-form');
    if (!fields || fields.hidden || settingsMonitorBusy) return;
    const sync = collectSettingsMonitorSync();
    if (!sync) return;
    if (!sync.sync_products.length) {
        setSettingsMonitorStatus('请至少勾选一个参与同步的产品。', 'error');
        return;
    }
    settingsMonitorBusy = true;
    fields.disabled = true;
    setSettingsMonitorStatus('正在同步采集目标…');
    let message = '';
    let kind = 'success';
    let refresh = false;
    try {
        const response = await fetch(SETTINGS_MONITOR_CONNECTION_API + '/sync', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        if (response.status === 403) {
            fields.hidden = true;
            message = '需要平台管理员权限才能同步采集目标。';
            kind = 'error';
        } else {
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || '同步失败。');
            message = '已同步：环境 ' + (data.environments || 0) + ' 个 / 节点 ' + (data.nodes || 0) + ' 个。';
            refresh = true;
        }
    } catch (error) {
        message = error.message || '同步失败。';
        kind = 'error';
    } finally {
        settingsMonitorBusy = false;
        fields.disabled = fields.hidden;
    }
    if (refresh) {
        // 只刷新同步摘要，不覆盖刚拿到的结果提示。
        try {
            const res = await fetch(SETTINGS_MONITOR_CONNECTION_API, { credentials: 'same-origin' });
            if (res.ok) applySettingsMonitorSync(await res.json());
        } catch (error) {
            /* 摘要刷新失败不影响同步结论 */
        }
    }
    setSettingsMonitorStatus(message, kind);
}
// ==================== 定时任务配置 ====================
async function loadSettingsScheduleConfig() {
    try {
        const response = await fetch(`${API_BASE}/api/schedule/config`);
        const result = await response.json();

        if (result.data) {
            settingsScheduleConfig = result.data;
            renderScheduleConfigUI(result.data);
        }
    } catch (error) {
        showToast('加载定时配置失败: ' + error.message, 'error');
    }
}

function renderScheduleConfigUI(config) {
    const container = document.getElementById('settings-tab-schedule');
    if (!container) return;

    // 过滤掉不需要显示的配置项（如 collect_date_offset）
    const TASK_KEYS = ['collect', 'inspect', 'pipeline_sync', 'resource_leak', 'env_probe'];
    const filteredConfig = Object.fromEntries(
        Object.entries(config).filter(([key]) => TASK_KEYS.includes(key))
    );

    let html = '<div class="settings-task-list">';

    for (const [taskName, taskConfig] of Object.entries(filteredConfig)) {
        const displayName = TASK_NAME_MAP[taskName] || taskName;
        const enabled = taskConfig.enabled ?? true;
        const cron = taskConfig.cron || '0 0 * * *';

        html += `
            <div class="stat-card settings-card">
                <div class="settings-task-heading">
                    <h3 class="settings-card-title">${displayName}</h3>
                    <label class="settings-check">
                        <input type="checkbox" id="${taskName}-enabled" ${enabled ? 'checked' : ''}>
                        <span style="color:var(--t2)">启用</span>
                    </label>
                </div>

                <div class="settings-task-fields">
                    <div class="settings-field">
                        <label for="${taskName}-type">执行方式</label>
                        <select id="${taskName}-type" class="settings-control" onchange="onSettingsScheduleTypeChange('${taskName}')">
                            <option value="daily">每天定时</option>
                            <option value="weekly">每周定时</option>
                            <option value="interval">周期执行</option>
                        </select>
                    </div>

                    <!-- 每天定时配置 -->
                    <div id="${taskName}-daily-config" class="settings-field">
                        <label for="${taskName}-time">执行时间</label>
                        <input type="time" id="${taskName}-time" value="02:00" class="settings-control" onchange="updateSettingsCronPreview('${taskName}')">
                    </div>

                    <!-- 每周定时配置 -->
                    <div id="${taskName}-weekly-config" class="settings-field settings-weekly" style="display:none">
                        <label for="${taskName}-weekly-time">执行时间</label>
                        <input type="time" id="${taskName}-weekly-time" value="02:00" class="settings-control" onchange="updateSettingsCronPreview('${taskName}')">
                        <span id="${taskName}-week-label">执行日期</span>
                        <div class="settings-weekdays" role="group" aria-labelledby="${taskName}-week-label">
                            ${[1,2,3,4,5,6,0].map(d => `
                                <label class="settings-check">
                                    <input type="checkbox" id="${taskName}-week-${d}" value="${d}" onchange="updateSettingsCronPreview('${taskName}')"> ${WEEK_DAY_NAMES[d]}
                                </label>
                            `).join('')}
                        </div>
                    </div>

                    <!-- 周期执行配置 -->
                    <div id="${taskName}-interval-config" class="settings-field" style="display:none">
                        <label for="${taskName}-interval-value">执行周期</label>
                        <div class="settings-interval">
                            <input type="number" id="${taskName}-interval-value" value="6" min="1" class="settings-control" onchange="updateSettingsCronPreview('${taskName}')">
                            <select id="${taskName}-interval-unit" aria-label="周期单位" class="settings-control" onchange="updateSettingsCronPreview('${taskName}')">
                                <option value="minutes">分钟</option>
                                <option value="hours" selected>小时</option>
                            </select>
                        </div>
                    </div>
                </div>

                <div class="settings-task-preview">
                    <span>Cron:</span>
                    <code id="${taskName}-cron-text">${cron}</code>
                    <span style="color:var(--t2)" id="${taskName}-desc-text">${taskConfig.description || ''}</span>
                </div>

                ${taskName === 'resource_leak' ? `
                <div class="settings-task-days">
                    <label for="resource_leak-days">检测天数</label>
                    <input type="number" id="resource_leak-days" value="${taskConfig.days || 7}" min="1" max="90" class="settings-control">
                    <span style="font-size:13px;color:var(--t2)">天内的内存数据用于趋势分析</span>
                </div>
                ` : ''}

                ${taskName === 'pipeline_sync' ? renderSyncRulesUI(taskConfig.sync_rules || []) : ''}
            </div>
        `;
    }

    html += '</div>';
    html += `
        <div style="display:flex;justify-content:flex-end;gap:12px;margin-top:24px">
            <dfx-button onclick="resetScheduleConfig()" data-kind="default" data-label="重置"></dfx-button>
            <dfx-button onclick="saveSettingsScheduleConfig()" data-kind="primary" data-label="保存配置"></dfx-button>
        </div>
    `;

    container.innerHTML = html;

    // 解析每个任务的cron并更新UI
    for (const [taskName, taskConfig] of Object.entries(filteredConfig)) {
        parseCronToSettingsUI(taskConfig.cron || '0 0 * * *', taskName);
    }
}

function parseCronToSettingsUI(cron, prefix) {
    const parts = cron.split(' ');
    if (parts.length < 5) return;

    const minute = parts[0];
    const hour = parts[1];
    const dayOfWeek = parts[4];

    if (minute.startsWith('*/')) {
        const intervalVal = parseInt(minute.substring(2)) || 1;
        const typeSelect = document.getElementById(`${prefix}-type`);
        const intervalValue = document.getElementById(`${prefix}-interval-value`);
        const intervalUnit = document.getElementById(`${prefix}-interval-unit`);
        if (typeSelect) typeSelect.value = 'interval';
        if (intervalValue) intervalValue.value = intervalVal;
        if (intervalUnit) intervalUnit.value = 'minutes';
        showSettingsScheduleConfig(prefix, 'interval');
    } else if (hour.startsWith('*/')) {
        const intervalVal = parseInt(hour.substring(2)) || 1;
        const typeSelect = document.getElementById(`${prefix}-type`);
        const intervalValue = document.getElementById(`${prefix}-interval-value`);
        const intervalUnit = document.getElementById(`${prefix}-interval-unit`);
        if (typeSelect) typeSelect.value = 'interval';
        if (intervalValue) intervalValue.value = intervalVal;
        if (intervalUnit) intervalUnit.value = 'hours';
        showSettingsScheduleConfig(prefix, 'interval');
    } else if (dayOfWeek !== '*') {
        const weekDays = dayOfWeek.split(',').map(d => parseInt(d.trim()));
        const timeStr = `${(parseInt(hour) || 0).toString().padStart(2, '0')}:${(parseInt(minute) || 0).toString().padStart(2, '0')}`;
        const typeSelect = document.getElementById(`${prefix}-type`);
        const weeklyTime = document.getElementById(`${prefix}-weekly-time`);
        if (typeSelect) typeSelect.value = 'weekly';
        if (weeklyTime) weeklyTime.value = timeStr;
        weekDays.forEach(d => {
            const checkbox = document.getElementById(`${prefix}-week-${d}`);
            if (checkbox) checkbox.checked = true;
        });
        showSettingsScheduleConfig(prefix, 'weekly');
    } else {
        const timeStr = `${(parseInt(hour) || 0).toString().padStart(2, '0')}:${(parseInt(minute) || 0).toString().padStart(2, '0')}`;
        const typeSelect = document.getElementById(`${prefix}-type`);
        const time = document.getElementById(`${prefix}-time`);
        if (typeSelect) typeSelect.value = 'daily';
        if (time) time.value = timeStr;
        showSettingsScheduleConfig(prefix, 'daily');
    }

    updateSettingsCronPreview(prefix);
}

function showSettingsScheduleConfig(prefix, type) {
    const dailyConfig = document.getElementById(`${prefix}-daily-config`);
    const weeklyConfig = document.getElementById(`${prefix}-weekly-config`);
    const intervalConfig = document.getElementById(`${prefix}-interval-config`);

    if (dailyConfig) dailyConfig.style.display = type === 'daily' ? 'flex' : 'none';
    if (weeklyConfig) weeklyConfig.style.display = type === 'weekly' ? 'flex' : 'none';
    if (intervalConfig) intervalConfig.style.display = type === 'interval' ? 'flex' : 'none';
}

function onSettingsScheduleTypeChange(prefix) {
    const type = document.getElementById(`${prefix}-type`)?.value;
    showSettingsScheduleConfig(prefix, type);
    updateSettingsCronPreview(prefix);
}

function updateSettingsCronPreview(prefix) {
    const type = document.getElementById(`${prefix}-type`)?.value;
    let cron = '';
    let desc = '';

    if (type === 'daily') {
        const time = document.getElementById(`${prefix}-time`)?.value || '02:00';
        const [hour, minute] = time.split(':');
        cron = `${minute || '0'} ${hour || '2'} * * *`;
        desc = `每天 ${hour}:${minute} 执行`;
    } else if (type === 'weekly') {
        const time = document.getElementById(`${prefix}-weekly-time`)?.value || '02:00';
        const [hour, minute] = time.split(':');
        const weekDays = [];
        for (let i = 0; i <= 6; i++) {
            const checkbox = document.getElementById(`${prefix}-week-${i}`);
            if (checkbox?.checked) weekDays.push(i);
        }
        const dayOfWeek = weekDays.length > 0 ? weekDays.join(',') : '1';
        cron = `${minute || '0'} ${hour || '2'} * * ${dayOfWeek}`;
        const dayNames = weekDays.map(d => WEEK_DAY_NAMES[d]);
        desc = `每${dayNames.length > 0 ? dayNames.join('、') : '周一'} ${hour}:${minute} 执行`;
    } else if (type === 'interval') {
        const value = parseInt(document.getElementById(`${prefix}-interval-value`)?.value) || 1;
        const unit = document.getElementById(`${prefix}-interval-unit`)?.value;
        if (unit === 'minutes') {
            cron = `*/${value} * * * *`;
            desc = `每 ${value} 分钟执行`;
        } else {
            cron = `0 */${value} * * *`;
            desc = `每 ${value} 小时执行`;
        }
    }

    const cronText = document.getElementById(`${prefix}-cron-text`);
    const descText = document.getElementById(`${prefix}-desc-text`);
    if (cronText) cronText.textContent = cron;
    if (descText) descText.textContent = desc;
}

function generateSettingsCronFromUI(prefix) {
    const type = document.getElementById(`${prefix}-type`)?.value;

    if (type === 'daily') {
        const time = document.getElementById(`${prefix}-time`)?.value || '02:00';
        const [hour, minute] = time.split(':');
        return `${minute || '0'} ${hour || '2'} * * *`;
    } else if (type === 'weekly') {
        const time = document.getElementById(`${prefix}-weekly-time`)?.value || '02:00';
        const [hour, minute] = time.split(':');
        const weekDays = [];
        for (let i = 0; i <= 6; i++) {
            const checkbox = document.getElementById(`${prefix}-week-${i}`);
            if (checkbox?.checked) weekDays.push(i);
        }
        const dayOfWeek = weekDays.length > 0 ? weekDays.join(',') : '1';
        return `${minute || '0'} ${hour || '2'} * * ${dayOfWeek}`;
    } else if (type === 'interval') {
        const value = parseInt(document.getElementById(`${prefix}-interval-value`)?.value) || 1;
        const unit = document.getElementById(`${prefix}-interval-unit`)?.value;
        if (unit === 'minutes') return `*/${value} * * * *`;
        else return `0 */${value} * * *`;
    }
    return '0 0 * * *';
}

function generateSettingsDescFromUI(prefix) {
    const type = document.getElementById(`${prefix}-type`)?.value;

    if (type === 'daily') {
        const time = document.getElementById(`${prefix}-time`)?.value || '02:00';
        return `每天 ${time} 执行`;
    } else if (type === 'weekly') {
        const time = document.getElementById(`${prefix}-weekly-time`)?.value || '02:00';
        const weekDays = [];
        for (let i = 0; i <= 6; i++) {
            const checkbox = document.getElementById(`${prefix}-week-${i}`);
            if (checkbox?.checked) weekDays.push(i);
        }
        const dayNames = weekDays.map(d => WEEK_DAY_NAMES[d]);
        return `每${dayNames.length > 0 ? dayNames.join('、') : '周一'} ${time} 执行`;
    } else if (type === 'interval') {
        const value = parseInt(document.getElementById(`${prefix}-interval-value`)?.value) || 1;
        const unit = document.getElementById(`${prefix}-interval-unit`)?.value;
        if (unit === 'minutes') return `每 ${value} 分钟执行`;
        else return `每 ${value} 小时执行`;
    }
    return '';
}

async function saveSettingsScheduleConfig() {
    if (!settingsScheduleConfig) return;

    const config = {};
    const TASK_KEYS = ['collect', 'inspect', 'pipeline_sync', 'resource_leak', 'env_probe'];

    for (const taskName of TASK_KEYS) {
        const enabled = document.getElementById(`${taskName}-enabled`)?.checked ?? true;
        const cron = generateSettingsCronFromUI(taskName);
        const desc = generateSettingsDescFromUI(taskName);
        config[taskName] = { enabled, cron, description: desc };

        // 收集资源泄露检测天数
        if (taskName === 'resource_leak') {
            config[taskName].days = parseInt(document.getElementById('resource_leak-days')?.value) || 7;
        }

        // 收集流水线同步范围配置
        if (taskName === 'pipeline_sync') {
            config[taskName].sync_rules = collectSyncRulesFromUI();
        }
    }

    try {
        const response = await fetch(`${API_BASE}/api/schedule/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config)
        });
        const result = await response.json();

        if (result.success) {
            showToast('定时任务配置已保存', 'success');
            settingsScheduleConfig = config;
        } else {
            showToast('保存失败: ' + result.error, 'error');
        }
    } catch (error) {
        showToast('请求失败: ' + error.message, 'error');
    }
}

function resetScheduleConfig() {
    loadSettingsScheduleConfig();
}

// ==================== 流水线同步范围配置 ====================

const DEFAULT_SYNC_RULES = [
    { product: 'HCI', version: '6.12.0', paths: ['官方/20-性能', '官方/21-稳定性'] },
    { product: 'HCI', version: '6.11.3', paths: ['官方/20-性能', '官方/21-稳定性'] }
];

// CRH产品目录缓存
let crhProductTree = null;

async function loadCrhProductTree() {
    try {
        const response = await fetch(`${API_BASE}/api/crh/product-tree`);
        const result = await response.json();
        if (result.code === 0 && result.data) {
            crhProductTree = result.data;
        }
    } catch (e) {
        console.warn('[Settings] 加载CRH产品目录失败:', e.message);
    }
}

function renderSyncRulesUI(syncRules) {
    const rules = syncRules.length > 0 ? syncRules : DEFAULT_SYNC_RULES;

    let html = `
        <div style="margin-top:20px;padding:16px;background:var(--surface-2);border-radius:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                <h4 style="font-size:14px;color:var(--t)">同步范围</h4>
                <button class="btn btn-secondary" onclick="addSyncRule()" style="padding:6px 12px;font-size:12px">➕ 添加规则</button>
            </div>
            <p style="color:var(--t2);font-size:12px;margin-bottom:16px">
                配置定时同步时从 CRH 拉取哪些产品和版本的流水线，以及指定目录路径。
            </p>
            <div id="sync-rules-list" style="display:flex;flex-direction:column;gap:8px">
    `;

    rules.forEach((rule, index) => {
        html += renderExistingSyncRuleItem(rule, index);
    });

    html += `
            </div>
        </div>
    `;

    return html;
}

// 已有规则：只读文本展示 + 删除按钮
function renderExistingSyncRuleItem(rule, index) {
    const pathsStr = (rule.paths || []).join(', ');
    return `
        <div class="sync-rule-item" data-index="${index}" style="display:flex;gap:12px;align-items:center;padding:10px 12px;background:var(--surface-3);border-radius:8px;flex-wrap:wrap">
            <span class="sync-rule-product-text" style="padding:6px 12px;background:var(--surface-2);border-radius:6px;color:var(--c);font-size:13px;min-width:60px;text-align:center">${rule.product || 'HCI'}</span>
            <span class="sync-rule-version-text" style="padding:6px 12px;background:var(--surface-2);border-radius:6px;color:var(--t);font-size:13px;min-width:80px;text-align:center">${rule.version || ''}</span>
            <span class="sync-rule-paths-text" style="padding:6px 12px;background:var(--surface-2);border-radius:6px;color:var(--t2);font-size:12px;flex:1;min-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${pathsStr}">${pathsStr || '(无目录)'}</span>
            <input type="hidden" class="sync-rule-product" value="${rule.product || 'HCI'}">
            <input type="hidden" class="sync-rule-version" value="${rule.version || ''}">
            <input type="hidden" class="sync-rule-paths" value="${pathsStr}">
            <button class="btn btn-secondary" onclick="this.closest('.sync-rule-item').remove()" style="padding:6px 10px;font-size:12px;color:var(--r)" aria-label="删除"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#trash"></use></svg></button>
        </div>
    `;
}

// 新增规则：级联选择产品+版本
async function addSyncRule() {
    const listEl = document.getElementById('sync-rules-list');
    if (!listEl) return;

    const addBtn = listEl.closest('div').querySelector('button[onclick="addSyncRule()"]');
    if (addBtn) { addBtn.disabled = true; addBtn.textContent = '⏳ 加载中...'; }

    // 首次调用时加载产品目录
    if (!crhProductTree) {
        await loadCrhProductTree();
    }

    if (addBtn) { addBtn.disabled = false; addBtn.textContent = '➕ 添加规则'; }

    const products = crhProductTree || [];
    const productOptions = products.map(p =>
        `<option value="${p.name}">${p.name}</option>`
    ).join('');

    const index = listEl.querySelectorAll('.sync-rule-item').length;
    const newItem = document.createElement('div');
    newItem.className = 'sync-rule-item';
    newItem.dataset.index = index;
    newItem.style.cssText = 'display:flex;gap:12px;align-items:center;padding:10px 12px;background:var(--surface-3);border-radius:8px;flex-wrap:wrap';
    newItem.innerHTML = `
        <select class="sync-rule-product" onchange="onSyncRuleProductChange(this)" style="width:120px;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px">
            ${productOptions}
        </select>
        <select class="sync-rule-version" style="width:150px;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px">
            <option value="">选择版本</option>
        </select>
        <input type="text" class="sync-rule-paths" placeholder="目录路径 (逗号分隔)" style="flex:1;min-width:200px;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px">
        <button class="btn btn-secondary" onclick="this.closest('.sync-rule-item').remove()" style="padding:6px 10px;font-size:12px;color:var(--r)" aria-label="删除"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#trash"></use></svg></button>
    `;
    listEl.appendChild(newItem);

    // 触发首次版本加载
    const productSelect = newItem.querySelector('.sync-rule-product');
    if (productSelect) onSyncRuleProductChange(productSelect);
}

// 产品选择变化时，更新版本下拉
function onSyncRuleProductChange(productSelect) {
    const row = productSelect.closest('.sync-rule-item');
    const versionSelect = row?.querySelector('.sync-rule-version');
    if (!versionSelect) return;

    const productName = productSelect.value;
    const products = crhProductTree || [];
    const product = products.find(p => p.name === productName);

    let versionHtml = '<option value="">选择版本</option>';
    if (product?.versions) {
        product.versions.forEach(v => {
            versionHtml += `<option value="${v}">${v}</option>`;
        });
    }
    versionSelect.innerHTML = versionHtml;
}

function collectSyncRulesFromUI() {
    const items = document.querySelectorAll('.sync-rule-item');
    const rules = [];
    items.forEach(item => {
        const productEl = item.querySelector('.sync-rule-product');
        const versionEl = item.querySelector('.sync-rule-version');
        const pathsEl = item.querySelector('.sync-rule-paths');

        // 产品和版本可能是 select 或 hidden input
        const product = productEl?.tagName === 'SELECT' ? productEl.value : productEl?.value || 'HCI';
        const version = versionEl?.tagName === 'SELECT' ? versionEl.value : versionEl?.value || '';
        const pathsStr = pathsEl?.value?.trim();

        if (version) {
            const paths = pathsStr ? pathsStr.split(/[,，]/).map(p => p.trim()).filter(p => p) : [];
            rules.push({ product, version, paths });
        }
    });
    return rules;
}

// ==================== 凭据配置 ====================
// 凭据存在服务端（ops_credential），按 provider + 地址 + 工号 + label 存。
// 表是通用的：provider 区分服务（gitlab/crh/qianliu/...），新接服务只需多一个值。
// **一个人在同服务同地址下可以有多条**（不同项目/权限），所以按条目渲染。
// 列表接口永不返回明文，已保存的只显示"已保存"，要换就直接输入新的覆盖那一行。
let credRows = [];        // 服务端列表（不含明文）
let gitlabUsersCache = {}; // { `${provider}@${owner_id}@${host}@${label}`: { username, name, email } }
let savedSecretCache = {}; // { index: 明文 } —— 只在本次"查看"后短暂保留，收起即清

function tokenRowKey(r) {
    return `${r.provider || 'gitlab'}@${r.owner_id || ''}@${r.host}@${r.label || 'default'}`;
}

function loadGitLabTokensConfig() {
    const container = document.getElementById('settings-gitlab-content');
    if (!container) return;
    container.innerHTML = `<div class="stat-card" style="padding:24px">
        <h3 style="font-size:18px;color:var(--c);margin-bottom:16px">凭据管理</h3>
        <div class="loading"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div></div>`;
    fetchCredentials();
}

async function fetchCredentials() {
    try {
        const resp = await fetch(`${API_BASE}/api/credentials`);
        const result = await resp.json();
        if (!resp.ok || !result.success) throw new Error(result.error || '加载失败');
        credRows = result.credentials || [];
        gitlabUsersCache = {};
        renderGitLabTokensUI();
        // 只验证 gitlab 类且属于自己的，其他 provider 没有通用验证方式
        credRows.filter(r => r.mine && r.verifiable)
            .forEach(r => validateSavedGitLabToken(r));
    } catch (e) {
        const container = document.getElementById('settings-gitlab-content');
        if (container) {
            container.innerHTML = `<div class="stat-card" style="padding:24px">
                <h3 style="font-size:18px;color:var(--c);margin-bottom:16px">凭据管理</h3>
                <p style="color:var(--r)">加载失败：${escapeHtml(e.message)}</p></div>`;
        }
    }
}

// 验证一条已保存的凭据（服务端有 check_error 就先用它，没有再现场验一次）
//
// 现场校验一律走后端 `POST /api/credentials/verify`：它用 `git ls-remote`
// 判断凭据能不能真的 clone/push，对 GitLab 和 Gitea（API 路径不同）都成立。
// 不要退回 gitlab 的 validate-token——那个打的是 GitLab 专用的
// `/api/v4/user`，对 Gitea 主机会永远 404，把好 token 报成"验证失败"。
// 也不能在 host 前拼死 `https://`：有的内网主机只开了 http。
async function validateSavedGitLabToken(row) {
    // 原先这里对 http 地址打完招呼就 return，**根本没去验证**——页面上
    // 那行显示的是"该地址为 http"，看起来像结论，实际什么都没验。
    // 现在照常验证；http 只在认证头里另给一句提示（见 verifyDisplay 调用处）。
    //
    // 缓存策略：只信"成功"的缓存，失败一律现场重验。
    // 成功是稳定事实（token 有效不会几秒后失效），省一次请求很值；
    // 但失败可能是瞬时的——实测 git.sangfor.com 曾因 TLS 握手抖动
    // （gnutls_handshake failed）被记成 check_error，之后每次打开页面
    // 都只读这条缓存、永不再验，一条早已恢复的凭据就这么一直红着。
    // 重验成本只有一次 ls-remote（百毫秒级），不值得为省它而永远显示旧错。
    return runVerifyForRow(row, { cacheOnly: !row.check_error });
}

/** 只要显式写了 http:// 才算；没写 scheme 的一律交给后端（默认 https）。 */
function isPlainHttpHost(host) {
    return /^http:\/\//i.test(String(host || '').trim());
}

/**
 * 把 `/api/credentials/verify` 的结果翻成**一处**显示状态。
 *
 * 以前"打开页面自动验"和"点 🔄 重验"各写一套文案，于是同一个结论在
 * 不同时机显示成「凭据可用」/「凭据被 gitea 接受（…）」/ 整段后端原话，
 * 看着像三种不同的状况。现在两条路径共用这里，文案只在这里定。
 *
 * @returns {{kind:'ok'|'note'|'error', label?:string, note?:string, error?:string, message:string}}
 */
function verifyDisplay(result) {
    const msg = result.message || '';
    // 后端查到了"这份凭据是谁"，就单独作为身份信息返回。
    // 上一版把它从文案里剥掉后连人也没了——剥的应该是那对空括号，
    // 不是身份本身。只有真的没查到身份时才留空。
    const id = result.identity || null;
    const who = id && (id.name || id.username)
        ? { username: id.username || null, name: id.name || null, email: id.email || null,
            provider: id.provider || null }
        : null;

    if (!result.ok) {
        return { kind: 'error', error: msg || '验证失败', message: msg, who };
    }
    // 写权限的实测结论随结果一起回来。**判不了**（null）与"测出来是只读"是
    // 两回事，要分开说：只填主机根时根本没有仓库可探，说成"只读"是错的，
    // 说成"待验证"又像故障。所以这里直接把原因和办法讲出来。
    const cw = result.can_write;

    if (result.code === 'IDENTITY_ONLY' || result.code === 'PUBLIC') {
        // 通过但证据有限：只保留"缺什么"，不整段照抄后端长句。
        // 具体缺什么由 code 决定，比解析 message 稳定。
        let note = result.code === 'PUBLIC'
            ? '仓库允许匿名读取，故未额外证明读权限'
            : '主机未返回可读仓库，未验证 clone 权限';
        if (cw === null && result.code === 'IDENTITY_ONLY') {
            note += '；写权限要填仓库地址（备注写 repo:<仓库地址>）才能实测';
        }
        return {
            kind: 'note',
            label: result.code === 'PUBLIC' ? '可连通，仓库公开' : '凭据有效',
            note,
            message: msg,
            who,
        };
    }
    return { kind: 'ok', label: '凭据可用', message: msg, who };
}

/** 身份显示：姓名(账号) 或 账号；都没有返回空串。 */
function identityText(who) {
    if (!who) return '';
    if (who.name && who.username) return `${who.name}（${who.username}）`;
    return who.name || who.username || '';
}

/**
 * 按已保存凭据跑一次验证（不带 secret，服务端从库里取）。
 * @param {object} row  凭据行
 * @param {object} [opts]
 * @param {boolean} [opts.cacheOnly] true 时只看服务端缓存的 check_error，不发请求
 */
async function runVerifyForRow(row, opts = {}) {
    const key = tokenRowKey(row);
    if (opts.cacheOnly) {
        if (row.check_error) {
            gitlabUsersCache[key] = verifyDisplay({ ok: false, message: row.check_error });
        } else if (row.checked_at) {
            // 服务端上次已验过且无错误，但没存 code，只能给个中性结论
            gitlabUsersCache[key] = { name: '凭据可用（本地缓存）' };
        }
        updateGitLabUserDisplay(key);
        return;
    }
    gitlabUsersCache[key] = { pending: true };
    updateGitLabUserDisplay(key);
    try {
        const resp = await fetch(`${API_BASE}/api/credentials/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                provider: row.provider || 'gitlab',
                host: row.host,
                label: row.label || 'default',
            }),
        });
        const result = await resp.json();
        if (!resp.ok || !result.success) {
            throw new Error(result.message || result.error || '验证失败');
        }
        gitlabUsersCache[key] = verifyDisplay(result);
        // 服务端已回写 check_error，同步本地副本，免得刷新后又用旧值
        row.check_error = result.ok ? null : (result.message || '验证失败');
        row.checked_at = new Date().toISOString();
        // 写权限的实测结论同时回写「权限」列。以前只更新了验证结论那一格，
        // 权限列要刷新整页才变——Gitea 明明已经判出只读/可写，却还挂着"未测"。
        if (result.write_check) row.write_check = result.write_check;
        if (result.can_write === true || result.can_write === false) {
            row.scope = result.can_write ? 'write' : 'read';
        }
        renderCredentialTable();
    } catch (e) {
        gitlabUsersCache[key] = { error: e.message };
    }
    updateGitLabUserDisplay(key);
}

// 手动重新验证：忽略缓存、现场跑一次。
// 没有这个入口时，一次早期失败（比如当初地址写错）会让那行一直红着，
// 用户只能刷新整页——而刷新又会读到同一个缓存。
function reverifyCredential(index) {
    const row = credRows[index];
    if (!row) return;
    return runVerifyForRow(row);
}


// 更新页面上的 GitLab 用户显示（按行 key 精确定位，同一域名多条不会串）
function updateGitLabUserDisplay(key) {
    const el = document.querySelector(`.gitlab-user[data-key="${CSS.escape(key)}"]`);
    if (!el) return;
    el.innerHTML = verifyHtml(gitlabUsersCache[key]);
}

/**
 * 验证结论 + 身份的 HTML。**唯一**的渲染实现——整行渲染与局部刷新都调它，
 * 否则两处又会各写一遍、慢慢走样（这个坑已经踩过一次）。
 */
function verifyHtml(info) {
    if (!info) return '<span style="color:var(--t2)">未验证</span>';
    if (info.pending) return '<span style="color:var(--t2)">验证中…</span>';
    if (info.error) {
        return `<span style="color:var(--r)">✗ ${escapeHtml(info.error)}</span>`;
    }
    // 身份（姓名/账号）：这份凭据在对方系统里是谁，独立于结论显示
    const whoText = identityText(info.who);
    const whoHtml = whoText ? `<span style="color:var(--t)">${escapeHtml(whoText)}</span>` : '';
    if (info.note) {
        return `<span style="color:var(--g)">✓ ${escapeHtml(info.label || '')}</span>`
            + (whoHtml ? `<span style="margin:0 8px">${whoHtml}</span>` : '')
            + `<span style="color:var(--t2)">${escapeHtml(info.note)}</span>`;
    }
    return `<span style="color:var(--g)">✓ ${escapeHtml(info.name || '凭据可用')}</span>`
        + (whoHtml ? `<span style="margin-left:8px">${whoHtml}</span>` : '');
}

function renderGitLabTokensUI() {
    const container = document.getElementById('settings-gitlab-content');
    if (!container) return;

    let html = `
        <div class="stat-card" style="padding:24px">
            <h3 style="font-size:18px;color:var(--c);margin-bottom:20px">凭据管理</h3>
            <p style="color:var(--t2);font-size:13px;margin-bottom:16px">
                凭据保存在<strong>服务端</strong>，供平台推送 commit、执行机上的能力拉取经验库/知识库使用。
                按 <strong>服务 + 地址</strong> 归档，新接入的服务只是多一个「服务」值，不需要新表。
                同一服务同一地址下可以有<strong>多条</strong>（不同项目/权限），用「名称」区分。
                已保存的凭据不再回显，修改时直接输入新值覆盖该名称那一条。
            </p>

            <div style="padding:14px 16px;background:var(--surface-2);border-radius:12px;margin-bottom:16px">
                <h4 style="font-size:14px;color:var(--t);margin-bottom:8px">以 GitLab 为例，获取 Token：</h4>
                <ol style="margin:0;padding-left:20px;color:var(--t2);line-height:1.7;font-size:13px">
                    <li>登录 GitLab，点击右上角头像 → <strong>设置</strong> → 左侧 <strong>访问令牌</strong></li>
                    <li>点击 <strong>添加新令牌</strong>，权限勾选 <code style="background:rgba(0,212,255,0.15);padding:2px 6px;border-radius:4px;color:var(--c)">api</code>（只读拉库可勾 <code style="background:rgba(0,212,255,0.15);padding:2px 6px;border-radius:4px;color:var(--c)">read_repository</code>）</li>
                    <li>复制生成的令牌，粘贴到下方输入框</li>
                </ol>
            </div>

            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:16px;padding:14px 16px;background:rgba(0,212,255,0.05);border-radius:10px">
                <select id="new-cred-provider" style="flex:1;min-width:120px;padding:8px 12px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:13px">
                    <option value="gitlab">gitlab</option>
                    <option value="crh">crh</option>
                    <option value="qianliu">qianliu</option>
                    <option value="collect">collect</option>
                    <option value="dim">dim</option>
                    <option value="other">other</option>
                </select>
                <input type="text" id="new-gitlab-domain" placeholder="完整地址，必须带协议（如 https://git.sangfor.com 或 http://mq.code.sangfor.org）" style="flex:2;min-width:220px;padding:8px 12px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:13px">
                <input type="text" id="new-gitlab-label" placeholder="名称（如 日常/某项目，默认 default）" style="flex:1;min-width:160px;padding:8px 12px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:13px">
                <input type="password" id="new-gitlab-token" placeholder="凭据（Token/密码/密钥）" style="flex:2;min-width:180px;padding:8px 12px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:13px">
                <label style="display:flex;align-items:center;gap:6px;color:var(--t2);font-size:12px">
                    <input type="checkbox" id="new-gitlab-default" checked> 设为默认
                </label>
                <dfx-button onclick="addGitLabToken()" data-kind="primary" data-label="➕ 添加"></dfx-button>
            </div>

            <div id="gitlab-tokens-list"></div>
    `;

    html += `
        </div>

        <div style="display:flex;justify-content:flex-end;gap:12px;margin-top:20px">
            <dfx-button onclick="loadGitLabTokensConfig()" data-kind="default" data-label="重新加载"></dfx-button>
        </div>
    `;

    container.innerHTML = html;
    // 容器被整体重建，旧的 SmartTable 实例指向已销毁的 DOM，必须丢掉重建
    credentialSmartTable = null;
    // 凭据列表可能变了，映射下拉的缓存跟着作废（否则选了凭据也看不到新增的）
    envMapCredentials = null;
    renderCredentialTable();
}

/**
 * 凭据表格：用项目自带的 SmartTable，不手搓 <table>。
 * 白拿排序、筛选、分页、列显隐——手写一份就等于把这些重做一遍还少一半。
 */
let credentialSmartTable = null;

const CREDENTIAL_COLUMNS = [
    { key: 'host', label: '地址', sortable: true, filterable: true },
    { key: 'label', label: '名称', sortable: true, filterable: true },
    { key: 'service', label: '服务', sortable: false, filterable: true },
    { key: 'scope', label: '权限', sortable: false, filterable: true },
    { key: 'status', label: '验证结论 / 身份', sortable: false, filterable: false },
    { key: 'actions', label: '操作', sortable: false, filterable: false },
];

/**
 * 权限列的展示与筛选值。
 *
 * 四种情况必须分开说：可写 / 只读 / 不涉及（这类主机没有写权限这个概念）/
 * 测不出来。把"不涉及"或"没测过"画成"只读"都是在编造结论。
 */
function credentialScopeView(row) {
    if (row.scope === 'write') return { text: '可写', html: '<span style="color:var(--g)">可写</span>' };
    if (row.scope === 'read') return { text: '只读', html: '<span style="color:var(--t2)">只读</span>' };
    // 排障平台这类只读服务：校验只读信息接口，根本没有写操作可测
    if (row.write_check === 'not_applicable') {
        const t = '该主机只用只读接口校验，不涉及写权限';
        return { text: '不涉及', html: `<span style="color:var(--t2)" title="${t}">不涉及</span>` };
    }
    // Gitea 经验库：写权限来自仓库元信息的 permissions.push，缺字段才判不出
    if (row.write_check === 'repo_permissions') {
        const text = row.checked_at ? '未测（仓库未返回权限）' : '待验证';
        const t = '写权限取自经验库仓库接口返回的 permissions.push（只读检查）';
        return { text, html: `<span style="color:var(--t2)" title="${t}">${text}</span>` };
    }
    // 只填主机根时没有具体仓库，写权限无从判断——这是"测不了"，不是故障
    const text = row.checked_at ? '未测（缺仓库）' : '待验证';
    return {
        text,
        html: `<span style="color:var(--t2)" title="写权限需按具体仓库实测，备注里写 repo:&lt;仓库地址&gt; 即可">${text}</span>`,
    };
}

/** 服务列的展示与筛选值：provider + 个人/共享/默认 归属。 */
function credentialServiceView(row) {
    const text = [
        row.provider || 'gitlab',
        row.mine ? '个人' : '共享',
        row.is_default ? '默认' : '',
        isPlainHttpHost(row.host) ? '明文传输' : '',
        row.enabled ? '' : '已停用',
    ].filter(Boolean).join(' · ');
    const html = [
        `<span style="color:var(--c)">${escapeHtml(row.provider || 'gitlab')}</span>`,
        row.mine ? '<span style="color:var(--t2)">个人</span>' : '<span style="color:var(--y)">共享</span>',
        row.is_default ? '<span style="color:var(--g)">默认</span>' : '',
        isPlainHttpHost(row.host) ? '<span style="color:var(--y)">明文传输</span>' : '',
        row.enabled ? '' : '<span style="color:var(--r)">已停用</span>',
    ].filter(Boolean).join('<span style="color:var(--bd);margin:0 5px">·</span>');
    return { text, html };
}

function renderCredentialTable() {
    const container = document.getElementById('gitlab-tokens-list');
    if (!container) return;

    // 把展示值先算进 row，供排序/筛选使用（SmartTable 按 key 取值）
    const data = credRows.map((row, index) => {
        const scopeView = credentialScopeView(row);
        const serviceView = credentialServiceView(row);
        return {
            ...row,
            _index: index,
            _key: tokenRowKey(row),
            _scopeText: scopeView.text,
            _serviceText: serviceView.text,
            _scopeHtml: scopeView.html,
            _serviceHtml: serviceView.html,
        };
    });

    if (credentialSmartTable) {
        credentialSmartTable.setData(data);
        return;
    }

    credentialSmartTable = new SmartTable({
        containerId: 'gitlab-tokens-list',
        columns: CREDENTIAL_COLUMNS,
        data,
        pageSize: 20,
        showIndex: false,
        storageKey: 'credential_visible_columns',
        renderCell: (row, col) => {
            const i = row._index;
            if (col.key === 'host') {
                return `<td><span style="color:var(--t)">${escapeHtml(row.host || '(无地址)')}</span></td>`;
            }
            if (col.key === 'label') {
                return `<td style="color:var(--t2);white-space:nowrap">${escapeHtml(row.label || 'default')}</td>`;
            }
            if (col.key === 'service') {
                return `<td style="white-space:nowrap" data-sort="${escapeHtml(row._serviceText)}">${row._serviceHtml}</td>`;
            }
            if (col.key === 'scope') {
                return `<td style="white-space:nowrap" data-sort="${escapeHtml(row._scopeText)}">${row._scopeHtml}</td>`;
            }
            if (col.key === 'status') {
                const info = gitlabUsersCache[row._key];
                return `<td>
                    <span class="gitlab-user" data-key="${escapeHtml(row._key)}">${verifyHtml(info)}</span>
                    <div id="gitlab-saved-${i}" style="font-size:12px;margin-top:4px"></div>
                </td>`;
            }
            if (col.key === 'actions') {
                const actions = [
                    row.mine ? `<button class="action-btn" onclick="openReplaceCredential(${i},'view')" title="查看这条已保存的凭据">查看</button>` : '',
                    `<button class="action-btn" onclick="reverifyCredential(${i})" title="用已保存的凭据重新验证一次">重验</button>`,
                    `<button class="action-btn" onclick="openReplaceCredential(${i})" title="覆盖这一条为新凭据">换</button>`,
                    `<button class="action-btn" onclick="removeGitLabToken(${i})" style="color:var(--r)" title="删除这一条">删除</button>`,
                ].filter(Boolean).join(' ');
                return `<td style="white-space:nowrap;text-align:right">${actions}</td>`;
            }
            return `<td>${escapeHtml(String(row[col.key] ?? '-'))}</td>`;
        },
    });
    credentialSmartTable.render();
}

// ==================== Issue 定时同步配置 ====================
// 显示/隐藏已存的明文（在「查看」弹窗里）。
// 注意：动作按钮的文案必须按 id 精确拿——之前用 code.nextElementSibling，
// 那拿到的是包住按钮的 <div>，于是把整个 div 的 innerHTML 换成纯文字，
// 「复制」按钮跟着一起消失，只剩一个点不动的「隐藏」。
function toggleSavedSecret(index) {
    const code = document.getElementById(`gitlab-secret-text-${index}`);
    const secret = savedSecretCache[index];
    if (!code || secret == null) return;
    const showing = code.dataset.shown === '1';
    if (showing) {
        code.textContent = maskSecret(secret);
        code.dataset.shown = '0';
    } else {
        code.textContent = secret;
        code.dataset.shown = '1';
    }
    const btn = document.getElementById(`gitlab-secret-toggle-${index}`);
    if (btn) btn.textContent = showing ? '显示全文' : '隐藏';
}

/**
 * 复制凭据到剪贴板。
 *
 * 平台是 http 部署，`navigator.clipboard` 只在安全上下文（https / localhost）
 * 才有，所以必须带非安全上下文的兜底：临时 textarea + execCommand('copy')，
 * 那是真的写进剪贴板。之前这里退化成"选中文本让人自己按 Ctrl+C"——
 * 那不叫复制，按钮白放。
 */
function copySecretToClipboard(secret) {
    const done = (ok) => showToast(ok ? '凭据已复制到剪贴板' : '复制失败，请手动复制',
        ok ? 'success' : 'error');
    if (navigator?.clipboard?.writeText) {
        navigator.clipboard.writeText(secret).then(() => done(true))
            .catch(() => done(legacyCopy(secret)));
        return;
    }
    done(legacyCopy(secret));
}

/** 非安全上下文下的复制：借一个屏幕外的 textarea 走 execCommand。 */
function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch (_) {
        ok = false;
    }
    document.body.removeChild(ta);
    return ok;
}

function copySavedSecret(index) {
    const secret = savedSecretCache[index];
    if (secret == null) return;
    copySecretToClipboard(secret);
}


function revealGitLabToken() {
    const input = document.getElementById('cred-replace-input');
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
    // 按钮文案跟着切，否则点了没反馈，看不出现在是显示还是隐藏
    const btn = document.getElementById('cred-replace-reveal');
    if (btn) btn.textContent = input.type === 'password' ? '显示' : '隐藏';
}

/**
 * 「换」弹窗：把某一条的凭据换成新的。
 *
 * 之前每条卡片底下常驻一个输入框，表格里那样会把行高撑爆，也不利于扫视。
 * 弹窗里可以「验证这份」（只验不存）再「保存」，把"先试试再覆盖"的
 * 顺序摆在明面上——直接覆盖一个错的 token 会让技能当晚才报错。
 */
function openReplaceCredential(index, mode = 'replace') {
    const row = credRows[index];
    if (!row) return;
    const isView = mode === 'view';
    document.getElementById('cred-replace-dialog')?.remove();

    const shortLabel = `${escapeHtml(row.host || '(无地址)')} · ${escapeHtml(row.label || 'default')}`;
    const div = document.createElement('div');
    div.id = 'cred-replace-dialog';
    // 遮罩用半透明黑，不能用 var(--shadow)——那是投影色，本身也带透明度，
    // 铺满全屏只会让背景"稍微暗一点"，弹窗像浮在页面内容上。
    // 面板用 --surface-solid：--surface-2 带透明度，底下的表格会透上来。
    div.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:1000;'
        + 'display:flex;align-items:center;justify-content:center;padding:20px';
    div.innerHTML = `
        <div style="background:var(--surface-solid);border:1px solid var(--bd);border-radius:12px;
                    padding:22px 24px;width:520px;max-width:100%;max-height:90vh;overflow-y:auto;
                    box-shadow:0 8px 32px rgba(0,0,0,0.3)">
            <h3 style="margin:0 0 6px 0;font-size:15px">${isView ? '查看已保存的凭据' : '换新凭据'}</h3>
            <div style="color:var(--t2);font-size:12px;margin-bottom:16px;word-break:break-all">${shortLabel}</div>
            <div id="cred-replace-body">${
                isView
                    ? '<span style="color:var(--t2)">读取中…</span>'
                    : `<div style="display:flex;gap:8px;align-items:center">
                        <input type="password" id="cred-replace-input" placeholder="粘贴新凭据"
                            style="flex:1;padding:8px 12px;background:var(--surface-2);
                                   border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:13px">
                        <button class="btn btn-secondary" id="cred-replace-reveal"
                            onclick="revealGitLabToken()" style="padding:6px 10px;font-size:12px">显示</button>
                       </div>
                       <div id="cred-replace-result" style="margin-top:10px;font-size:12px;min-height:18px"></div>`
            }</div>
            <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:20px">
                <dfx-button onclick="closeReplaceCredential()" data-kind="default" data-label="关闭"></dfx-button>
                ${isView ? '' : `
                <button class="btn btn-secondary" onclick="verifyReplaceCredential(${index})"
                    style="padding:7px 16px;font-size:13px" title="只验证，不保存">验证这份</button>
                <button class="btn btn-primary" onclick="saveReplaceCredential(${index})"
                    style="padding:7px 16px;font-size:13px">保存</button>`}
            </div>
        </div>
    `;
    document.body.appendChild(div);
    if (isView) {
        showSavedSecretInDialog(index);
    } else {
        setTimeout(() => document.getElementById('cred-replace-input')?.focus(), 30);
    }
}

function closeReplaceCredential() {
    document.getElementById('cred-replace-dialog')?.remove();
    // 明文不留在内存里多待一秒
    delete savedSecretCache[credReplaceViewIndex];
}

let credReplaceViewIndex = null;

/** 弹窗里展示已存的明文（默认遮住，可显示/复制）。 */
async function showSavedSecretInDialog(index) {
    const row = credRows[index];
    const body = document.getElementById('cred-replace-body');
    if (!row || !body) return;
    credReplaceViewIndex = index;
    try {
        const qs = new URLSearchParams({
            provider: row.provider || 'gitlab',
            host: row.host,
            label: row.label || 'default',
        });
        const resp = await fetch(`${API_BASE}/api/credentials/secret?${qs}`);
        const result = await resp.json();
        if (!resp.ok || !result.success) {
            throw new Error(result.message || result.error || '取不到凭据');
        }
        const secret = String(result.secret || '');
        savedSecretCache[index] = secret;
        body.innerHTML = `
            <code id="gitlab-secret-text-${index}"
                  style="display:block;padding:10px 12px;background:var(--surface-2);border-radius:8px;
                         font-family:ui-monospace,monospace;font-size:12px;word-break:break-all">${escapeHtml(maskSecret(secret))}</code>
            <div style="display:flex;gap:6px;margin-top:10px">
                <button class="btn btn-secondary" id="gitlab-secret-toggle-${index}"
                    onclick="toggleSavedSecret(${index})" style="padding:5px 10px;font-size:12px">显示全文</button>
                <button class="btn btn-secondary" onclick="copySavedSecret(${index})" style="padding:5px 10px;font-size:12px">复制</button>
            </div>`;
    } catch (e) {
        body.innerHTML = `<span style="color:var(--r)">${escapeHtml(e.message)}</span>`;
    }
}

/** 遮住除末 4 位以外的内容。维护页常被人从背后看到。 */
function maskSecret(secret) {
    const s = String(secret || '');
    return s.length > 4 ? `${'•'.repeat(Math.min(s.length - 4, 32))}${s.slice(-4)}` : '•'.repeat(s.length);
}

/** 弹窗里"只验证不保存"：证明这份新凭据能用，再决定要不要覆盖。 */
async function verifyReplaceCredential(index) {
    const row = credRows[index];
    const input = document.getElementById('cred-replace-input');
    const out = document.getElementById('cred-replace-result');
    if (!row || !input || !out) return;
    const token = input.value.trim();
    if (!token) { out.innerHTML = '<span style="color:var(--r)">请先填入新凭据</span>'; return; }
    out.innerHTML = '<span style="color:var(--t2)">验证中…</span>';
    try {
        const resp = await fetch(`${API_BASE}/api/credentials/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                provider: row.provider || 'gitlab', host: row.host, secret: token,
            }),
        });
        const result = await resp.json();
        if (resp.ok && result.success && result.ok) {
            const info = verifyDisplay(result);
            out.innerHTML = `<span style="color:var(--g)">✓ ${escapeHtml(info.label || '可用')}</span>`;
        } else {
            const msg = result.message || result.error || '验证失败';
            out.innerHTML = `<span style="color:var(--r)">✗ ${escapeHtml(msg)}</span>`;
        }
    } catch (e) {
        out.innerHTML = `<span style="color:var(--r)">✗ ${escapeHtml(e.message)}</span>`;
    }
}

/** 弹窗里保存：覆盖这条凭据，然后立刻用已存的凭据重验一次（得出实测权限）。 */
async function saveReplaceCredential(index) {
    const row = credRows[index];
    const input = document.getElementById('cred-replace-input');
    if (!row || !input) return;
    const token = input.value.trim();
    if (!token) { showToast('请先填入新凭据', 'error'); return; }
    const btn = document.querySelector('#cred-replace-dialog .btn-primary');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
        await saveCredentialRow({
            provider: row.provider || 'gitlab',
            host: row.host, secret: token, label: row.label || 'default',
            secretType: row.secret_type, isDefault: row.is_default,
            shared: !row.mine,
        });
        closeReplaceCredential();
        showToast('已更新，正在重新验证…', 'success');
        await fetchCredentials();
        reverifyCredential(index);
    } catch (e) {
        showToast(`保存失败：${e.message}`, 'error');
        if (btn) { btn.disabled = false; btn.textContent = '保存'; }
    }
}

/** 统一收口：调服务端写一条凭据。失败抛异常由调用方提示。 */
async function saveCredentialRow({ provider, host, secret, label, scope, isDefault, shared, secretType }) {
    const resp = await fetch(`${API_BASE}/api/credentials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            provider: provider || 'gitlab',
            host, secret, label,
            scope: scope || 'read',
            secret_type: secretType || 'token',
            is_default: !!isDefault,
            shared: !!shared,
        }),
    });
    const result = await resp.json();
    if (!resp.ok || !result.success) {
        throw new Error(result.message || result.error || `保存失败（HTTP ${resp.status}）`);
    }
    // 新增/覆盖了一条凭据 → 映射下拉的缓存作废
    envMapCredentials = null;
    return result;
}

async function addGitLabToken() {
    const providerInput = document.getElementById('new-cred-provider');
    const domainInput = document.getElementById('new-gitlab-domain');
    const labelInput = document.getElementById('new-gitlab-label');
    const tokenInput = document.getElementById('new-gitlab-token');
    const defaultBox = document.getElementById('new-gitlab-default');

    const provider = (providerInput?.value || 'gitlab').trim();
    // 地址原样提交，**不要剥掉协议**：内网有"只有 http 80 可用"的主机
    // （实测 mq.code.sangfor.org），剥掉就只剩 https，怎么填都连不上。
    const host = (domainInput?.value || '').trim();
    const label = (labelInput?.value.trim() || 'default');
    const secret = tokenInput?.value.trim();
    // gitlab 必须有地址才能按域名取用；其他服务允许留空（单例密钥）
    if (provider === 'gitlab' && !host) { showToast('请输入地址', 'error'); return; }
    // 必须写协议。只填域名时没法知道对面是 http 还是 https，猜错要么连不上、
    // 要么把 token 送上明文通道——与其背地里猜，不如当场让它写清楚。
    if (host && !/^https?:\/\//i.test(host)) {
        showToast(`地址要带协议前缀，例如 https://${host.replace(/^\/+/, '')}`, 'error');
        return;
    }
    if (!secret) { showToast('请输入凭据内容', 'error'); return; }

    try {
        // 不再提交 scope：权限是客观事实，保存后由校验实测得出
        await saveCredentialRow({
            provider, host, secret, label,
            isDefault: defaultBox?.checked,
        });
        // 保存后由页面自动跑一次校验，权限结论在那时得出；这里不再预报"待验证"
        showToast(`已保存：${provider} / ${host || '(无地址)'} / ${label}`, 'success');
        domainInput.value = '';
        labelInput.value = '';
        tokenInput.value = '';
        fetchCredentials();
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
    }
}

async function removeGitLabToken(index) {
    const row = credRows[index];
    if (!row) return;
    const shared = !row.mine;
    const what = `${row.provider || 'gitlab'} / ${row.host || '(无地址)'} / ` +
        `${row.label || 'default'}${shared ? '（共享）' : ''}`;
    if (!confirm(`确定删除凭据 ${what}？`)) return;
    try {
        // host 走 query 而不是路径：它现在带 `https://`，放进路径会被
        // 服务端按 `/` 切开，导致删不到（返回 success:false）。
        const qs = new URLSearchParams({
            host: row.host,
            provider: row.provider || 'gitlab',
            label: row.label || 'default',
        });
        if (shared) qs.set('shared', '1');
        const resp = await fetch(`${API_BASE}/api/credentials?${qs}`, { method: 'DELETE' });
        const result = await resp.json();
        if (!resp.ok || !result.success) {
            throw new Error(result.message || result.error || '删除失败');
        }
        showToast('已删除', 'success');
        // 删了一条凭据 → 映射下拉的缓存作废
        envMapCredentials = null;
        fetchCredentials();
    } catch (e) {
        showToast('删除失败: ' + e.message, 'error');
    }
}

// ==================== AI配置 ====================
let aiConfigData = null;

async function loadSettingsAIConfig() {
    const container = document.getElementById('settings-ai-content');
    if (!container) return;

    container.innerHTML = '<div class="loading"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        // 先获取后端配置（agents 列表等）
        const response = await fetch(`${API_BASE}/api/ai/config`);
        const result = await response.json();
        if (result.config) {
            aiConfigData = result.config;
        }
        renderSettingsAIConfigUI();
    } catch (error) {
        renderSettingsAIConfigUI();
    }
}

function renderSettingsAIConfigUI() {
    const container = document.getElementById('settings-ai-content');
    if (!container) return;

    // 从 cookie 读取用户配置（token 和地址不存储在后端配置中）
    const savedConfig = getOpenClawConfig() || {};
    const baseUrl = savedConfig.baseUrl || '';
    const hookToken = savedConfig.hookToken || '';
    const isConfigured = !!(baseUrl && hookToken);

    const defaultAgent = aiConfigData?.openclaw?.default_agent || 'personal';
    const agents = aiConfigData?.agents || {};
    // CSC 执行机基础配置：后端 user_config 优先，浏览器 cookie 兜底
    // （只测试连接不保存时，值只存在于 cookie 里，没有兜底就会显示成空）
    const cscConfig = aiConfigData?.csc || {};
    const cscCookieConfig = getCSCConfig() || {};
    const cscCloudIp = cscConfig.cloud_ip || cscCookieConfig.cloudIp || '';
    // 全局快捷操作（yaml）+ 本地快捷操作（cookie），本地优先级更高（按 label 去重）
    const globalActions = (aiConfigData?.quick_actions || []).map(a => ({ ...a, isGlobal: true }));
    const localActions = getOpenClawQuickActions().map(a => ({ ...a, isGlobal: false }));
    const labelSet = new Set();
    const quickActions = [];
    [...globalActions, ...localActions].forEach(a => {
        if (!labelSet.has(a.label)) {
            labelSet.add(a.label);
            quickActions.push(a);
        }
    });
    const settings = aiConfigData?.settings || {};

    let warningHtml = '';
    if (!isConfigured) {
        warningHtml = `<div style="padding:12px 16px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.3);border-radius:10px;margin-bottom:20px;color:var(--y);font-size:13px">
            ⚠️ 请先配置 OpenClaw 服务地址和认证 Token，否则 AI 助手无法正常使用
        </div>`;
    }

    // 容器 + 子页签；每个子页只渲染自己那一块
    container.innerHTML = renderAIConfigTabs() + '<div id="ai-tab-body"></div>';
    const body = document.getElementById('ai-tab-body');

    if (aiConfigTab === 'csc') {
        body.innerHTML = renderCscSection(agents, cscConfig, cscCloudIp, quickActions);
        loadWorkspaceAgents();
        return;
    }

    // openclaw 子页
    let html = `
        <div class="stat-card settings-card">
            <h3 class="settings-card-title">OpenClaw 服务配置</h3>
            <p class="settings-card-intro">
                配置 OpenClaw AI 网关服务地址和认证信息，用于 AI 助手功能。
            </p>
            ${warningHtml}

            <div class="settings-config-help">
                <h4 style="font-size:14px;color:var(--t);margin-bottom:12px">配置说明：</h4>
                <ul style="margin:0;padding-left:20px;color:var(--t2);line-height:1.8;font-size:13px">
                    <li style="margin-bottom:4px"><strong>服务地址</strong>: OpenClaw Gateway 的完整地址。</li>
                    <li style="margin-bottom:4px;margin-left:20px;list-style:none;color:var(--t)">
                        <span style="font-size:12px">▸ 同一台机器（如云端VSCode）：</span><code style="background:rgba(0,212,255,0.15);padding:2px 6px;border-radius:4px;color:var(--c);font-size:12px">http://127.0.0.1:18789</code>
                    </li>
                    <li style="margin-bottom:4px;margin-left:20px;list-style:none;color:var(--t)">
                        <span style="font-size:12px">▸ 其他机器访问（如运维平台）：</span><code style="background:rgba(0,212,255,0.15);padding:2px 6px;border-radius:4px;color:var(--c);font-size:12px">http://198.51.100.50:18789</code>
                    </li>
                    <li style="margin-bottom:4px;margin-left:20px;list-style:none;color:var(--t3);font-size:12px">
                        ⚠️ 如果 onconnect timeout，说明 OpenClaw 绑定的是 loopback（本地回环），其他机器无法访问。操作步骤：<br>
                        &nbsp;1. 编辑 <code style="background:rgba(255,80,80,0.1);padding:1px 4px;border-radius:3px;font-size:11px">/config/.openclaw/openclaw.json</code> 将 <code style="background:rgba(255,80,80,0.1);padding:1px 4px;border-radius:3px;font-size:11px">gateway.bind</code> 从 <code style="background:rgba(255,80,80,0.1);padding:1px 4px;border-radius:3px;font-size:11px">"loopback"</code> 改为 <code style="background:rgba(0,212,255,0.15);padding:1px 4px;border-radius:3px;font-size:11px">"lan"</code> 并保存<br>
                        &nbsp;2. 重启服务：<code style="background:rgba(0,212,255,0.15);padding:1px 4px;border-radius:3px;font-size:11px">service openclaw-gateway restart</code>
                    </li>
                    <li style="margin-bottom:4px"><strong>认证Token</strong>: 在 OpenClaw 机器上执行 <code style="background:rgba(0,212,255,0.15);padding:2px 6px;border-radius:4px;color:var(--c);font-size:12px">cat /config/.openclaw/openclaw.json | grep -A2 '"auth"'</code> 获取 hook_token</li>
                    <li style="margin-bottom:4px"><strong>默认Agent</strong>: 未选择特定 Agent 时使用的默认智能体（个人助手=personal，运维助手=reliability_helper）</li>
                    <li style="margin-bottom:4px"><strong>温度</strong>: 0-1之间，运维场景建议使用较低值 (0.7)</li>
                </ul>
            </div>

            <div style="display:flex;flex-direction:column;gap:16px">
                <div class="settings-endpoints">
                    <div class="settings-field">
                        <label for="ai-base-url">OpenClaw 服务地址 *</label>
                        <input type="text" id="ai-base-url" value="${escapeHtml(baseUrl)}" placeholder="https://ide.sangfor.com/code-00000/proxy/18789" class="settings-control">
                    </div>
                    <div class="settings-field">
                        <label for="ai-hook-token">认证 Token (hook_token) *</label>
                        <div class="settings-secret-input">
                            <input type="password" id="ai-hook-token" value="${escapeHtml(hookToken)}" placeholder="必填，请输入 hook_token" class="settings-control">
                            <button class="btn btn-secondary" onclick="toggleHookTokenVisibility()" style="padding:10px 12px" aria-label="显示或隐藏凭据"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#eye"></use></svg></button>
                        </div>
                    </div>
                </div>

                <div class="settings-ai-options">
                    <div class="settings-field">
                        <label for="ai-default-agent">默认 Agent</label>
                        <select id="ai-default-agent" class="settings-control">
                            <option value="">请选择...</option>
                            <option value="personal" ${defaultAgent === 'personal' ? 'selected' : ''}>${agents.personal?.name || '内置助手（个人助手）'}</option>
                            ${Object.entries(agents).filter(([id]) => id !== 'personal').map(([id, info]) => `
                                <option value="${id}" ${id === defaultAgent ? 'selected' : ''}>${info.name || id}</option>
                            `).join('')}
                        </select>
                    </div>
                    <div class="settings-field">
                        <label for="ai-temperature">温度 (Temperature)</label>
                        <input type="number" id="ai-temperature" value="${settings.temperature || 0.7}" min="0" max="1" step="0.1" class="settings-control">
                    </div>
                    <div class="settings-field">
                        <label for="ai-max-tokens">最大Token数</label>
                        <input type="number" id="ai-max-tokens" value="${settings.max_tokens || 2000}" min="100" max="8000" class="settings-control">
                    </div>
                    <div class="settings-ai-toggle">
                        <label class="settings-check">
                            <input type="checkbox" id="ai-stream" ${settings.stream !== false ? 'checked' : ''}>
                            <span style="color:var(--t2);font-size:13px">启用流式响应</span>
                        </label>
                    </div>
                </div>

                <!-- 连接状态测试 -->
                <div class="settings-connection-check">
                    <dfx-button onclick="testAIConnection()" data-kind="default" data-label="测试连接" data-icon="search"></dfx-button>
                    <span id="ai-connection-status" style="color:var(--t2);font-size:13px">${isConfigured ? '已配置' : '未配置'}</span>
                </div>
            </div>
        </div>
    `;
    body.innerHTML = html + `
        <div style="display:flex;justify-content:flex-end;gap:12px;margin-top:24px">
            <dfx-button onclick="loadSettingsAIConfig()" data-kind="default" data-label="重置"></dfx-button>
            <dfx-button onclick="saveAIConfig()" data-kind="primary" data-label="保存配置"></dfx-button>
        </div>
    `;
}

// ===== AI 配置：CSC 执行机子页 =====

/**
 * CSC 执行机子页，三块：
 *  ① 基础配置：云端 VSCode 环境 IP、云端后台密码
 *  ② 老的 SSH 到后台调用 csc 的方式：执行命令格式、reliability_helper 路径、快捷操作按钮
 *  ③ 工作区 agent：列表 + 新建（一行 = 一个工作区 = 一个 agent）
 */
function renderCscSection(agents, cscConfig, cscCloudIp, quickActions) {
    const cscCookieConfig = getCSCConfig() || {};
    // 不回显默认密码：以前这里兜底写死 'Sangfor!123'，看着像是"已经存过"，
    // 直接点保存还会把默认值写进库。存过才有值，没有就空着让用户填。
    const cscPassword = cscConfig.cloud_password || cscCookieConfig.password || '';
    const cscPluginDir = cscConfig.plugin_dir || cscCookieConfig.pluginPath
        || '/config/.openclaw/reliability_helper';

    return `
        <div class="stat-card settings-card">
            <div class="settings-executor-heading">
                <h3 class="settings-card-title">☁️ CSC 执行机基础配置</h3>
                <span style="font-size:12px;color:var(--t3)">工作区初始化和能力同步都用它登录机器</span>
            </div>
            <div class="executor-connection-fields">
                <div class="settings-field">
                    <label for="csc-cloud-ip">执行机 IP *</label>
                    <input type="text" id="csc-cloud-ip" value="${escapeHtml(cscCloudIp || '')}" placeholder="10.x.x.x" class="settings-control">
                </div>
                <div class="settings-field">
                    <label for="csc-cloud-password">root 密码 *</label>
                    <div class="settings-secret-input">
                        <input type="password" id="csc-cloud-password" value="${escapeHtml(cscPassword || '')}" placeholder="${cscPassword ? '已保存（留空则沿用）' : '留空则沿用已保存的密码'}" class="settings-control">
                        <button class="btn btn-secondary" onclick="toggleCscPasswordVisibility()" style="padding:7px 9px;font-size:12px" title="显示/隐藏密码" aria-label="显示/隐藏密码"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#eye"></use></svg></button>
                    </div>
                </div>
                <button class="btn btn-primary" onclick="saveCscExecutorConfig(this)" style="padding:7px 14px;font-size:12px;white-space:nowrap">保存</button>
                <button class="btn btn-secondary" onclick="checkCscExecutor(this)" style="padding:7px 14px;font-size:12px;white-space:nowrap">检查</button>
                <button class="btn btn-secondary" onclick="installCscExecutor(this)" style="padding:7px 14px;font-size:12px;white-space:nowrap" title="自动安装 cs-bridge 与 codex、切换 agent、配置模型代理">⬇ 安装 cs-bridge + codex</button>
            </div>
            <div style="font-size:11px;color:var(--t3);margin-top:6px">
                SSH 连不上时：1. <code>sudo passwd root</code> 设置 root 密码；2. <code>/etc/ssh/sshd_config</code> 设 <code>PermitRootLogin yes</code> 后重启 sshd。
            </div>
            <div id="csc-setup-panel" style="display:none;margin-top:12px;padding:12px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px"></div>
            <div id="csc-check-results" style="display:none;margin-top:10px;padding-top:10px;border-top:1px dashed var(--bd)"></div>
        </div>
${renderWorkspaceAgentSection()}

        <div class="stat-card" style="padding:24px;margin-top:20px">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px">
                <div style="flex:1;min-width:0">
                    <h3 style="font-size:18px;color:var(--c);margin-bottom:8px">老的 SSH 调用方式</h3>
                    <p style="color:var(--t2);font-size:13px;margin-bottom:0">
                        平台 SSH 到执行机直接跑 csc 的旧路径，与工作区 agent 无关，保留作为兜底。
                        含<b>快捷操作按钮</b>配置。
                    </p>
                </div>
                <button class="btn btn-secondary" id="csc-legacy-toggle" onclick="toggleCscLegacy(this)"
                        style="padding:6px 12px;font-size:12px;flex-shrink:0"
                        aria-expanded="false" aria-controls="csc-legacy-body">展开 ▾</button>
            </div>
            <div id="csc-legacy-body" hidden style="margin-top:20px">
            <div style="padding:16px;background:var(--surface-2);border-radius:12px;margin-bottom:20px">
                <h4 style="font-size:14px;color:var(--t);margin-bottom:12px">执行命令格式：</h4>
                <code style="background:rgba(0,212,255,0.15);padding:8px 12px;border-radius:6px;color:var(--c);font-size:12px;display:block;line-height:1.8">
                    export IS_SANDBOX=1;csc --plugin-dir {路径}/reliability_helper
                    --dangerously-skip-permissions -p "{提示词}"
                </code>
            </div>
            <div style="margin-bottom:20px">
                <label style="font-size:12px;color:var(--t2);display:block;margin-bottom:8px">reliability_helper 存放路径</label>
                <input type="text" id="csc-plugin-dir" value="${escapeHtml(cscPluginDir || '')}" placeholder="/config/.openclaw/reliability_helper" style="width:100%;padding:10px 14px;background:var(--surface-2);border:1px solid var(--bd);border-radius:10px;color:var(--t);font-size:14px">
            </div>
            <div style="padding:16px;background:rgba(0,212,255,0.05);border-radius:10px;margin-bottom:20px">
                <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
                    <dfx-button onclick="testCSCConnection()" data-kind="default" data-label="测试连接（跑一次 csc）" data-icon="search"></dfx-button>
                    <span id="csc-connection-status" style="color:var(--t2);font-size:13px">未测试</span>
                </div>
                <div style="font-size:12px;color:var(--t3);margin-top:8px">
                    会在执行机上真正执行一条 <code>csc -p "hi"</code>：含 SSH 登录、插件目录、csc 安装与 API 可达性。
                </div>
                <pre id="csc-server-tip" style="display:none;padding:12px;background:var(--surface-2);border-radius:8px;font-size:12px;color:var(--y);white-space:pre-wrap;word-break:break-all;margin-top:8px"></pre>
            </div>
            <div style="padding-top:20px;border-top:1px dashed var(--bd)">
            <h3 style="font-size:18px;color:var(--c);margin-bottom:8px">⚡ 快捷操作按钮</h3>
            <p style="color:var(--t2);font-size:13px;margin-bottom:20px">
                配置 AI 助手页面的快捷操作按钮，点击按钮可直接发送预设提示词。
            </p>
            <div style="padding:16px;background:var(--surface-2);border-radius:12px;margin-bottom:20px">
                <h4 style="font-size:14px;color:var(--t);margin-bottom:12px">配置说明：</h4>
                <ul style="margin:0;padding-left:20px;color:var(--t2);line-height:1.8;font-size:13px">
                    <li style="margin-bottom:4px"><strong>勾选</strong>: 设为全局配置（所有用户使用），保存到后端配置文件</li>
                    <li style="margin-bottom:4px"><strong>不勾选</strong>: 仅自己使用（本地），保存到浏览器 cookie</li>
                    <li style="margin-bottom:4px"><strong>图标</strong>: 支持 emoji，如 🚀 📊 🔍</li>
                </ul>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                <h4 style="font-size:14px;color:var(--t)">按钮列表</h4>
                <dfx-button onclick="addQuickAction()" data-kind="default" data-label="➕ 添加"></dfx-button>
            </div>
            <div id="quick-actions-list" style="display:flex;flex-direction:column;gap:8px">
                ${quickActions.map((action, index) => `
                    <div class="quick-action-item" style="display:flex;gap:8px;align-items:center;padding:8px 12px;background:var(--surface-3);border-radius:8px">
                        <input type="checkbox" id="qa-global-${index}" ${action.isGlobal ? 'checked disabled' : ''} title="${action.isGlobal ? '全局配置，不可更改' : '勾选=所有用户使用(全局)，不勾选=仅自己使用(本地)'}" onchange="onQuickActionGlobalChange(this)" style="width:16px;height:16px;cursor:${action.isGlobal ? 'not-allowed' : 'pointer'}">
                        <input type="text" id="qa-icon-${index}" value="${escapeHtml(action.icon || '🚀')}" placeholder="图标" style="width:60px;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px;text-align:center">
                        <input type="text" id="qa-label-${index}" value="${escapeHtml(action.label || '')}" placeholder="标签名称" style="width:120px;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px">
                        <input type="text" id="qa-prompt-${index}" value="${escapeHtml(action.prompt || '')}" placeholder="提示词" style="flex:1;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px">
                        <button class="btn btn-secondary" onclick="removeQuickAction(${index},${action.isGlobal})" style="padding:6px 10px;font-size:12px;color:var(--r)" aria-label="删除"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#trash"></use></svg></button>
                    </div>
                `).join('')}
            </div>
            </div>
            </div>
        </div>
    `;
}

/**
 * 工作区 Agent 卡片（公共模板 + 每人自己的运行时）。
 * 单独成函数：它排在新老两块之间，内联会让 renderCscSection 很难读。
 */
function renderWorkspaceAgentSection() {
    return `
        <div class="stat-card" style="padding:24px;margin-top:20px">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px">
                <h3 style="font-size:18px;color:var(--c);margin-bottom:0">工作区 Agent（公共模板）</h3>
                <button class="btn btn-secondary" id="wa-section-toggle" onclick="toggleWorkspaceSection(this)"
                        style="padding:6px 12px;font-size:12px;flex-shrink:0"
                        aria-expanded="true" aria-controls="wa-section-body">收起 ▴</button>
            </div>
            <div id="wa-section-body" style="margin-top:16px">
            <p style="color:var(--t2);font-size:13px;margin-bottom:20px">
                <strong>新建一个工作区 = 新建一个 agent。</strong>工作区是<strong>公共配置</strong>——
                名字、工作路径、能力组大家共用同一份；<strong>执行机是个人的</strong>，
                谁在自己的机器上初始化，就只有他自己那份。预置工作区不可删除。
            </p>
            <div style="font-size:12px;color:var(--t3);margin-bottom:8px">
                每行下面「我的执行机」是你在自己机器上的状态；只有你在某台机器上初始化过，才能用它跑任务。
            </div>
            <div id="workspace-agents-list" style="display:flex;flex-direction:column;gap:12px;margin-bottom:20px">
                <div style="font-size:13px;color:var(--t3)">加载中…</div>
            </div>
            <details class="wa-new">
                <summary>➕ 新建工作区模板</summary>
                <div class="wa-new-body">
                <div style="font-size:12px;color:var(--t3);margin-bottom:12px">
                    建出来是公共模板，其他人也能看到并使用；但只有你能改、能删。
                </div>
                <div class="workspace-fields">
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--t2)">
                        工作区名（同时是 agent 名）
                        <input id="wa-new-name" type="text" placeholder="如 dfx_env_ops" style="padding:8px 10px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px">
                    </label>
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--t2)">
                        工作路径
                        <input id="wa-new-path" type="text" placeholder="/config/data/ops" style="padding:8px 10px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px">
                    </label>
                </div>
                <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--t2);margin-top:12px">
                    能力组（逗号分隔的 hub slug）
                    <input id="wa-new-skills" type="text" placeholder="env-ops, log-triage" style="padding:8px 10px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px">
                </label>
                <div style="margin-top:14px">
                    <div style="font-size:12px;color:var(--t2);font-weight:600;margin-bottom:2px">需要哪些环境变量</div>
                    <div style="font-size:11px;color:var(--t3);margin-bottom:6px">
                        声明变量名、注入方式和用途；具体用谁的哪条凭据，由每个使用者在自己的执行机上选。
                        注入方式决定它落到执行机的哪里：<b>环境变量</b>=codex 配置（需重启 codex）、
                        <b>凭据文件</b>=指定路径的文件（立即生效）、<b>git 凭据</b>=git 自动携带、
                        <b>系统环境变量</b>=/etc/profile.d（需重启 daemon，会中断会话）。
                        留空 = 这组能力不需要额外凭据。
                    </div>
                    ${renderEnvMapEditor('new', [])}
                </div>
                <div style="display:flex;align-items:center;gap:12px;margin-top:14px">
                    <dfx-button onclick="createWorkspaceAgent()" data-kind="primary" data-label="新建工作区"></dfx-button>
                    <span id="wa-create-status" style="color:var(--t2);font-size:13px"></span>
                </div>
                </div>
            </details>
            </div>
        </div>`;
}

/** 工作区卡片的展开/收起。默认展开：这是主功能，一进来就要看到。 */
function toggleWorkspaceSection(btn) {
    const body = document.getElementById('wa-section-body');
    if (!body) return;
    const open = body.hidden;
    body.hidden = !open;
    btn.textContent = open ? '收起 ▴' : '展开 ▾';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/** 老 SSH 那块的展开/收起。默认收起：它是兜底路径，日常用不到。 */
function toggleCscLegacy(btn) {
    const body = document.getElementById('csc-legacy-body');
    if (!body) return;
    const open = body.hidden;
    body.hidden = !open;
    btn.textContent = open ? '收起 ▴' : '展开 ▾';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

// ===== AI 配置：子页切换 =====

/**
 * AI 配置分三个子页：
 *  - openclaw : OpenClaw 服务（相对独立，单独一页）
 *  - csc      : CSC 执行机（基础配置 + 老 SSH 调用方式 + 工作区 agent）
 *  - agents   : 工作区 agent（一行 = 一个工作区 = 一个 agent）
 */
// 默认子页跟随 AI_TABS[0]：改顺序就改这里，不要两处各写各的再对不上
const AI_TABS = [
    { id: 'csc', label: '☁️ CSC 执行机' },
    { id: 'openclaw', label: '🤖 OpenClaw' },
];
let aiConfigTab = AI_TABS[0].id;

function switchAIConfigTab(tab) {
    aiConfigTab = tab;
    renderSettingsAIConfigUI();
}

function renderAIConfigTabs() {
    return `
        <div style="display:flex;gap:8px;margin-bottom:20px;border-bottom:1px solid var(--bd);padding-bottom:0">
            ${AI_TABS.map(t => `
                <button onclick="switchAIConfigTab('${t.id}')"
                    style="padding:10px 18px;background:transparent;border:none;border-bottom:2px solid ${aiConfigTab === t.id ? 'var(--c)' : 'transparent'};color:${aiConfigTab === t.id ? 'var(--c)' : 'var(--t2)'};font-size:14px;cursor:pointer;font-weight:${aiConfigTab === t.id ? '600' : '400'}">${t.label}</button>
            `).join('')}
        </div>`;
}

function toggleHookTokenVisibility() {
    const input = document.getElementById('ai-hook-token');
    if (input) {
        input.type = input.type === 'password' ? 'text' : 'password';
    }
}

// ===== 工作空间（与 agent 一一绑定）=====

// ===== 工作区 Agent（一行 = 一个工作区 = 一个 agent）=====

let workspaceAgents = [];

/** 拉列表并渲染。 */
async function loadWorkspaceAgents() {
    const el = document.getElementById('workspace-agents-list');
    if (!el) return;
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents`);
        const d = await resp.json();
        workspaceAgents = (d && d.workspace_agents) || [];
    } catch (_) {
        el.innerHTML = '<div style="font-size:13px;color:var(--r)">加载失败</div>';
        return;
    }
    // 拉一次凭据列表供「我的凭据绑定」下拉用。先渲染再重画下拉，
    // 避免第一次渲染是空下拉；拉不到也不挡页面（下拉显示"加载中"）。
    const hadCreds = envMapCredentials;
    // force=true：凭据库是另一个标签页改的，缓存里的列表会过期。
    // 不强制刷新的话，添加凭据后回到本页下拉框还是旧的，必须整页刷新才出现。
    await loadEnvMapCredentials(true);
    el.innerHTML = renderWorkspaceAgents();
    if (!hadCreds && envMapCredentials) {
        // 首次加载完成：只重画下拉选项，不重新发起技能/注入状态查询，免得重复请求。
        // 用**下拉自己当前的值**重建，而不是从行上另找——表格里没有独立的 key 属性，
        // 且用户此时可能已经改过选择，重画不能把它抹掉。
        el.querySelectorAll('.wa-bind-cred').forEach(sel => {
            const key = sel.value || '';
            const cur = key ? {
                provider: key.split('|')[0], host: key.split('|')[1], label: key.split('|')[2] || '',
            } : null;
            const keep = sel.value;
            sel.innerHTML = credentialOptionsHtml(cur);
            if (keep) sel.value = keep;
        });
    }
    // 渲染完就去查执行机上的技能实际情况；异步跑，不阻塞列表
    el.querySelectorAll('.wa-skill-status[data-id]').forEach(n => {
        refreshWorkspaceSkillStatus(Number(n.dataset.id), n);
    });
    // 调试面板同理：渲染时按 localStorage 的 open 画成展开/收起，但那个值只
    // 反映"上次谁把它打开了"，不反映"现在还有没有技能在调试"。恢复正式版后
    // 刷新页面，就容易出现"面板开着勾着、其实一个技能都不在调试"的假象。
    // 所以渲染完以执行机上的真实标记为准纠正一次：有调试中的技能就保持展开，
    // 一个都没有就收起（并清掉记住的 open）。
    el.querySelectorAll('.wa-debug-toggle').forEach(cb => {
        waSyncDebugPanel(Number(cb.closest('.wa-debug').dataset.id), cb);
    });
    // 知识库 token 注入状态同理：平台写进去过，但目标机上是否还在要现查。
    // 同时把「我选的凭据」按服务端真实值重画一遍——初始化/别处改动后本地缓存可能已旧。
    el.querySelectorAll('.wa-knowledge[data-id]').forEach(n => {
        loadKnowledgeInjectStatus(Number(n.dataset.id));
    });
}

/**
 * 查某工作区在「我的执行机」上的技能安装状态。
 * 每次刷新页面都查一次——平台记录和目标机实际装了什么，是两回事。
 */
async function refreshWorkspaceSkillStatus(id, el) {
    try {
        // 状态查询与安装共用同一组标签，避免"页面只看 3 个、安装装了 11 个"
        const tags = waScopeTags(id);
        const scope = waScopeQuery(id);
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${id}/skill-status${scope ? `?${scope}` : ''}`);
        const d = await resp.json();
        if (!el.isConnected) return;
        if (!d.success) {
            el.textContent = `能力状态：查询失败（${d.error || '未知错误'}）`;
            el.style.color = 'var(--y)';
            return;
        }
        if (!d.ready) {
            const why = {
                NOT_INITIALIZED: '执行机未初始化',
                NO_CREDENTIAL: '缺少 SSH 凭据',
                SSH_FAILED: 'SSH 连接失败',
                CLI_NOT_FOUND: '执行机上没找到 cs-cloud',
                CLI_FAILED: 'cs-cloud 执行出错',
                BAD_JSON: 'cs-cloud 输出无法解析',
            }[d.reason] || d.reason || '无法查询';
            el.textContent = `能力状态：${why}`;
            el.style.color = 'var(--y)';
            // 光给错误码等于没说：把 CLI 的原始输出挂在 title 上，悬停就能看到
            // 到底是缺 agent、权限问题还是别的。detail 已在后端截断到 1000 字。
            if (d.detail) el.title = d.detail;
            return;
        }
        // 三态：未安装 / 已安装需更新 / 已安装最新。
        // "装了"不等于"装对了"——本机版本落后 hub 时点更新才有意义，
        // 所以 outdated 必须单独列，不能混进"已安装"。
        const items = d.items || [];
        const missing = items.filter(i => i.state === 'missing');
        const outdated = items.filter(i => i.state === 'outdated');
        const current = items.filter(i => i.state === 'current');
        const total = d.expected || 0;

        if (!total) {
            el.textContent = tags.length
                ? `能力状态：当前使用场景（${tags.join('、')}）没有条目`
                : '能力状态：模板里没有条目';
            el.style.color = 'var(--t3)';
            el.title = '';
            return;
        }
        const versionsChecked = d.versions_checked !== false;
        const parts = [];
        if (current.length) parts.push(`${current.length} 个${versionsChecked ? '已安装最新' : '已安装'}`);
        if (outdated.length) parts.push(`${outdated.length} 个需更新`);
        if (missing.length) parts.push(`${missing.length} 个未安装`);

        // 汇总之外给出逐项明细：能力名 + 本机版本 / hub 版本。
        // 折叠起来避免把卡片撑长，但再也不用悬停 title 才能看到改了哪些。
        const stateText = (i) => {
            if (i.state === 'missing') {
                return i.latest_version ? `未安装（hub v${i.latest_version}）` : '未安装';
            }
            if (i.state === 'outdated') {
                return `v${i.local_version || '?'} → v${i.latest_version || '?'}`;
            }
            return i.local_version
                ? `v${i.local_version}${i.latest_version ? ' 已最新' : ' 已安装'}`
                : '已安装';
        };
        const rank = { missing: 0, outdated: 1, current: 2 };
        const ordered = items.slice().sort((a, b) =>
            (rank[a.state] ?? 3) - (rank[b.state] ?? 3) || a.slug.localeCompare(b.slug));
        const detailHtml = ordered.map(i => `<li class="is-${escapeHtml(i.state || 'unknown')}">
            <span class="slug">${escapeHtml(i.slug)}</span>
            <span class="ver">${escapeHtml(stateText(i))}</span>
        </li>`).join('');

        el.innerHTML = `<div>${escapeHtml(`能力状态（${tags.length ? `使用场景 ${tags.join('、')}` : '全部'}）：${parts.join('，')}（共 ${total} 个）`)}</div>
            <details class="wa-skill-detail">
                <summary>明细（${ordered.length}）</summary>
                <ul>${detailHtml}</ul>
                ${!versionsChecked ? `<div class="wa-skill-detail-note">
                    无法比对最新版本：${escapeHtml(d.versions_reason || '暂时拿不到 hub 版本')}。
                    下面只确认是否已安装。</div>` : ''}
            </details>`;
        el.style.color = missing.length ? 'var(--r)'
            : outdated.length ? 'var(--y)'
                : (versionsChecked ? 'var(--g)' : 'var(--t2)');
        el.title = '';
    } catch (_) {
        if (el.isConnected) {
            el.textContent = '能力状态：查询失败（网络错误）';
            el.style.color = 'var(--y)';
        }
    }
}

// 「调试模式」展开状态 + 上次填的分支名。
// 为什么存起来：整页渲染会重建 DOM，不存的话每次刷新（含渲染后自动重绘）
// 面板都缩回去、分支名也清空，用户得反复勾选框再重打一遍分支——
// 调试本来就是连着一串操作（检查→勾选→拉取→恢复），中途被清掉很打断。
const WA_DEBUG_UI_KEY = 'wa_debug_ui';

function waReadDebugUi() {
    try {
        const raw = localStorage.getItem(WA_DEBUG_UI_KEY);
        const o = raw ? JSON.parse(raw) : null;
        return { open: !!(o && o.open), branch: (o && typeof o.branch === 'string') ? o.branch : '' };
    } catch (_) {
        return { open: false, branch: '' };
    }
}

function waWriteDebugUi(patch) {
    try {
        localStorage.setItem(WA_DEBUG_UI_KEY, JSON.stringify({ ...waReadDebugUi(), ...patch }));
    } catch (_) { /* 隐私模式写不进去就算了，不影响功能 */ }
}

/** HTML 属性转义：分支名是用户输入，要回填进 value="" */
function waEscAttr(v) {
    return String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
        .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// 「能力使用场景」是服务端配置（ops_workspace_agent_runtime.scope_tags_json），
// 页面、手动更新、自动更新共用这一份。这里只缓存本次渲染到的值，
// 不再写 localStorage，换浏览器也不会各存一套。
const waScopeCache = {};

function waScopeTags(id) {
    const v = waScopeCache[id];
    return Array.isArray(v) ? v.filter(t => typeof t === 'string' && t) : [];
}

function waSetScopeTags(id, tags) {
    waScopeCache[id] = Array.isArray(tags) ? tags.slice() : [];
}

/** 模板里所有条目用到的标签（保持首次出现顺序，去重） */
function waAllTags(w) {
    const out = [];
    for (const it of (w.items || [])) {
        for (const t of (it.tags || [])) {
            if (t && !out.includes(t)) out.push(t);
        }
    }
    return out;
}

/**
 * 部署区要画的标签 chip：模板里的 + 当前选中但模板里已删除的。
 * 后者必须画出来，否则用户点不掉，状态会永远停在"空范围"。
 */
function waScopeChips(w, selected) {
    const tags = waAllTags(w);
    return tags.concat((selected || []).filter(t => !tags.includes(t)));
}

/** 状态/安装/调试共用的查询串，保证三者口径一致 */
function waScopeQuery(id) {
    const tags = waScopeTags(id);
    return tags.length ? `tags=${encodeURIComponent(tags.join(','))}` : '';
}

/**
 * 场景选择只有一个写入口：页面、手动更新、自动更新都用服务端这份。
 * 先更新本地缓存，让本次状态查询立即按新范围走；请求失败再提示。
 */
function waPersistScope(id, tags) {
    fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/scope-tags`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags: tags || [] }),
    }).then(async resp => {
        if (resp.ok) return;
        const d = await resp.json().catch(() => ({}));
        throw new Error(d.message || d.error || '保存场景选择失败');
    }).catch(e => showToast(`场景选择未保存：${e.message}`, 'warning'));
}

/** 点标签 chip：切换选中 → 持久化 → 状态行按新范围重查 */
function waToggleScopeTag(btn) {
    const wrap = btn.closest('.wa-scope-tags');
    if (!wrap) return;
    const id = Number(wrap.dataset.id);
    btn.classList.toggle('is-on');
    const tags = [...wrap.querySelectorAll('.wa-scope-tag.is-on')].map(n => n.dataset.tag);
    waSetScopeTags(id, tags);
    const hint = wrap.querySelector('.wa-scope-hint');
    if (hint) hint.textContent = tags.length ? `已选：${tags.join('、')}` : '未选使用场景 = 全部';

    const card = wrap.closest('.wa-item');
    const st = card && card.querySelector('.wa-skill-status[data-id]');
    if (st) refreshWorkspaceSkillStatus(Number(st.dataset.id), st);
    waPersistScope(id, tags);
    // 调试面板的候选列表也是按范围来的，如果展开着就顺手重查一次
    const dbg = card && card.querySelector('.wa-debug');
    const branch = dbg && dbg.querySelector('.wa-debug-branch')?.value?.trim();
    if (dbg && branch) waCheckDebugBranchQuietly(dbg, branch);
}

/**
 * 平台已登记的产品代码（hci / scp / acg）。
 *
 * 「能力使用场景」这排芯片按产品勾选，但标签本身是自由文本（后端不校验），
 * 历史上就此配出过 scg / scc 这种平台不存在的值 —— 既匹配不到能力，
 * 又让真正该勾的 acg 漏掉，所以填的时候给个提示。
 * 缓存一次；拿不到就当"不知道"，此时不做任何拦截。
 */
let waKnownProducts = null;
async function waKnownProductCodes() {
    if (waKnownProducts) return waKnownProducts;
    try {
        const viaNew = window.PlatformProduct && window.PlatformProduct.catalog;
        const r = viaNew ? await window.PlatformProduct.catalog()
            : await fetch(`${API_BASE}/api/platform-products`, { credentials: 'same-origin' });
        const d = await r.json();
        waKnownProducts = (d.items || []).map(x => String(x.code || '').toLowerCase()).filter(Boolean);
    } catch (e) {
        waKnownProducts = [];
    }
    return waKnownProducts;
}

/** 纯函数：从 tags 里挑出平台没登记过的（大小写不敏感）。known 为空时全放过。 */
function waUnknownProductTags(tags, known) {
    const set = new Set((known || []).map(x => String(x).toLowerCase()));
    if (!set.size) return [];
    return (tags || []).filter(t => t && !set.has(String(t).toLowerCase()));
}

/** 改条目标签（公共模板维护）：逗号分隔，留空 = 清除 */
async function editWorkspaceSkillTags(btn) {
    const chip = btn.closest('.wa-skill-row');
    const card = chip && chip.closest('.wa-item');
    if (!chip || !card) return;
    const id = Number(card.dataset.id);
    const slug = chip.dataset.slug;
    const cur = (chip.dataset.tags || '').split(',').filter(Boolean);
    const v = prompt(`给 ${slug} 设置使用场景（逗号分隔；留空=清除）`, cur.join(','));
    if (v === null) return;
    const tags = v.split(/[,，]/).map(s => s.trim()).filter(Boolean);

    // 防呆：填了平台不存在的产品名时提醒一次（不阻止，只提示）
    const known = await waKnownProductCodes();
    const unknown = waUnknownProductTags(tags, known);
    if (unknown.length) {
        const ok = confirm(
            `这些不是平台产品：${unknown.join('、')}\n`
            + `平台产品只有：${known.join('、')}\n\n`
            + '继续保存吗？（如果不是产品名而是自定义场景标签，可以照常保存）');
        if (!ok) return;
    }

    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/${encodeURIComponent(slug)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tags }),
        });
        const d = await r.json();
        if (!d.success) throw new Error(d.message || d.error || '保存失败');
        await loadWorkspaceAgents();
    } catch (e) {
        alert(`保存标签失败：${e.message}`);
    }
}

/** 切换条目类型（技能 ↔ 插件）。自动识别失败时的手工兜底。 */
async function toggleWorkspaceItemType(btn) {
    const chip = btn.closest('.wa-skill-row');
    const card = chip && chip.closest('.wa-item');
    if (!chip || !card) return;
    const id = Number(card.dataset.id);
    const slug = chip.dataset.slug;
    const type = chip.dataset.type === 'plugin' ? 'skill' : 'plugin';
    const label = type === 'plugin' ? '插件' : '技能';
    if (!confirm(`把 ${slug} 标记为${label}？\n\n技能装到 skills/ 下，插件由 skillhub 按插件方式安装；标记错了会导致安装失败。`)) return;
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/${encodeURIComponent(slug)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type }),
        });
        const d = await r.json();
        if (!d.success) throw new Error(d.message || d.error || '保存失败');
        await loadWorkspaceAgents();
    } catch (e) {
        alert(`切换类型失败：${e.message}`);
    }
}

/**
 * 技能调试面板（折叠在「能力部署」下面）。
 *
 * 为什么是折叠：调试是给技能作者用的旁路，日常使用者不需要看到，
 * 摊开会把"更新能力到执行机"这个主操作挤下去。但**展开状态会记住**——
 * 正在调试的人刷新页面后应该还是展开的，不用重新勾选框。
 *
 * 和正式同步的区别写在标题旁边：**这里装的是分支代码，不是 hub 发布版**。
 * 一旦有人忘了恢复，长时间跑分支代码会非常难排查，所以面板里的状态行
 * 是常驻的，且用它自己的颜色标出来。
 */
function waDebugPanelHtml(w) {
    // 自动更新与调试互斥：只禁止“拉取/切换调试分支”，不封锁面板本身。
    // 升级时默认开启自动更新，可能有人已经在调试；必须让他们能展开面板、
    // 看到当前分支并点「恢复正式版」，否则就被锁死了。
    const autoOn = !!(w.my_runtime && w.my_runtime.auto_update_enabled);
    const ui = waReadDebugUi();
    const open = ui.open;
    return `
    <div class="wa-debug" data-id="${w.id}" style="margin-top:10px">
        <label style="display:flex;align-items:center;gap:5px;font-size:11px;color:var(--t3);cursor:pointer">
            <input type="checkbox" class="wa-debug-toggle" style="margin:0"
                   ${open ? 'checked' : ''} onchange="waToggleDebug(this)">
            <span>调试模式：把能力切成指定分支（临时，验证完记得恢复）</span>
            ${autoOn ? '<span style="color:var(--y)">（自动更新已开启：可查看/恢复正式版，不能拉取调试分支）</span>' : ''}
        </label>
        <div class="wa-debug-body" style="display:${open ? 'block' : 'none'};margin-top:8px;padding:10px 12px;
                    background:var(--surface-3);border:1px solid var(--bd);border-radius:8px">
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
                <input type="text" class="wa-debug-branch" placeholder="分支名，如 79579/scc"
                       value="${waEscAttr(ui.branch)}"
                       style="flex:1;min-width:200px;max-width:300px;padding:5px 10px;background:var(--surface-1);
                              border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:12px"
                       onkeydown="if(event.key==='Enter'){event.preventDefault();waCheckDebugBranch(this);}">
                <button class="btn btn-secondary" style="padding:5px 12px;font-size:12px"
                        onclick="waCheckDebugBranch(this.previousElementSibling)">检查分支</button>
            </div>
            <div class="wa-debug-list" style="display:flex;flex-direction:column;gap:3px;margin-bottom:8px">
                <div style="font-size:11px;color:var(--t3)">填分支后点「检查分支」，列出各能力在该分支上的提交</div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <button class="btn btn-secondary" style="padding:5px 12px;font-size:12px"
                        title="${autoOn ? '自动更新已开启：点一下会打开自动更新设置，关闭后再拉取' : '把选中的能力切到填写的调试分支'}"
                        onclick="${autoOn ? `waDebugNeedsAutoOff(${w.id})` : 'waInstallDebug(this)'}">拉取到执行机</button>
                <button class="btn btn-secondary" style="padding:5px 12px;font-size:12px"
                        onclick="waRestoreDebug(this)">恢复正式版</button>
                <button class="btn btn-secondary" style="padding:5px 12px;font-size:12px"
                        onclick="waRefreshDebug(this)">刷新调试状态</button>
                <span class="wa-debug-step" style="font-size:11px;color:var(--t3)"></span>
            </div>
            <div class="wa-debug-state" style="font-size:11px;color:var(--t3);margin-top:6px"></div>
            <div style="font-size:11px;color:var(--t3);margin-top:6px;line-height:1.6">
                从 hub 条目记录的仓库地址直接拉分支覆盖到执行机，会删掉 skillhub 的
                清单文件（页面上不再显示正式版本号），并写 <code>.debug-branch.json</code> 标记。
                「恢复正式版」会删掉调试目录并从 skillhub 重装。
            </div>
        </div>
    </div>`;
}

// ── 能力自动更新 ────────────────────────────────────────────
function waAutoStatusInfo(status) {
    const map = {
        ok: ['成功', 'var(--g)'],
        failed: ['失败', 'var(--r)'],
        running: ['进行中', 'var(--c)'],
        skipped_debug: ['跳过（调试中）', 'var(--y)'],
        skipped_debug_unknown: ['跳过（无法确认调试状态）', 'var(--y)'],
        skipped_no_credential: ['跳过（无 SSH 凭据）', 'var(--y)'],
    };
    return map[status] || [status || '还没跑过', 'var(--t3)'];
}

/**
 * 自动更新配置弹窗。
 *
 * 打开时先 GET 一次：拿到当前开关/间隔/上次结果，同时探测执行机有没有调试标记。
 * 有调试标记时不允许开启（后端也会 409）——定时同步会把调试分支覆盖掉。
 */
async function waOpenAutoUpdateDialog(id) {
    showTcModal({
        title: '能力自动更新',
        width: 560,
        bodyHtml: '<div style="padding:20px;font-size:12px;color:var(--t3)">加载中…</div>',
    });
    const box = document.querySelector('.tc-modal-body');
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/auto-update`);
        const d = await resp.json();
        if (!resp.ok || !d.success) throw new Error(d.message || d.error || '加载失败');
        const a = d.auto_update || {};
        const lim = d.limits || {};
        const debug = d.debug || {};
        const scopeTags = Array.isArray(a.scope_tags) ? a.scope_tags : [];
        const scopeText = scopeTags.length ? scopeTags.join('、') : '全部能力';
        const resolved = Array.isArray(d.resolved_items) ? d.resolved_items : [];
        const resolvedText = resolved.length
            ? resolved.map(it => it.slug).join('、')
            : '无（当前场景没有匹配的能力）';
        const branches = Object.keys(debug.branches || {});
        const debugActive = debug.checked === true && debug.active === true;
        // 调试中只禁止“开启”；已经开着的必须允许关掉，否则用户被锁死
        const enableLocked = debugActive && !a.enabled;
        const branchText = branches
            .map(slug => `${slug}@${(debug.branches[slug] || {}).branch || '?'}`)
            .join('、');
        const [statusText, statusColor] = waAutoStatusInfo(a.last_status);
        box.innerHTML = `
            <div style="padding:18px 20px">
                <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--t);cursor:${enableLocked ? 'not-allowed' : 'pointer'}">
                    <input type="checkbox" id="wa-auto-enabled" style="margin:0"
                           ${a.enabled ? 'checked' : ''} ${enableLocked ? 'disabled' : ''}>
                    开启自动更新
                </label>
                <div style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:12px;color:var(--t2)">
                    每
                    <input type="number" id="wa-auto-interval" step="1"
                           value="${Number(a.interval_hours) || Number(lim.default_interval_hours) || 12}"
                           min="${Number(lim.min_interval_hours) || 1}" max="${Number(lim.max_interval_hours) || 168}"
                           style="width:80px;padding:6px 8px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px">
                    小时检查一次
                    <span style="color:var(--t3)">（${Number(lim.min_interval_hours) || 1}–${Number(lim.max_interval_hours) || 168}）</span>
                </div>
                <div style="margin-top:12px;font-size:11.5px;color:var(--t3);line-height:1.7">
                    同步范围：<b>${escapeHtml(scopeText)}</b>（在「能力部署 → 能力使用场景」里调整）。
                    按这个范围会同步 <b>${resolved.length}</b> 项：
                    <span style="display:inline-block;max-height:66px;overflow-y:auto;vertical-align:top;
                                 color:var(--t2)">${escapeHtml(resolvedText)}</span>
                    <div style="margin-top:2px">已经是最新版本的会跳过，不会重复下载。</div>
                </div>
                <div style="margin-top:10px;padding:8px 10px;background:rgba(249,115,22,.08);
                            border:1px solid rgba(249,115,22,.35);border-radius:6px;
                            font-size:11.5px;color:var(--o);line-height:1.7">
                    与调试模式互斥：开启后不能进入调试；执行机上有调试分支时，这一轮自动更新会跳过。
                </div>
                ${debugActive ? `<div style="margin-top:8px;padding:8px 10px;background:rgba(239,68,68,.08);
                    border:1px solid rgba(239,68,68,.35);border-radius:6px;font-size:11.5px;
                    color:var(--r);line-height:1.7">检测到调试中的分支：${escapeHtml(branchText || '未知')}。
                    ${a.enabled
                        ? '自动更新本轮会跳过；可以直接关闭自动更新，或先「恢复正式版」。'
                        : '请先在「调试模式」里点「恢复正式版」，再开启自动更新。'}</div>` : ''}
                ${debug.checked === false ? `<div style="margin-top:8px;font-size:11.5px;color:var(--y);line-height:1.7">
                    无法确认调试状态（${escapeHtml(debug.error || '未知原因')}）：可以保存，但自动任务每轮会跳过，直到能读到状态。</div>` : ''}
                <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--bd);
                            font-size:11.5px;color:var(--t3);line-height:1.7">
                    上次自动更新：${a.last_at ? formatDateTime(a.last_at) : '还没跑过'}
                    ${a.last_status ? ` · <span style="color:${statusColor}">${statusText}</span>` : ''}
                    ${a.last_error ? `<div style="margin-top:3px;color:var(--t3);word-break:break-word">${escapeHtml(a.last_error)}</div>` : ''}
                </div>
                <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
                    <button class="btn btn-secondary" onclick="closeTcModal()">取消</button>
                    <button class="btn btn-primary" id="wa-auto-save" ${enableLocked ? 'disabled' : ''}
                            onclick="waSaveAutoUpdate(${Number(id)}, this)">保存</button>
                </div>
            </div>`;
    } catch (e) {
        box.innerHTML = `<div style="padding:20px;font-size:12px;color:var(--r)">${escapeHtml(e.message)}</div>`;
    }
}

async function waSaveAutoUpdate(id, btn) {
    const enabledEl = document.getElementById('wa-auto-enabled');
    const intervalEl = document.getElementById('wa-auto-interval');
    const enabled = !!(enabledEl && enabledEl.checked);
    const interval = Number(intervalEl && intervalEl.value);
    if (!Number.isInteger(interval) || interval <= 0) {
        showToast('间隔必须是整数小时', 'error');
        return;
    }
    if (btn) btn.disabled = true;
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/auto-update`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled, interval_hours: interval }),
        });
        const d = await resp.json();
        if (!resp.ok || !d.success) throw new Error(d.message || d.error || '保存失败');
        closeTcModal();
        showToast(enabled ? `已开启自动更新（每 ${interval} 小时）` : '已关闭自动更新', 'success');
        if (d.warning) showToast(d.warning, 'warning');
        await loadWorkspaceAgents();
    } catch (e) {
        showToast(e.message, 'error');
        if (btn) btn.disabled = false;
    }
}

/**
 * 折叠开关：展开时就顺便查一次，省一次点击。
 *
 * 展开状态写进 localStorage——整页渲染会重建 DOM，不记的话刷新后面板
 * 又缩回去，用户得重新勾一遍才知道自己刚才调试的是什么。
 */
function waToggleDebug(cb) {
    const box = cb.closest('.wa-debug');
    const body = box && box.querySelector('.wa-debug-body');
    if (!body) return;
    body.style.display = cb.checked ? 'block' : 'none';
    waWriteDebugUi({ open: !!cb.checked });
    if (cb.checked) waRefreshDebug(cb);
}

/** 面板里的一句话状态（绿色=正常、黄色=需要注意、红色=失败） */
function waDebugStep(box, text, color) {
    const el = box && box.querySelector('.wa-debug-step');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = color || 'var(--t3)';
}

function waDebugSetBusy(box, busy) {
    box.querySelectorAll('.wa-debug-body button').forEach(b => { b.disabled = !!busy; });
}

/**
 * 「检查分支」：调 GET /skills/debug?branch=…，把结果画成带勾选框的列表。
 *
 * 三态分组，和能力状态行一样：分支存在 + 调试中（绿）/ 分支存在（灰）/
 * 分支不存在（禁用）。默认全不勾——避免误点"拉取"把一堆技能一起换掉。
 */
async function waCheckDebugBranch(input) {
    const box = input.closest('.wa-debug');
    const list = box.querySelector('.wa-debug-list');
    const branch = String(input.value || '').trim();
    if (!branch) {
        list.innerHTML = '<div style="font-size:11px;color:var(--y)">先填分支名</div>';
        return;
    }
    const id = box.dataset.id;
    // 记住分支名：刷新后要回填，否则又得重打一遍
    waWriteDebugUi({ branch });
    list.innerHTML = '<div style="font-size:11px;color:var(--t3)">检查中…</div>';
    try {
        const scope = waScopeQuery(id);
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/debug`
            + `?branch=${encodeURIComponent(branch)}${scope ? `&${scope}` : ''}`);
        const d = await resp.json();
        if (!resp.ok || !d.success) throw new Error(d.message || d.error || '检查失败');
        waRenderDebugList(box, d, branch);
    } catch (e) {
        list.innerHTML = `<div style="font-size:11px;color:var(--r)">检查失败：${escHtml(e.message)}</div>`;
    }
}

/**
 * 画能力勾选列表。`results` 是后端按技能名逐个 ls-remote 的结果，
 * `state` 是当前调试标记（哪些能力正跑分支）。
 */
function waRenderDebugList(box, d, branch) {
    const list = box.querySelector('.wa-debug-list');
    const bySlug = {};
    for (const r of (d.results || [])) bySlug[r.slug] = r;
    const state = d.state || {};
    const cands = d.candidates || Object.keys(bySlug);
    const typeBySlug = {};
    for (const it of (d.items || [])) typeBySlug[it.slug] = it.type;
    if (!cands.length) {
        list.innerHTML = '<div style="font-size:11px;color:var(--t3)">当前使用场景没有可调试的条目</div>';
        return;
    }

    // 分支整体不可达时（执行机连不上 GitLab），每行都点上也没用，直接说原因
    if (d.branch_ok === false) {
        list.innerHTML = `<div style="font-size:11px;color:var(--r)">执行机无法访问能力仓库：`
            + `${escHtml(d.branch_error || '未知原因')}</div>`;
        return;
    }

    list.innerHTML = cands.map(slug => {
        const r = bySlug[slug];
        const dbg = state[slug];
        const exists = !!(r && r.exists);
        // 未知 = 后端没查这个技能（candidates 里有、results 里没有）：按不可选处理
        const unknown = !r;
        const disabled = !exists;
        const dbgBadge = dbg
            ? `<span style="font-size:10px;color:var(--g);border:1px solid var(--g);border-radius:4px;padding:0 4px">
                   调试中 ${escHtml(dbg.branch || '?')}@${escHtml(dbg.commit || '?')}</span>`
            : '';
        const missText = r && r.reason ? r.reason : '该分支不存在';
        const right = exists
            ? `<span style="font-size:11px;color:var(--t3);font-family:ui-monospace,Menlo,monospace">${escHtml(r.commit || '')}</span>`
            : `<span style="font-size:11px;color:var(--t3);max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escAttr(missText)}">${unknown ? '未检查' : escHtml(missText)}</span>`;
        return `<label style="display:flex;align-items:center;gap:6px;font-size:12px;
                    color:${disabled ? 'var(--t3)' : 'var(--t)'};cursor:${disabled ? 'default' : 'pointer'}">
            <input type="checkbox" class="wa-debug-pick" value="${escAttr(slug)}"
                   data-type="${typeBySlug[slug] === 'plugin' ? 'plugin' : 'skill'}"
                   ${disabled ? 'disabled' : ''} style="margin:0">
            <span style="flex:1">${escHtml(slug)}${typeBySlug[slug] === 'plugin' ? '（插件）' : ''}</span>
            ${dbgBadge}${right}
        </label>`;
    }).join('');
}

/**
 * 「刷新调试状态」：不带分支查一次，只更新状态行与徽章，不动勾选。
 *
 * 为什么单独一个按钮：调完分支、恢复完之后状态行需要立刻回写，
 * 但重新走"检查分支"会把用户已勾的选择清掉。
 */
/**
 * 页面渲染完的纠正：按执行机上的真实调试状态同步面板开合。
 *
 * 和 waRefreshDebug 的分工：
 *   - 这个只在渲染后跑一次，**不认用户意图**，只认事实。有能力在调试就展开，
 *     一个都没有就收起并把记住的 open 清掉。
 *   - waRefreshDebug 由用户操作触发，带 collapseWhenIdle 决定空闲时收不收。
 *
 * 为什么要分成两个：渲染时如果不看事实、只信 localStorage，恢复正式版后
 * 刷新页面就会出现"面板开着勾着、其实一个能力都不在调试"的假象。
 *
 * 查询失败时不做任何改动——宁可维持现状，也不要因为一次网络抖动
 * 把可能正在调试的面板错误地收起来。
 */
async function waSyncDebugPanel(id, cb) {
    const box = cb && cb.closest && cb.closest('.wa-debug');
    if (!box) return;
    try {
        const scope = waScopeQuery(id);
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/debug`
            + (scope ? `?${scope}` : ''));
        const d = await resp.json();
        if (!resp.ok || !d.success) return;
        const state = d.state || {};
        const slugs = Object.keys(state);
        const body = box.querySelector('.wa-debug-body');
        const stateEl = box.querySelector('.wa-debug-state');

        if (slugs.length) {
            cb.checked = true;
            if (body) body.style.display = 'block';
            if (stateEl) {
                stateEl.textContent = '调试中：' + slugs.map(s =>
                    `${s}（${state[s].branch || '?'}@${state[s].commit || '?'}）`).join('、');
                stateEl.style.color = 'var(--g)';
            }
            waWriteDebugUi({ open: true });
            // 有能力在调试：把它们的徽章画出来，用户一眼能看到是哪几个
            const input = box.querySelector('.wa-debug-branch');
            const branch = String((input && input.value) || '').trim();
            if (branch) waCheckDebugBranchQuietly(box, branch);
        } else {
            cb.checked = false;
            if (body) body.style.display = 'none';
            waWriteDebugUi({ open: false });
        }
    } catch (_) { /* 查询失败就不动面板 */ }
}

/**
 * 静默检查分支：和 waCheckDebugBranch 一样拉数据画列表，但不报错、不写
 * localStorage 的 branch（那是用户主动填才该记的）。
 */
async function waCheckDebugBranchQuietly(box, branch) {
    try {
        const id = box.dataset.id;
        const scope = waScopeQuery(id);
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/debug`
            + `?branch=${encodeURIComponent(branch)}${scope ? `&${scope}` : ''}`);
        const d = await resp.json();
        if (!resp.ok || !d.success) return;
        waRenderDebugList(box, d, branch);
    } catch (_) { /* 静默 */ }
}

/**
 * 刷新调试状态。
 *
 * `opts.collapseWhenIdle`：没有任何能力处于调试状态时，把整块收回去并忘掉
 * 展开状态。只在**操作完成后**（拉取/恢复）传 true —— 那时用户的意图是
 * "做完了，回到常态"。手动展开（用户就是想打开面板勾能力）和手动点刷新
 * 都不能传，否则一个空状态就把面板关掉了，用户根本没法开始调试。
 */
async function waRefreshDebug(trigger, opts) {
    const collapseWhenIdle = !!(opts && opts.collapseWhenIdle);
    const box = trigger.closest('.wa-debug');
    if (!box) return;
    const id = box.dataset.id;
    const input = box.querySelector('.wa-debug-branch');
    const branch = String((input && input.value) || '').trim();
    const stateEl = box.querySelector('.wa-debug-state');
    try {
        const scope = waScopeQuery(id);
        const qs = branch ? `?branch=${encodeURIComponent(branch)}${scope ? `&${scope}` : ''}`
            : (scope ? `?${scope}` : '');
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/debug${qs}`);
        const d = await resp.json();
        if (!resp.ok || !d.success) throw new Error(d.message || d.error || '查询失败');
        const state = d.state || {};
        const slugs = Object.keys(state);
        const typeBySlug = {};
        for (const it of (d.items || [])) typeBySlug[it.slug] = it.type;
        if (stateEl) {
            if (!slugs.length) {
                stateEl.textContent = '当前没有条目处于调试状态';
                stateEl.style.color = 'var(--t3)';
            } else {
                stateEl.textContent = '调试中：' + slugs.map(s =>
                    `${s}${state[s].type === 'plugin' || typeBySlug[s] === 'plugin' ? '（插件）' : ''}`
                    + `（${state[s].branch || '?'}@${state[s].commit || '?'}）`).join('、');
                stateEl.style.color = 'var(--g)';
            }
        }
        // 一个能力都不在调试状态了 → 把整块收回去，并忘掉上次的展开状态。
        //
        // 为什么必须这样：调试是临时旁路，常态就是收起。持久化只该服务
        // "刷新时如果还有能力在调试，保持展开"；恢复了却还开着勾着，
        // 看上去和"还在调试"没区别，那是最容易误判的画面。
        // 只在操作完成后（collapseWhenIdle）才自动收起：手动展开时用户
        // 正要去勾能力，此刻状态为空是正常的，不能把他刚打开的面板关掉。
        // 查询失败也不动它，否则一次网络抖动就把面板关了。
        if (!slugs.length && collapseWhenIdle) {
            const toggle = box.querySelector('.wa-debug-toggle');
            const body = box.querySelector('.wa-debug-body');
            if (toggle) toggle.checked = false;
            if (body) body.style.display = 'none';
            waWriteDebugUi({ open: false });
            return;
        }
        // 带了分支就顺手把勾选列表也画了（此时是首次展开，没有"已勾选择"要保护）
        if (branch && d.results) waRenderDebugList(box, d, branch);
    } catch (e) {
        if (stateEl) {
            stateEl.textContent = `查询调试状态失败：${e.message}`;
            stateEl.style.color = 'var(--r)';
        }
    }
}

/** 自动更新开着时点「拉取」：明确告知原因并打开自动更新设置 */
function waDebugNeedsAutoOff(id) {
    showToast('自动更新已开启，不能拉取调试分支；关掉自动更新后再拉取', 'warn');
    waOpenAutoUpdateDialog(id);
}

/** 「拉取到执行机」：把勾选的能力拉成当前分支 */
async function waInstallDebug(trigger) {
    const box = trigger.closest('.wa-debug');
    const branch = String(box.querySelector('.wa-debug-branch').value || '').trim();
    const slugs = [...box.querySelectorAll('.wa-debug-pick:checked')].map(n => n.value);
    if (!branch) { waDebugStep(box, '先填分支名', 'var(--y)'); return; }
    if (!slugs.length) { waDebugStep(box, '至少勾选一个能力', 'var(--y)'); return; }
    if (!confirm(`把 ${slugs.length} 个能力切换成分支 ${branch}？\n\n`
        + slugs.map(s => '  · ' + s).join('\n')
        + '\n\n验证完记得点「恢复正式版」，否则会一直跑分支代码。')) return;

    const id = box.dataset.id;
    waDebugSetBusy(box, true);
    waDebugStep(box, `正在拉取 ${branch} …`, 'var(--t3)');
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/debug`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slugs, branch, tags: waScopeTags(Number(id)) }),
        });
        const d = await resp.json();
        const r = d.result || {};
        const done = (r.installed || []).map(i => `${i.slug}@${i.commit}`);
        const failed = (r.failures || []);

        if (!d.success) {
            // 部分成功也要列清楚：成了哪几个、哪几个失败、为什么
            const bits = [];
            if (done.length) bits.push(`已切换：${done.join('、')}`);
            if (failed.length) {
                bits.push('失败：' + failed.map(f =>
                    `${f.slug}（${String(f.detail || '').split('\n')[0] || '未知原因'}）`).join('；'));
            }
            waDebugStep(box, '✗ ' + (d.message || bits.join('；') || d.error || '拉取失败'), 'var(--r)');
            if (bits.length) box.querySelector('.wa-debug-state').textContent = bits.join(' ｜ ');
        } else {
            waDebugStep(box, `✓ 已切换到 ${branch}：${done.join('、') || '（无变化）'}`, 'var(--g)');
        }
        // 已经切过去的能力不用再勾着：勾选框的含义是"下次点按钮要对它做什么"。
        // 清掉后紧接着的刷新会按标记文件重画列表，把它们的"调试中"徽章显示出来。
        // 失败的那几个保持原样（还勾着），方便用户改分支后直接重试。
        const switched = new Set((r.installed || []).map(i => i.slug));
        box.querySelectorAll('.wa-debug-pick').forEach(n => {
            if (switched.has(n.value)) n.checked = false;
        });
        await waRefreshDebug(trigger);
        // 换过代码后能力版本/状态都变了，状态行重查一次
        const st = box.closest('.wa-item')?.querySelector('.wa-skill-status[data-id]');
        if (st) refreshWorkspaceSkillStatus(Number(st.dataset.id), st);
    } catch (e) {
        waDebugStep(box, `✗ ${e.message}`, 'var(--r)');
    } finally {
        waDebugSetBusy(box, false);
    }
}

/** 「恢复正式版」：勾选项恢复；一个都没勾就问是否全部恢复 */
async function waRestoreDebug(trigger) {
    const box = trigger.closest('.wa-debug');
    let slugs = [...box.querySelectorAll('.wa-debug-pick:checked')].map(n => n.value);
    const scope = slugs.length ? `勾选的 ${slugs.length} 个能力` : '本工作区能力组里处于调试中的能力';
    if (!confirm(`恢复${scope}的正式版？\n\n会删掉调试目录（连同 .debug-branch.json），再从 skillhub 重新安装。`
        + (slugs.length ? '' : '\n\n（只处理处于调试状态的能力，其他不会被动）'))) return;

    const id = box.dataset.id;
    waDebugSetBusy(box, true);
    waDebugStep(box, '正在恢复正式版…', 'var(--t3)');
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/skills/debug/restore`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // 空数组 = 恢复全部，后端按能力组全量处理
            body: JSON.stringify({ slugs: slugs.length ? slugs : [] }),
        });
        const d = await resp.json();
        if (!d.success) {
            waDebugStep(box, `✗ ${d.message || d.error || '恢复失败'}`, 'var(--r)');
        } else {
            const r = d.result || {};
            const removed = (r.removed || []);
            const msg = removed.length
                ? `✓ 已恢复：${removed.join('、')}`
                : '没有能力处于调试状态，未做修改';
            waDebugStep(box, msg, removed.length ? 'var(--g)' : 'var(--t3)');
            // 恢复掉的能力已经不在调试状态了，把它们的勾去掉。
            // 用遍历匹配而不是拼 CSS 选择器：slug 来自页面数据，
            // 拼进 `[value="…"]` 一旦含引号就会抛 SyntaxError。
            const gone = new Set(removed);
            box.querySelectorAll('.wa-debug-pick').forEach(n => {
                if (gone.has(n.value)) n.checked = false;
            });
        }
        // 恢复完就该回到常态：如果已经有能力全恢复了，这次刷新会把整块收起。
        // 还有别的能力在调试时它不会收，用户能继续看到那些能力的徽章。
        await waRefreshDebug(trigger, { collapseWhenIdle: true });
        const st = box.closest('.wa-item')?.querySelector('.wa-skill-status[data-id]');
        if (st) refreshWorkspaceSkillStatus(Number(st.dataset.id), st);
    } catch (e) {
        waDebugStep(box, `✗ ${e.message}`, 'var(--r)');
    } finally {
        waDebugSetBusy(box, false);
    }
}

function renderWorkspaceAgents() {
    if (!workspaceAgents.length) {
        return '<div style="font-size:13px;color:var(--t3)">还没有工作区。在下方新建——新建工作区就是新建一个 agent。</div>';
    }
    // nav.js 把登录用户挂在 window.currentUser 上；工号是 userid，不是 name
    const cu = window.currentUser;
    const me = cu ? String(cu.userid || cu.name || cu.username || '') : null;
    return workspaceAgents.map(w => {
        const rt = w.my_runtime || null;
        // 「已就绪 / 初始化失败 / 未初始化」描述的是**我的执行机**，
        // 所以移到下面那个区块的标题上——放在卡片顶部会让它看起来像模板的属性。
        const runtimeBadge = w.ready
            ? `<span style="font-size:11px;color:var(--g);border:1px solid var(--g);border-radius:4px;padding:0 5px">${escapeHtml(rt.cloud_ip || '已就绪')}</span>`
            : (rt && rt.init_status === 'failed'
                ? '<span style="font-size:11px;color:var(--r);border:1px solid var(--r);border-radius:4px;padding:0 5px">初始化失败</span>'
                : '<span style="font-size:11px;color:var(--t3);border:1px solid var(--bd);border-radius:4px;padding:0 5px">未初始化</span>');
        const builtinBadge = w.is_builtin
            ? '<span style="font-size:11px;color:var(--c);border:1px solid var(--c);border-radius:4px;padding:0 5px">预置</span>'
            : '';
        // 改**模板**：属主或创建人；删：预置一律不行，其他只有创建人
        const mine = me && (String(w.owner_id || '') === String(me)
            || String(w.created_by || '') === String(me));
        const canModify = !!mine;
        const canDelete = !!mine && !w.is_builtin;
        // 部署范围：模板里出现过的标签 + 当前已选（服务端配置，页面只缓存）
        const scopeTags = waAllTags(w);
        waSetScopeTags(w.id, (w.my_runtime && w.my_runtime.scope_tags) || []);
        const selectedScope = waScopeTags(w.id);
        const shownTags = waScopeChips(w, selectedScope);
        // 改**我这台执行机**：模板属主管不着。这些操作写的是
        // ops_workspace_agent_runtime 里我自己那条（技能装到我的机器、
        // token 注进我的 config.toml），后端也只按 (工号, 工作区) 定位，
        // 套模板属主判断会让「用别人创建的预置模板」的人永远没法重试。
        //
        // 注意：**不能**用 `!!rt` 判定。配凭据发生在初始化之前，那时还没有
        // 运行时记录，而"配不了凭据 → 初始化不了 → 没有记录 → 配不了"正好
        // 是个死循环（这就是"环境变量缺指引、无从下手"的根因）。
        // 凭据存在平台库、以 (工号, 工作区) 为键，给任何人配自己的都安全。
        const canOperateMyRuntime = !!me;

        // items 带类型与标签；老接口只有 skills 时就地补成技能、无标签
        const itemList = Array.isArray(w.items) && w.items.length
            ? w.items
            : (w.skills || []).map(s => ({ slug: s, type: 'skill', tags: [] }));
        const skillCount = itemList.filter(it => it.type !== 'plugin').length;
        const pluginCount = itemList.length - skillCount;
        const groupSummary = itemList.length
            ? `（${skillCount} 个技能${pluginCount ? ` · ${pluginCount} 个插件` : ''}）`
            : '';
        // 一行一个条目，列对齐；操作只在悬停/键盘聚焦时出现，避免每项挂三个文字按钮
        const skillChips = itemList.length
            ? `<div class="wa-skill-list">${itemList.map(it => {
                const isPlugin = it.type === 'plugin';
                const kind = isPlugin ? '插件' : '技能';
                const other = isPlugin ? '技能' : '插件';
                const tags = Array.isArray(it.tags) ? it.tags : [];
                const shown = tags.slice(0, 2);
                const more = tags.length - shown.length;
                const tagHtml = shown.map(t => `<span class="wa-tag">${escapeHtml(t)}</span>`).join('')
                    + (more > 0
                        ? `<span class="wa-tag wa-tag-more" title="${waEscAttr(tags.join('、'))}">+${more}</span>`
                        : '');
                const typeEl = canModify
                    ? `<button type="button" class="wa-type ${isPlugin ? 'is-plugin' : 'is-skill'} is-editable"
                              onclick="toggleWorkspaceItemType(this)"
                              title="当前按${kind}安装；点击改为${other}">${kind}</button>`
                    : `<span class="wa-type ${isPlugin ? 'is-plugin' : 'is-skill'}"
                              title="安装类型：${kind}">${kind}</span>`;
                const tools = canModify
                    ? `<span class="wa-skill-tools">
                         <button type="button" class="wa-icon-btn" onclick="editWorkspaceSkillTags(this)"
                                 title="设置使用场景（说明它用在哪里）" aria-label="设置使用场景">✎</button>
                         <button type="button" class="wa-icon-btn wa-skill-remove"
                                 onclick="removeWorkspaceSkill(this,'${escapeHtml(it.slug)}')"
                                 title="从能力组移除" aria-label="移除">×</button>
                       </span>` : '';
                return `<div class="wa-skill-row" data-slug="${escapeHtml(it.slug)}"
                             data-type="${isPlugin ? 'plugin' : 'skill'}"
                             data-tags="${escapeHtml(tags.join(','))}">
                            ${typeEl}
                            <span class="wa-skill-name" title="${waEscAttr(it.slug)}">${escapeHtml(it.slug)}</span>
                            <span class="wa-tags">${tagHtml}</span>
                            ${tools}
                        </div>`;
            }).join('')}</div>`
            : '<span style="font-size:12px;color:var(--t3)">（空）</span>';

        // ---- 自动更新与卡片摘要 ----
        // 数据来自 shapeRuntime，不需要额外请求；配置入口统一走弹窗。
        const autoOn = !!(rt && rt.auto_update_enabled);
        const autoInterval = rt && rt.auto_update_interval_hours
            ? Number(rt.auto_update_interval_hours) : 12;
        // 调试中自动更新会被跳过：按钮显示“暂停”，别让人以为它在跑
        const autoPaused = autoOn && rt && rt.auto_update_last_status === 'skipped_debug';
        const autoLabel = !autoOn ? '关'
            : (autoPaused ? '暂停（调试中）' : `开 · ${autoInterval}h`);
        // 折叠后的机器信息摘要：把最常看的四个值放 summary 上，别让人以为信息丢了
        const machSummary = [
            (rt && rt.cloud_ip) || '—',
            `codex ${(rt && rt.codex_version) || '—'}`,
            `cs-cloud ${(rt && rt.cs_cloud_version) || '—'}`,
            `上次初始化 ${rt && rt.last_init_at ? formatDateTime(rt.last_init_at) : '—'}`,
        ].join(' · ');
        // 环境变量绑定完成情况：平台提供的变量算已就绪，其余看有没有选凭据
        const requiredVars = w.required_env_vars || [];
        const myBindings = (w.my_runtime && w.my_runtime.env_bindings) || [];
        const boundCount = requiredVars.filter(req => req.source === 'platform'
            || myBindings.some(b => b && b.env_var === req.env_var && b.host)).length;
        const envAllBound = requiredVars.length > 0 && boundCount >= requiredVars.length;

        // 默认 agent：codex 装着不等于会被用。cs-cloud 内置默认是 csc，
        // 若基线不对，所有会话都跑在 csc 上——能力不加载、注入的环境变量全部落空。
        // 作为机器信息表格的一行，带状态色，操作按钮放在值那一格。
        const bl = rt && rt.agent_baseline;
        const isCodex = bl && bl.agent === 'codex';
        const blColor = !bl ? 'var(--t3)' : (isCodex ? 'var(--g)' : 'var(--r)');
        const blText = !bl
            ? '未检查'
            : (isCodex ? `codex${bl.changed ? '（本次已纠正）' : ''}` : `${bl.agent} ⚠ 不是 codex`);
        // 值哪来的、什么时候更新，容易让人困惑，收进小 i 悬停说明里
        const blHint = !bl
            ? '这台机器还没检查过默认 agent（cs-cloud 内置默认是 csc，不是 codex）。'
                + '点「检查」读当前值并存库；点「初始化/刷新」会顺带纠正。'
            : (isCodex
                ? `${bl.checked_at ? '上次检查于 ' + formatDateTime(bl.checked_at) + '，' : ''}`
                    + '已存库。机器配置可能后来被改过，可再点「检查」。'
                : `${bl.checked_at ? '上次检查于 ' + formatDateTime(bl.checked_at) + '，' : ''}`
                    + '所有会话跑在 ' + (bl.agent || '该 agent') + ' 上，能力和注入的变量不会生效。'
                    + '点「初始化/刷新」会改回 codex。');
        const blRowHtml = rt ? `<tr class="wa-agent-baseline" data-wa-id="${w.id}">
                <td style="padding:5px 10px;color:var(--t3);border-top:1px solid var(--bd);
                           white-space:nowrap;vertical-align:top">cs-cloud 默认 agent</td>
                <td style="padding:5px 10px;border-top:1px solid var(--bd)">
                    <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">
                        <code class="wa-agent-baseline-val" style="color:${blColor}">${escapeHtml(blText)}</code>
                        <!-- 说明收进小 i，鼠标悬停才展开，避免常驻小字把表格撑高 -->
                        <span class="wa-agent-baseline-info" title="${escapeHtml(blHint)}"
                              style="display:inline-flex;align-items:center;justify-content:center;
                                     width:14px;height:14px;border-radius:50%;border:1px solid var(--bd);
                                     color:var(--t3);font-size:10px;line-height:1;cursor:help;
                                     flex-shrink:0;font-style:normal;user-select:none">i</span>
                        <button type="button" class="btn btn-secondary" style="padding:1px 6px;font-size:11px"
                                onclick="checkAgentBaseline(${w.id}, this)"
                                title="检查并记录：SSH 到执行机执行 config agent 读当前值，不纠正、不重启；结果存入记录，刷新后仍可见">检查</button>
                        <button type="button" class="btn btn-secondary" style="padding:1px 6px;font-size:11px"
                                onclick="restartAgentOnHost(${w.id}, this)"
                                title="重启执行机上的 codex 子进程，让它重读配置。当前正在跑的会话会中断；daemon 不受影响">重启 codex</button>
                        <button type="button" class="btn btn-secondary" style="padding:1px 6px;font-size:11px;color:var(--r);border-color:var(--r)"
                                onclick="repairAgentHost(${w.id}, this)"
                                title="执行机异常时用：升级 cs-cloud → 纠正默认 agent 为 codex → 重启 codex → 重启 daemon。最后一步会让该机器所有会话中断。任一步失败即停止并报告">修复</button>
                    </span>
                </td>
            </tr>` : '';

        // 我的执行机：运行时记录里的字段，用两列表格摆出来。
        // 之前是若干行 flex，键和值只靠颜色区分，字段一多就分不清哪行是表头、
        // 哪行是内容；表格有明确的行列与表头底色，好扫读。
        const rtTable = rt ? `<table class="wa-runtime-table"
                style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:10px;
                       border:1px solid var(--bd);border-radius:6px;overflow:hidden">
            <thead>
                <tr style="background:var(--surface-3)">
                    <th style="text-align:left;padding:5px 10px;font-weight:600;color:var(--t2);
                               width:110px;white-space:nowrap;border-bottom:1px solid var(--bd)">项目</th>
                    <th style="text-align:left;padding:5px 10px;font-weight:600;color:var(--t2);
                               border-bottom:1px solid var(--bd)">
                        <span style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                            值
                            <button type="button" class="btn btn-secondary"
                                    style="padding:1px 6px;font-size:11px;font-weight:400"
                                    onclick="waRefreshTools(${w.id}, this)"
                                    title="SSH 探测 codex / cs-cloud 当前版本并更新此表，不重做初始化、不动技能">刷新信息</button>
                        </span>
                    </th>
                </tr>
            </thead>
            <tbody>
            ${[
                ['执行机 IP', rt.cloud_ip],
                ['设备 ID', rt.device_id],
                ['Daemon ID', rt.daemon_id],
                ['工作空间 ID', rt.workspace_id],
                ['工作空间名', rt.workspace_name],
                ['工作空间路径', rt.workspace_path],
                // 客户端版本：技能装到 ~/.codex/skills 依赖 codex 后端，版本太旧会出怪问题
                ['codex 版本', rt.codex_version],
                ['cs-cloud 版本', rt.cs_cloud_version],
                ['版本检测', rt.tools_checked_at ? formatDateTime(rt.tools_checked_at) : null],
                ['上次初始化', rt.last_init_at ? formatDateTime(rt.last_init_at) : null],
            ].map(([k, v]) => `<tr>
                    <td style="padding:5px 10px;color:var(--t3);border-top:1px solid var(--bd);
                               white-space:nowrap;vertical-align:top">${k}</td>
                    <td style="padding:5px 10px;border-top:1px solid var(--bd);word-break:break-all">
                        <code style="color:${v ? 'var(--t)' : 'var(--y)'}">${escapeHtml(v || '—')}</code>
                    </td>
                </tr>`).join('')}
            ${blRowHtml}
            </tbody>
        </table>` : '';

        return `
        <div class="wa-item" data-id="${w.id}" data-builtin="${w.is_builtin ? '1' : '0'}" data-skills="${escapeHtml((w.skills || []).join(','))}"
             style="margin-bottom:14px;border:1px solid var(--bd);border-radius:12px;background:var(--surface-2);overflow:hidden">
            <div style="padding:12px 16px;background:var(--surface-3);border-bottom:1px solid var(--bd);display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
                <div style="flex:1;min-width:0">
                    <div style="font-size:15px;color:var(--t);display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <strong>${escapeHtml(w.name)}</strong>${builtinBadge}
                    </div>
                    <div style="font-size:12px;color:var(--t3);margin-top:5px">
                        路径: <code>${escapeHtml(w.work_path)}</code>
                        · 使用者: <code>${w.user_count || 0}</code> 人
                    </div>
                </div>
                ${canDelete ? `<button class="btn btn-secondary" onclick="deleteWorkspaceAgent(this)" style="padding:4px 10px;font-size:12px;color:var(--r);flex-shrink:0">删除模板</button>` : ''}
            </div>

            <!-- ① 公共模板：全平台共用，改了所有人都变。
                 用蓝色左色条 + 冷色底，和下面「我的执行机」的绿色左色条区分开——
                 之前两块只差 padding，看不出谁是"所有人的"、谁是"我的机器的"。 -->
            <div style="padding:12px 16px 12px 14px;background:var(--surface-1);
                        border-left:3px solid var(--c);border-bottom:1px solid var(--bd)">
                <!-- 分块标题：全区域里仅次于卡片名的层级。
                     之前这里只有 11px 的小标签，比下面的「技能组」(12px) 还小，
                     层级倒置，看不出哪块是哪块。 -->
                <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:12px;flex-wrap:wrap">
                    <span style="font-size:14px;color:var(--c);font-weight:600">公共模板</span>
                    <span style="font-size:11px;color:var(--t3)">所有使用者共用这一份 · 改了影响所有人</span>
                    <span style="font-size:11px;color:var(--t3);margin-left:auto">
                        ${w.owner_id ? `维护人 <code>${escapeHtml(w.owner_id)}</code>` : ''}
                        ${!w.owner_id && w.created_by ? `创建人 <code>${escapeHtml(w.created_by)}</code>` : ''}
                    </span>
                </div>
                <div class="wa-group-head">
                    <span>能力组</span>
                    <span class="wa-group-count">${groupSummary}</span>
                </div>
                <div class="wa-skill-wrap" style="margin-bottom:${canModify ? '8px' : '0'}">
                    ${skillChips}
                </div>
                <!-- 次要配置收进折叠区：能力 chips 是主信息，增删和变量声明按需展开 -->
                <details class="wa-fold">
                    <summary>模板配置（添加能力 / 变量需求 ${requiredVars.length} 项）</summary>
                    <div class="wa-fold-body">
                        ${canModify ? `<div style="display:flex;gap:6px;align-items:center">
                            <input type="text" class="wa-skill-input" placeholder="能力名（hub slug），回车添加"
                                   style="flex:1;max-width:280px;padding:5px 10px;background:var(--surface-3);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:12px"
                                   onkeydown="if(event.key==='Enter'){event.preventDefault();addWorkspaceSkill(this);}"
                                   onblur="checkWorkspaceSkill(this)">
                            <button class="btn btn-secondary" onclick="addWorkspaceSkill(this.previousElementSibling)" style="padding:5px 12px;font-size:12px">+ 添加</button>
                            <span class="wa-skill-hint" style="font-size:11px;color:var(--t3)"></span>
                        </div>` : ''}
                        <div style="font-size:11px;color:var(--t3);margin-top:6px">
                            当前只支持在
                            <a href="${SHENMA_WORKFLOW_WEB_URL}" target="_blank" rel="noopener noreferrer"
                               style="color:var(--c);text-decoration:none">shenma 工作流 web</a>
                            上已添加的能力（填能力 slug）。
                        </div>
                        ${canModify ? '' : `<div style="font-size:11px;color:var(--t3);margin-top:6px">
                            你不是维护人，能力组不可改（请联系上面的维护人）。
                        </div>`}

                        <!-- 环境变量需求是模板的另一小块，用分隔线与技能组并列 -->
                        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--bd)">
                            ${renderWorkspaceEnvMapSection(w, canModify)}
                        </div>
                    </div>
                </details>
            </div>

            <!-- ② 我的执行机：只有你自己那台机器有，跟公共模板无关 -->
            <div style="padding:12px 16px 12px 14px;background:var(--surface-2);
                        border-left:3px solid var(--g)">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
                    <span style="font-size:14px;color:var(--g);font-weight:600">我的执行机</span>
                    <span style="font-size:11px;color:var(--t3)">只在你自己的机器上生效 · 不影响他人</span>
                    <span style="margin-left:auto;display:flex;align-items:center;gap:8px">${runtimeBadge}</span>
                </div>

                <!-- ②-1 机器信息 -->
                <div style="font-size:12px;color:var(--t2);font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:8px">
                    机器信息
                    <button class="btn btn-secondary" onclick="initWorkspaceAgentRuntime(this)" style="padding:2px 8px;font-size:11px;font-weight:400">${rt ? '重新连接/初始化' : '在我的执行机上初始化'}</button>
                </div>
                ${rt ? `<details class="wa-fold wa-mach">
                    <summary>${escapeHtml(machSummary)}</summary>
                    <div class="wa-fold-body">${rtTable}</div>
                </details>` : ''}
                ${rt && rt.init_error ? `<div style="font-size:12px;color:var(--r);margin-top:6px">⚠️ ${escapeHtml(rt.init_error)}</div>` : ''}
                ${!rt ? `<div style="font-size:11px;color:var(--t3);line-height:1.7">
                    还没有在你自己的机器上初始化过这个工作区，所以这里没有运行信息。
                    点上面的按钮连一台机器，这些字段（IP、设备 ID、版本）才会出现。
                </div>` : ''}

                <!-- ②-2 能力部署：把模板里的能力组同步到这台机器 -->
                ${rt && rt.init_status === 'ok' && (w.skills || []).length ? `
                <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--bd)">
                    <div style="font-size:12px;color:var(--t2);font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        能力部署
                        <button class="btn btn-secondary" style="padding:2px 8px;font-size:11px;font-weight:400"
                                onclick="syncWorkspaceSkills(${w.id}, this)"
                                title="SSH 到这台执行机，用 cs-cloud skillhub 安装/升级能力组里的技能与插件">↻ 更新能力到执行机</button>
                        <button class="btn btn-secondary wa-auto-btn${autoOn ? (autoPaused ? ' is-paused' : ' is-on') : ''}"
                                style="padding:2px 8px;font-size:11px;font-weight:400"
                                onclick="waOpenAutoUpdateDialog(${w.id})"
                                title="定时把模板能力组同步到这台执行机；与调试模式互斥"
                        >自动更新 ${autoLabel}</button>
                        <span class="wa-sync-hint" style="font-size:11px;color:var(--t3);font-weight:400"></span>
                    </div>
                    <div class="wa-scope-tags" data-id="${w.id}">
                        <span class="wa-scope-label">能力使用场景</span>
                        ${shownTags.length ? shownTags.map(t => `<button type="button"
                                class="wa-scope-tag${selectedScope.includes(t) ? ' is-on' : ''}"
                                data-tag="${waEscAttr(t)}"
                                title="${scopeTags.includes(t) ? '' : '模板里已经没有这个标签，点一下可取消选择'}"
                                onclick="waToggleScopeTag(this)">${escapeHtml(t)}</button>`).join('')
                            : '<span style="font-size:11px;color:var(--t3)">模板里的条目还没设置使用场景（在公共模板的条目上点 ✎ 可添加）</span>'}
                        <span class="wa-scope-hint">${selectedScope.length ? `已选：${selectedScope.join('、')}` : '未选使用场景 = 全部'}</span>
                    </div>
                    <label style="display:flex;align-items:center;gap:5px;font-size:11px;color:var(--t3);cursor:pointer;margin-bottom:6px"
                           title="只影响「更新能力到执行机」：勾选后即使本机版本与平台一致，也会重新下载并覆盖安装">
                        <input type="checkbox" class="wa-force" data-id="${w.id}" style="margin:0">
                        强制覆盖（即使已是最新版本也重新下载）
                    </label>
                    <div class="wa-sync-progress" data-id="${w.id}" style="display:none;margin-bottom:6px">
                        <div style="height:3px;background:var(--bd);border-radius:2px;overflow:hidden">
                            <div class="wa-sync-bar" style="height:100%;width:0;background:var(--c);transition:width .3s"></div>
                        </div>
                        <div class="wa-sync-step" style="font-size:11px;color:var(--t3);margin-top:3px"></div>
                    </div>
                    <div class="wa-skill-status" data-id="${w.id}"
                         style="font-size:11px;color:var(--t3)">能力状态：检查中…</div>
                    ${waDebugPanelHtml(w)}
                </div>` : ''}

                <!-- ②-3 环境变量：模板声明 → 我在本机选凭据 → 按类型注入 -->
                <!--
                    条件从 w.ready（初始化成功后才显示）改为"模板声明了变量就显示"。
                    原来配凭据这件事被藏在初始化成功之后，顺序是反的：
                    用户正因为没配凭据才初始化不成功，于是永远看不到该配什么，
                    形成死循环（"这里缺指引，不知道上哪儿加什么 token"就是这么来的）。
                    未就绪时引导里会说明"配好后点初始化"，路径仍然清楚。
                -->
                ${requiredVars.length ? `<details class="wa-fold"${envAllBound ? '' : ' open'}
                        style="margin-top:14px;padding-top:12px;border-top:1px solid var(--bd)">
                    <summary>环境变量（已配 ${boundCount}/${requiredVars.length}）</summary>
                    <div class="wa-knowledge wa-fold-body" data-id="${w.id}">
                        <div style="font-size:11px;color:var(--t3);margin-bottom:8px">
                            为需要的变量各选一条你的凭据（可只配用得上的，留空的不会注入），
                            平台按模板声明的注入方式落到这台机器
                            ${w.ready ? '' : '<br><span style="color:var(--y)">这台机器还没初始化成功——先在上面配好凭据并点「在我的执行机上初始化」，注入才会生效。</span>'}
                        </div>
                        ${knowledgeInjectBlock(w, canOperateMyRuntime)}
                    </div>
                </details>` : ''}
            </div>
        </div>`;
    }).join('');
}

/**
 * 已保存的凭据列表（映射下拉用）。
 * `null` = 还没加载；`[]` = 加载过但确实没有凭据。两者提示不同，别混用。
 */
let envMapCredentials = null;

/** 拉一次凭据列表给映射下拉用；失败就保持 null，下拉会显示"加载中/失败"。 */
async function loadEnvMapCredentials(force) {
    if (envMapCredentials && !force) return envMapCredentials;
    try {
        const r = await fetch(`${API_BASE}/api/credentials`);
        const d = await r.json();
        envMapCredentials = Array.isArray(d.credentials) ? d.credentials : [];
    } catch (_) {
        envMapCredentials = null;
    }
    return envMapCredentials;
}

/** 本页只用到这两个转义：文本进 HTML、值进属性。 */
function escAttr(v) {
    return escHtml(v).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * **模板侧**的「需要哪些环境变量」编辑器。
 *
 * 这是**平台不认识技能**的关键：平台不知道某个技能要读什么变量名，
 * 由模板维护人声明"这组技能需要 OPS_WIKI_TOKEN 等变量"。可声明多条。
 * 这里**没有凭据**——模板是所有人共用的，凭据是每个人自己的。
 *
 * @param {string} scope 'new' = 新建表单，'edit:<id>' = 编辑某个工作区
 * @param {Array}  list  已有的变量声明 [{env_var, description}]
 */
function renderEnvMapEditor(scope, list) {
    const items = list || [];
    // 一条都没有时先给一个空行：加号就挂在它后面，不用"先找加号再加行"
    const rows = items.length
        ? items.map((m, i) => envMapRowHtml(scope, m, i, i === items.length - 1)).join('')
        : envMapRowHtml(scope, {}, 0, true);
    return `
        <div class="wa-envmap" data-scope="${scope}">
            <div class="wa-envmap-rows" data-scope="${scope}"
                 style="display:flex;flex-direction:column;gap:4px">${rows}</div>
        </div>`;
}

/** 加号只出现在最后一行；增删之后重排一次，保证它跟着末行走。 */
function syncEnvMapAddSlot(box) {
    if (!box) return;
    const rows = [...box.querySelectorAll('.wa-envmap-row')];
    rows.forEach((row, i) => {
        const last = i === rows.length - 1;
        const add = row.querySelector('.wa-envmap-add');
        const spacer = row.querySelector('.wa-envmap-spacer');
        if (last && !add) {
            const b = document.createElement('button');
            b.className = 'wa-envmap-add';
            b.style.cssText = 'width:24px;height:24px;padding:0;flex-shrink:0;line-height:1;'
                + 'background:none;border:none;cursor:pointer;font-family:inherit;font-size:16px;color:var(--c)';
            b.title = '再加一个变量';
            b.textContent = '+';
            b.setAttribute('onclick', `addEnvMapRow('${box.dataset.scope}')`);
            if (spacer) spacer.replaceWith(b); else row.appendChild(b);
        } else if (!last && add) {
            add.remove();
            const s = document.createElement('span');
            s.className = 'wa-envmap-spacer';
            s.style.cssText = 'width:24px;flex-shrink:0';
            row.appendChild(s);
        }
    });
}

/**
 * 模板侧一行 = 一个**变量声明**（变量名 + 用途说明）。**不含凭据**。
 *
 * 模板是所有人共用的，凭据是每个人的。模板里写死"用哪条凭据"等于把某个人的
 * 凭据塞进公共配置，换个人用就得改模板、影响所有人。所以模板只说"需要什么"。
 */
/**
 * 注入方式（type）的四种取值与短名。
 *
 * 为什么在模板声明时就定类型：同一个变量名在不同技能里要落到不同位置
 * （codex 配置 / 一个文件 / git 凭据 / 系统 profile）。让模板说清楚，
 * 使用方就只管"用我的哪条凭据"，不必再理解这些落点的差别。
 */
/**
 * 模板声明时的类型下拉。
 *
 * 短名必须与后端 `describe().label` 一致（后端是单一来源）：
 * 「环境变量」不告诉人这是给 codex 的；「系统变量」听着像另一样 OS 环境变量，
 * 它其实是系统级 / 登录 shell 的环境变量。这两个含糊叫法已改。
 */
const ENV_INJECT_TYPES = [
    { value: 'codex_env', label: 'codex 环境变量', title: '写进 codex 的 [shell_environment_policy.set]，'
        + 'codex 拉起技能子进程时施加。需重启 codex（不影响 daemon）。' },
    { value: 'file', label: '凭据文件', title: '写成一个文件（权限 600），技能按约定路径读取。'
        + '写文件即生效，不用重启。需要指定路径。' },
    { value: 'git_config', label: 'git 凭据', title: '写 ~/.git-credentials 并确保 credential.helper=store，'
        + '执行机上的 git clone/push 自动带凭据。不用重启。' },
    { value: 'system_env', label: '系统环境变量', title: '写 /etc/profile.d，对新的登录 shell 生效。'
        + '⚠ codex 继承的是 daemon 环境，必须重启 daemon 才生效，会中断该机器所有会话。' },
];

/**
 * 变量值的来源。与「注入方式」（type）正交：
 *   credential — 使用者各自选一条凭据（GitLab token 之类），平台去库里取；
 *   platform   — 平台按 aTrust 登录态直接给值，不需要任何人配置。
 */
const ENV_SOURCES = [
    { value: 'credential', label: '凭据', title: '使用者各自选一条凭据，平台从凭据库取 secret 写进去' },
    { value: 'platform', label: '平台提供', title: '由平台按 aTrust 登录态直接给值，无需配置凭据' },
];

/** 平台可提供的字段（与后端 system_identity.PLATFORM_FIELDS 保持一致）。 */
const PLATFORM_FIELDS = [
    { value: 'employee_name', label: '姓名' },
    { value: 'employee_id', label: '工号' },
    { value: 'employee_email', label: '邮箱' },
    { value: 'employee_group', label: '所属组' },
];

/**
 * type → 短名。**优先用后端下发的 label**（status.types），
 * 拿不到时退回本地这张静态表（模板编辑区在还没查状态时也要能显示）。
 */
function envTypeLabel(type, types) {
    if (types && types[type] && types[type].label) return types[type].label;
    const t = ENV_INJECT_TYPES.find(x => x.value === type);
    return t ? t.label : (type || 'codex 环境变量');
}

/**
 * type → 落点。
 *
 * 优先用后端下发的 `types[type].target`；首屏还没查到状态时退回本地这张表
 * （**必须是真实落点，不能返回类型短名**——那会让「落点」列显示成「git 凭据」）。
 */
const ENV_TYPE_TARGETS = {
    codex_env: '~/.codex/config.toml 的 [shell_environment_policy.set]',
    git_config: '~/.git-credentials',
    system_env: '/etc/profile.d/dfx-ops-console-env.sh',
};
function envTypeTarget(type, req, types) {
    // file 的落点是这条声明自己的 path
    if (type === 'file') return (req && req.path) || '模板指定的路径';
    const t = types && types[type];
    if (t && t.target) return t.target;
    return ENV_TYPE_TARGETS[type] || '—';
}

/** type → 是否危险（前端据此加警示）。system_env 要 daemon 重启。 */
function envTypeDangerous(type) {
    return type === 'system_env';
}

/**
 * 一行变量声明：`变量名 | 类型 | 用途说明 | ×`
 *
 * 「+ 添加」和「×」同一列、同一个位置——新增就是"再加一行"，
 * 眼睛不用在表格下沿再找一次按钮。加号只挂在**最后一行**（`isLast`），
 * 删掉一行后由 `syncEnvMapAddSlot` 把加号挪到新的末行。
 *
 * 变量名和说明分成两格：混在一格里，变量名没法按列对齐/复制，说明也没法
 * 单独截断。选「凭据文件」时该行**多出一个路径输入**（只有这种类型需要）。
 */
function envMapRowHtml(scope, m, _i, isLast) {
    const v = m || {};
    const type = v.type || 'codex_env';
    const input = 'padding:5px 8px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px';
    const sideBtn = 'width:24px;height:24px;padding:0;flex-shrink:0;line-height:1;background:none;'
        + 'border:none;cursor:pointer;font-family:inherit;';
    const typeOpts = ENV_INJECT_TYPES.map(t =>
        `<option value="${t.value}"${t.value === type ? ' selected="selected"' : ''} title="${escAttr(t.title)}">${t.label}</option>`
    ).join('');
    const source = v.source === 'platform' ? 'platform' : 'credential';
    // 已存在但 platform 字段缺失（脏数据/旧数据）：**不要**默认成姓名，
    // 那会让人以为"本来就是姓名"，改都无从改起。留空让下拉显示第一项提示补选，
    // 同时保存时后端会按"platform 必须有白名单字段"报 400。
    const platformField = v.platform || '';
    const sourceOpts = ENV_SOURCES.map(o =>
        `<option value="${o.value}"${o.value === source ? ' selected="selected"' : ''} title="${escAttr(o.title)}">${o.label}</option>`
    ).join('');
    // 用 selected="selected" 而非裸 selected：后者对属性引号/空格的容错差，
    // 一旦前面拼出的属性边界有畸变（实测出现 selected""="" 这种），
    // 浏览器就不认，整列会回落到第一项。带值写法解析稳定。
    const platformOpts = PLATFORM_FIELDS.map(o =>
        `<option value="${o.value}"${o.value === platformField ? ' selected="selected"' : ''}>${o.label}</option>`
    ).join('');
    return `
        <div class="wa-envmap-row" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <input class="wa-envmap-env_var" type="text" value="${escAttr(v.env_var || '')}"
                   placeholder="OPS_WIKI_TOKEN"
                   style="${input};width:180px;flex-shrink:0;font-family:var(--mono,monospace)">
            <select class="wa-envmap-source" onchange="onEnvMapSourceChange(this)"
                    style="${input};width:92px;flex-shrink:0"
                    title="值从哪来：凭据库里取，还是平台按登录态给">${sourceOpts}</select>
            <select class="wa-envmap-platform" onchange="onEnvMapSourceChange(this)"
                    style="${input};width:112px;flex-shrink:0;${source === 'platform' ? '' : 'display:none'}"
                    title="取平台的哪个字段（与后端白名单一致）">${platformOpts}</select>
            <select class="wa-envmap-type" onchange="onEnvMapTypeChange(this)"
                    style="${input};width:104px;flex-shrink:0"
                    title="注入方式：决定这个变量以什么形式落到执行机">${typeOpts}</select>
            <input class="wa-envmap-desc" type="text" value="${escAttr(v.description || '')}"
                   placeholder="用途说明（可选），如 经验库访问 token"
                   style="${input};flex:1;min-width:140px">
            <input class="wa-envmap-path" type="text" value="${escAttr(v.path || '')}"
                   placeholder="绝对路径，如 /root/.ops-experience/token"
                   style="${input};flex:0 0 100%;font-family:var(--mono,monospace);${type === 'file' ? '' : 'display:none'}">
            <button style="${sideBtn}font-size:15px;color:var(--t3)"
                    onclick="removeEnvMapRow(this)" title="删除这个变量声明">×</button>
            ${isLast ? `<button class="wa-envmap-add" style="${sideBtn}font-size:16px;color:var(--c)"
                    onclick="addEnvMapRow('${scope}')" title="再加一个变量">+</button>`
                : '<span style="width:24px;flex-shrink:0"></span>'}
        </div>`;
}

/** 类型下拉变了：只有「凭据文件」需要路径，其它类型把路径输入收起（值保留）。 */
function onEnvMapTypeChange(sel) {
    const row = sel.closest('.wa-envmap-row');
    if (!row) return;
    const pathInput = row.querySelector('.wa-envmap-path');
    if (!pathInput) return;
    pathInput.style.display = sel.value === 'file' ? '' : 'none';
    if (sel.value === 'file') pathInput.focus();
}

/**
 * 来源变了：platform 时露出「取哪个字段」下拉。
 * 注入方式（type）不动——来源决定值从哪来，落点还是用户选的那个。
 */
function onEnvMapSourceChange(sel) {
    const row = sel.closest('.wa-envmap-row');
    if (!row) return;
    const srcSel = row.querySelector('.wa-envmap-source');
    const pfSel = row.querySelector('.wa-envmap-platform');
    if (!pfSel) return;
    const isPlatform = srcSel && srcSel.value === 'platform';
    pfSel.style.display = isPlatform ? '' : 'none';
}

/**
 * 凭据下拉项。用「服务 · 地址 · 名称」当文案，值用三个字段拼成的 key。
 *
 * 已保存但列表里没有的（凭据后来被删了）也要留一项并标出来——
 * 否则用户会以为映射凭空消失了，实际是它指向的凭据不在了。
 */
function credentialOptionsHtml(current) {
    const list = Array.isArray(envMapCredentials) ? envMapCredentials : null;
    const curKey = current && current.host
        ? `${current.provider || 'gitlab'}|${current.host}|${current.label || ''}` : '';
    let html = `<option value="">— 选择已保存的凭据 —</option>`;
    if (list === null) {
        return html + '<option value="" disabled>（凭据列表加载中…）</option>';
    }
    if (!list.length) {
        return html + '<option value="" disabled>（还没有保存任何凭据，请先到「凭据管理」添加）</option>';
    }
    let matched = false;
    html += list.map(c => {
        const label = `${c.provider} · ${c.host}${c.label ? ` · ${c.label}` : ''}`
            + `${c.mine === false ? '（共享）' : ''}`;
        const optKey = `${c.provider}|${c.host}|${c.label || ''}`;
        if (optKey === curKey) matched = true;
        return `<option value="${escAttr(optKey)}"${optKey === curKey ? ' selected="selected"' : ''}>${escHtml(label)}</option>`;
    }).join('');
    if (curKey && !matched) {
        // 指向的凭据已不存在：保留并标明，别静默变成"未选择"
        html += `<option value="${escAttr(curKey)}" selected>${escHtml(curKey)}（凭据已不存在）</option>`;
    }
    return html;
}

function addEnvMapRow(scope) {
    const box = document.querySelector(`.wa-envmap-rows[data-scope="${scope}"]`);
    if (!box) return;
    const n = box.querySelectorAll('.wa-envmap-row').length;
    box.insertAdjacentHTML('beforeend', envMapRowHtml(scope, {}, n, true));
    // 新末行起来后，把旧末行的加号收掉
    syncEnvMapAddSlot(box);
    const last = box.querySelector('.wa-envmap-row:last-child .wa-envmap-env_var');
    if (last) last.focus();
}

function removeEnvMapRow(btn) {
    const row = btn.closest('.wa-envmap-row');
    if (!row) return;
    const box = row.closest('.wa-envmap-rows');
    row.remove();
    // 删空了就留一个空行，否则连"加号"都没地方挂了
    if (box && !box.querySelector('.wa-envmap-row')) {
        box.insertAdjacentHTML('beforeend', envMapRowHtml(box.dataset.scope, {}, 0, true));
        return;
    }
    syncEnvMapAddSlot(box);
}

/** 从模板编辑器读出**变量声明**数组（变量名 + 类型 + 用途 + 路径）。整行空白跳过。 */
function readEnvMapEditor(scope) {
    const box = document.querySelector(`.wa-envmap-rows[data-scope="${scope}"]`);
    if (!box) return [];
    return [...box.querySelectorAll('.wa-envmap-row')]
        .map(row => {
            const type = String(row.querySelector('.wa-envmap-type')?.value || 'codex_env');
            const source = String(row.querySelector('.wa-envmap-source')?.value || 'credential');
            const out = {
                env_var: String(row.querySelector('.wa-envmap-env_var')?.value || '').trim(),
                description: String(row.querySelector('.wa-envmap-desc')?.value || '').trim(),
                type,
                // 只有 platform 才持久化 source+platform 字段；credential 是默认值，
                // 不写进去，老数据和新数据形状保持一致（读侧缺省就是 credential）
                ...(source === 'platform' ? {
                    source,
                    platform: String(row.querySelector('.wa-envmap-platform')?.value || '').trim(),
                } : {}),
            };
            // 只有 file 需要（也只保存）路径，其它类型不带上，避免跨类型误用
            if (type === 'file') {
                out.path = String(row.querySelector('.wa-envmap-path')?.value || '').trim();
            }
            return out;
        })
        .filter(v => v.env_var || v.description);
}

/**
 * 使用方侧：为模板声明的每个变量挑一条自己的凭据。
 *
 * 与模板侧相反——这里**只选凭据，不改变量名**（变量名是模板定的）。
 * provider/host/label 是凭据自带属性，手打必错，所以用下拉选现存凭据。
 */
/** 读出使用方选择的绑定（从「我的执行机」表格的下拉里读）。 */
function readEnvBindings(scope) {
    const box = document.querySelector(`.wa-bind-rows[data-scope="${scope}"]`);
    if (!box) return { bindings: [], incomplete: [], total: 0 };
    const bindings = [];
    const incomplete = [];
    let total = 0;
    // 变量名挂在 select 的 data-env-var 上（不在行内文本里找，避免被说明文字干扰）
    [...box.querySelectorAll('.wa-bind-cred')].forEach(sel => {
        const envVar = sel.dataset.envVar || '';
        const key = sel.value || '';
        if (!envVar) return;
        total++;
        if (!key) { incomplete.push(envVar); return; }
        const [provider, host, label] = key.split('|');
        bindings.push({ env_var: envVar, provider: provider || 'gitlab', host, label: label || '' });
    });
    return { bindings, incomplete, total };
}

/**
 * 公共模板里的「需要哪些环境变量」区（只读展示 + 维护人可编辑）。
 *
 * 放在公共模板而不是「我的执行机」：它描述的是"这个工作区的技能需要什么
 * 变量"，属于模板配置，所有人一样。**它只说变量名，不说用谁的凭据**——
 * 凭据由每个使用者在自己的执行机上选（在「我的执行机」区）。
 *
 * 版面：一行一个变量，用同一套 grid 列宽和「我的执行机」里的绑定表对齐，
 * 让人一眼看出这两块是同一份清单的两个层次。
 */
function renderWorkspaceEnvMapSection(w, canModify) {
    const list = w.required_env_vars || [];
    const head = `<div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        <span class="wa-env-req-title" style="font-size:12px;color:var(--t2);font-weight:600">需要哪些环境变量</span>
        <span style="font-size:11px;color:var(--t3)">模板声明需求 · 所有人共用</span>
    </div>`;
    if (!canModify) {
        // 非维护人只看清单。**不能给编辑器**——后端 PUT 会 403，
        // 给了就是让人白填一遍再收到一条一闪而过的报错。
        if (!list.length) {
            return head + '<div style="font-size:11px;color:var(--t3)">本模板没有声明需要任何环境变量</div>';
        }
        // 变量名与说明**分两列**：混在一格里，变量名没法按列对齐/复制，
        // 说明也没法单独截断。类型也单列，一眼看出它落到哪。
        // **来源也单列**：`source=platform` 的变量和凭据变量长得一样的话，
        // 非维护人根本看不出"这条不用自己配凭据"，会去凭据库里瞎找。
        return head + `<table class="wa-decl-table" style="width:100%;border-collapse:collapse;font-size:12px">
            <thead><tr style="color:var(--t3);font-size:11px;text-align:left">
                <th style="font-weight:500;padding:2px 8px 2px 0;width:1%;white-space:nowrap">变量</th>
                <th style="font-weight:500;padding:2px 8px;width:1%;white-space:nowrap">来源</th>
                <th style="font-weight:500;padding:2px 8px;width:1%;white-space:nowrap">注入方式</th>
                <th style="font-weight:500;padding:2px 8px;width:1%;white-space:nowrap">落点</th>
                <th style="font-weight:500;padding:2px 0">说明</th>
            </tr></thead>
            <tbody>${list.map(m => {
                const isPlatform = m.source === 'platform';
                const pfLabel = isPlatform
                    ? (PLATFORM_FIELDS.find(f => f.value === m.platform) || {}).label || m.platform || '?'
                    : '凭据';
                const srcTitle = isPlatform
                    ? `平台按 aTrust 登录态直接提供（取字段：${m.platform || '?'}），无需配置凭据`
                    : '使用者各自选一条凭据，平台从凭据库取 secret';
                return `<tr style="border-top:1px solid var(--bd)">
                <td style="padding:4px 8px 4px 0;white-space:nowrap">
                    <code style="color:var(--t)">${escHtml(m.env_var)}</code></td>
                <td style="padding:4px 8px;white-space:nowrap;color:${isPlatform ? 'var(--g)' : 'var(--t2)'}"
                    title="${escAttr(srcTitle)}"
                    >${escHtml(pfLabel)}</td>
                <td style="padding:4px 8px;white-space:nowrap;color:${
                    envTypeDangerous(m.type) ? 'var(--y)' : 'var(--t2)'}"
                    title="${escAttr((ENV_INJECT_TYPES.find(x => x.value === (m.type || 'codex_env')) || {}).title || '')}"
                    >${escHtml(envTypeLabel(m.type))}</td>
                <td style="padding:4px 8px;white-space:nowrap;color:var(--t3);font-size:10px;
                    font-family:var(--mono,monospace);max-width:180px;overflow:hidden;
                    text-overflow:ellipsis"
                    title="${escAttr(envTypeTarget(m.type || 'codex_env', m))}"
                    >${escHtml(envTypeTarget(m.type || 'codex_env', m))}</td>
                <td style="padding:4px 0;color:var(--t3);max-width:0;overflow:hidden;
                    text-overflow:ellipsis;white-space:nowrap"
                    title="${escAttr(m.description || '')}">${escHtml(m.description || '—')}</td>
            </tr>`;
            }).join('')}</tbody></table>`;
    }
    return head + renderEnvMapEditor(`edit-${w.id}`, list)
        + `<div style="margin-top:8px"><button class="btn btn-primary" style="padding:4px 12px;font-size:12px"
               onclick="saveWorkspaceEnvMap(${w.id}, this)">保存变量需求</button></div>`;
}

/** 保存模板声明的环境变量需求（只改变量声明，不动技能组）。 */
async function saveWorkspaceEnvMap(workspaceId, btn) {
    const list = readEnvMapEditor(`edit-${workspaceId}`);
    const bad = list.find(m => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(m.env_var));
    if (bad) {
        return showToast(`环境变量名不合法: "${bad.env_var}"（只能是字母数字下划线，不能以数字开头）`, 'error');
    }
    const old = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${workspaceId}`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ required_env_vars: list }),
        });
        const d = await r.json();
        if (!r.ok || !d.success) throw new Error(d.error || '保存失败');
        showToast('变量需求已保存。使用者需各自为这些变量选凭据', 'success');
        await loadWorkspaceAgents();
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
        if (btn) { btn.disabled = false; btn.textContent = old; }
    }
}

/** 保存**我这台机器**为模板变量选定的凭据。 */
async function saveEnvBindings(workspaceId, btn) {
    const { bindings, incomplete, total } = readEnvBindings(`bind-${workspaceId}`);
    // 允许只配一部分：模板里的变量未必都用得上（例如只想要经验库、
    // 不需要其它变量），强制全选才能保存等于逼人配一堆用不到的凭据。
    // 后端也只校验形状，真取不到会在注入时逐条报状态，不会静默失败。
    if (!bindings.length) {
        return showToast('还没有为任何变量选择凭据', 'error');
    }
    if (incomplete.length) {
        // 不拦，但要说清楚哪些留空了——它们会显示"未选凭据"
        console.info('[env-bindings] 未选凭据的变量:', incomplete);
    }
    const old = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${workspaceId}/env-bindings`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bindings }),
        });
        const d = await r.json();
        if (!r.ok || !d.success) {
            throw new Error(d.message || d.detail?.message || d.error || '保存失败');
        }
        const skipped = total && incomplete.length
            ? `（${incomplete.length}/${total} 个变量留空，可随时补）` : '';
        showToast(`已保存 ${bindings.length} 项凭据选择${skipped}，点「重新注入」后生效`, 'success');
        await loadWorkspaceAgents();
        // 保存后结论会变（待绑定 → 未注入等），重查一次别让人看旧结论
        loadKnowledgeInjectStatus(workspaceId);
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
        if (btn) { btn.disabled = false; btn.textContent = old; }
    }
}

/**
 * 「我的执行机」里的环境变量表。
 *
 * 一行一个变量，各列：**变量名 / 注入方式 / 说明 / 落点 / 变量来源 / 现状**。
 * 「变量来源」：凭据变量是"用我的哪条凭据"下拉；平台变量直接显示实际值
 * （姓名/工号/邮箱…），让人看到真正注入了什么，而不是一句空话"平台自动提供"。
 * 之前把"选凭据"和"看状态"拆成上下两块，同一件事要说两遍、还要对两遍；
 * 合成一行后"这个变量用什么、现在怎么样了"一眼看完。
 *
 * 状态列初始是「检查中…」，由 `loadKnowledgeInjectStatus` 拉远端结果填充。
 */
function knowledgeInjectBlock(w, canOperate) {
    // 保存（写平台库）不依赖机器在线；注入（写机器）要等初始化成功。
    // 两者分开，详见下方 actions 处的说明。
    const canSave = canOperate;
    const required = w.required_env_vars || [];
    const bindings = (w.my_runtime && w.my_runtime.env_bindings) || [];
    // 模板没要求任何变量 → 这台机器也没事可做，别摆空表
    if (!required.length) {
        return '<div style="font-size:11px;color:var(--t3)">模板没有要求环境变量，本机无需配置。</div>';
    }
    const byVar = {};
    bindings.forEach(b => { if (b && b.env_var) byVar[b.env_var] = b; });


    const cell = 'padding:6px 8px;vertical-align:middle';
    const rows = required.map(req => {
        const b = byVar[req.env_var] || {};
        const key = b.host ? `${b.provider || 'gitlab'}|${b.host}|${b.label || ''}` : '';
        // 来源是 platform 的变量（如 OPS_USER_NAME）：值由平台按登录态给，
        // 不需要也不应该选凭据。首屏先占位「平台提供 · 取值中…」，
        // status 回来后由 loadKnowledgeInjectStatus 把**实际值**填进这个格子——
        // 只写"平台自动提供"等于没说，人不知道到底注入了什么。
        const select = req.source === 'platform'
            ? `<span class="wa-knowledge-source" data-env-var="${escAttr(req.env_var)}"
                     style="font-size:12px;color:var(--g);white-space:nowrap"
                     title="平台按 aTrust 登录态直接提供（取字段：${escAttr(req.platform || '')}），不需要也不应该在这里选凭据"
                >平台提供 · 取值中…</span>`
            : canOperate
            ? `<select class="wa-bind-cred" data-env-var="${escAttr(req.env_var)}"
                       style="width:100%;max-width:340px;padding:4px 6px;background:var(--surface-3);
                              border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px">
                   ${credentialOptionsHtml(b)}
               </select>`
            // 未登录（只读浏览）：没得选，只显示当前绑定的凭据
            : `<span style="font-size:12px;color:${key ? 'var(--t)' : 'var(--y)'}">${
                key ? escHtml(`${b.provider} · ${b.host}${b.label ? ` · ${b.label}` : ''}`) : '未选'
            }</span>`;
        // 类型徽标：type 由模板定，使用方只读。危险类型（要 daemon 重启）标黄
        const t = req.type || 'codex_env';
        const danger = envTypeDangerous(t);
        const typeCell = `<span style="font-size:11px;padding:1px 6px;border-radius:9px;
                white-space:nowrap;border:1px solid ${danger ? 'var(--y)' : 'var(--bd)'};
                color:${danger ? 'var(--y)' : 'var(--t2)'}"
                title="${escAttr((ENV_INJECT_TYPES.find(x => x.value === t) || {}).title || '')}"
                >${escHtml(envTypeLabel(t))}${danger ? ' ⚠' : ''}</span>`;
        // 落点：**每条自己一格**。四种类型落的地方完全不同，在页脚统一写一句
        // "写入 config.toml" 只对 codex_env 成立，对其它三种是错的。
        const targetCell = `<span class="wa-knowledge-target" data-env-var="${escAttr(req.env_var)}"
                style="font-size:10px;color:var(--t3);font-family:var(--mono,monospace);
                       word-break:break-all" title="${escAttr(envTypeTarget(t, req))}"
                >${escHtml(envTypeTarget(t, req))}</span>`;
        return `<tr>
            <td style="${cell}">
                <code style="color:var(--t);font-size:12px;white-space:nowrap">${escHtml(req.env_var)}</code>
            </td>
            <td style="${cell};white-space:nowrap">${typeCell}</td>
            <td style="${cell};color:var(--t3);font-size:11px;max-width:220px;overflow:hidden;
                text-overflow:ellipsis;white-space:nowrap"
                title="${escAttr(req.description || '')}">${escHtml(req.description || '—')}</td>
            <td style="${cell};max-width:200px">${targetCell}</td>
            <td style="${cell}">${select}</td>
            <td class="wa-knowledge-state" data-env-var="${escAttr(req.env_var)}"
                style="${cell};font-size:11px;color:var(--t3);white-space:nowrap">检查中…</td>
        </tr>`;
    }).join('');

    // 有系统环境变量时说明为什么"写着却不生效"
    const daemonWarn = required.some(r => (r.type || 'codex_env') === 'system_env')
        ? `<div style="font-size:11px;color:var(--y);margin-top:6px;line-height:1.5">
               ⚠ 含「系统环境变量」：写进 /etc/profile.d 后 <b>codex 还拿不到</b>——它继承的是 daemon
               的环境，daemon 不重读 profile.d。需重启 daemon 才生效，而 daemon 重启会
               <b>中断这台机器上所有会话</b>，平台不会自动执行。
           </div>`
        : '';
    // 缺凭据时的引导。
    //
    // 原来凭据库为空只在下拉框里显示一句灰字「请先到凭据管理添加」——
    // 一是不可点（用户得自己找那个 tab），二是没说清"加什么"：
    // 这里要的是经验库（GitLab）的访问 token，不是随便什么凭据。
    // 判据是"还有多少变量没绑凭据"，不是"凭据库是不是空的"。
    // 前者才是用户卡住的原因：库里有 7 条、只差 1 个变量没选，同样需要指引；
    // 按"库为空"判断，这种情况永远不会提示（实测踩过）。
    // 判据与下面的下拉框保持一致：绑定记录里有 host 才算选过（见 rows 里的 key）
    const bindMap = new Map(bindings.map(b => [b.env_var, b]));
    const unbound = required.filter(r => {
        if (r.source === 'platform') return false;      // 平台自动提供，无需绑定
        const b = bindMap.get(r.env_var);
        return !(b && b.host);
    });
    const needCred = unbound.length;
    // 引导只在"确实有变量没绑"时出现
    const showGuide = needCred > 0;
    // 从变量描述里抠出本次要用的 GitLab 站点。
    // 不同变量可能属于不同实例（git-common-shenma / git.sangfor.com /
    // mq.code.sangfor.com），写死一个示例地址反而会误导人去填错站点。
    const envMapCredHosts = Array.from(new Set(
        required.filter(r => r.source !== 'platform')
            .map(r => ((r.description || '').match(/https?:\/\/[\w.-]+/) || [])[0])
            .filter(Boolean)));
    const credHint = showGuide ? `
        <div class="wa-cred-guide" style="margin:0 0 10px;padding:10px 12px;border-radius:6px;
                    background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.35)">
            <div style="font-size:12px;color:var(--y);font-weight:500;margin-bottom:6px">
                还差 ${needCred} 个凭据：${unbound.map(u => `<code>${escapeHtml(u.env_var)}</code>`).join('、')}
            </div>
            <div style="font-size:11px;color:var(--t2);line-height:1.7">
                ${needCred === required.filter(r => r.source !== 'platform').length
                    ? '这里注入的是<b>经验库仓库</b>的访问凭据（GitLab token），执行机用它拉取运维经验。'
                    : '这些变量没有凭据，注入时会被跳过，对应功能在执行机上就用不了。'}
                添加步骤：
                <ol style="margin:4px 0 6px 18px;padding:0">
                    <li>点下面的按钮在新窗口打开「🔑 GitLab Token」标签页（本页可保持不动）</li>
                    <li>填：<b>GitLab 地址</b>${envMapCredHosts.length
                            ? `（本模板用到：${envMapCredHosts.map(h => `<code>${escapeHtml(h)}</code>`).join('、')}）`
                            : ''}、
                        <b>Token</b>（GitLab → 头像 → Preferences → Access Tokens，
                        勾 <code>read_repository</code> 即可）、可选备注</li>
                    <li>保存后回到本页，在下拉框里选中它，点「保存」</li>
                    <li>${w.ready
                        ? '点「重新注入」把它写进这台机器'
                        : '点上方「在我的执行机上初始化」——初始化会自动注入已保存的凭据'}</li>
                </ol>
                ${canSave ? `<button class="btn btn-secondary" style="padding:3px 10px;font-size:11px"
                        onclick="settingsOpenTab('gitlab')">去添加凭据（新窗口）→</button>` : ''}
            </div>
        </div>` : '';

    // 保存不依赖机器在线：机器还没初始化时也必须能先把凭据选好存下来，
    // 否则又回到"配不进去 → 初始化不了 → 看不到入口"的死循环。
    const canInject = canOperate && !!w.ready;
    const actions = `<div style="display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap">
            ${canSave ? `<button class="btn btn-primary" style="padding:4px 14px;font-size:12px"
                    onclick="saveEnvBindings(${w.id}, this)">保存</button>` : ''}
            ${canInject ? `<button class="btn btn-secondary" style="padding:4px 12px;font-size:12px"
                    onclick="injectKnowledgeToken(${w.id}, this)"
                    title="按已选的凭据写入这台机器（会重启 codex，打断正在进行的会话）">重新注入</button>`
                : `<span style="font-size:11px;color:var(--t3)"
                        title="注入要写执行机，需要先完成初始化">重新注入（初始化后可用）</span>`}
            <span class="wa-knowledge-verdict" style="font-size:11px;color:var(--t3)"></span>
        </div>`;

    return `
        ${credHint}
        <table class="wa-knowledge-table" style="width:100%;border-collapse:collapse;font-size:12px">
            <thead>
                <tr style="text-align:left;color:var(--t3);font-size:11px">
                    <th style="padding:0 8px 4px 0;font-weight:500">变量</th>
                    <th style="padding:0 8px 4px;font-weight:500">注入方式</th>
                    <th style="padding:0 8px 4px;font-weight:500">说明</th>
                    <th style="padding:0 8px 4px;font-weight:500">落点</th>
                    <th style="padding:0 8px 4px;font-weight:500">变量来源</th>
                    <th style="padding:0 0 4px 8px;font-weight:500">现状</th>
                </tr>
            </thead>
            <tbody class="wa-bind-rows" data-scope="bind-${w.id}">${rows}</tbody>
        </table>
        ${actions}
        ${daemonWarn}
        <div class="wa-knowledge-note" style="font-size:11px;color:var(--t3);margin-top:6px"></div>`;
}

/** 拉某工作区执行机上的注入状态并填充上面那块。失败只显示原因，不抛。 */
async function loadKnowledgeInjectStatus(workspaceId) {
    const box = document.querySelector(`.wa-knowledge[data-id="${workspaceId}"]`);
    if (!box) return;
    const verdict = box.querySelector('.wa-knowledge-verdict');
    const note = box.querySelector('.wa-knowledge-note');
    const stateCells = Array.from(box.querySelectorAll('.wa-knowledge-state'));
    const setAllStates = (text, color) => {
        stateCells.forEach(td => { td.textContent = text; td.style.color = color; });
    };
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${workspaceId}/knowledge-status`);
        const d = await r.json();
        const k = d.knowledge_inject || {};
        // 落点由后端按类型下发（k.types）。首屏渲染用的是本地静态表，
        // 这里用后端的权威值校正一遍，将来后端加类型前端不必跟着改。
        if (k.types) {
            const reqs = d.required_env_vars || [];
            box.querySelectorAll('.wa-knowledge-target[data-env-var]').forEach(el => {
                const v = el.getAttribute('data-env-var');
                const req = reqs.find(x => x.env_var === v) || { env_var: v };
                const t = req.type || 'codex_env';
                const txt = envTypeTarget(t, req, k.types);
                el.textContent = txt;
                el.title = txt;
            });
        }
        // 模板声明的每个变量一行：**我选了哪条凭据 → 执行机上的实际结果**。
        // 三层要分开说：选了凭据 ≠ 取到明文 ≠ 写进配置。混成一句话会让人
        // 以为"选了就生效了"，实际还要点「重新注入」。
        // 配置本身坏了（表被重复定义 / 有别人写的同一张表）：codex 起不来，
        // 这种时候再逐条讲"凭据取到没有"毫无意义，先把致命问题顶到最前面。
        if (k.code === 'DUPLICATE_BLOCK' || k.code === 'FOREIGN_TABLE') {
            setAllStates('配置异常', 'var(--r)');
            if (note) note.innerHTML = `<span style="color:var(--r)">${escHtml(k.message || '')}</span>`;
            if (verdict) {
                verdict.textContent = k.code === 'DUPLICATE_BLOCK' ? '✗ 配置损坏' : '✗ 无法写入';
                verdict.style.color = 'var(--r)';
            }
            return;
        }
        // 逐条填「现状」列：选了凭据 ≠ 取到明文 ≠ 写进配置，三层分开说，
        // 免得"选了"被当成"生效了"
        const list = k.entries || [];
        if (!list.length) {
            setAllStates('—', 'var(--t3)');
            if (note) {
                // 模板没声明变量时不能拿执行机的托管块当结论：那可能是历史残留
                note.innerHTML = k.injected
                    ? `<span style="color:var(--y)">本机配置里还有旧托管块`
                      + `（${(k.present || []).map(escHtml).join(', ')}），与当前模板不符，建议清掉</span>`
                    : '';
            }
        } else {
            const byVar = {};
            list.forEach(e => { byVar[e.env_var] = e; });
            // 平台提供的变量：把**实际值**填回来源列（首屏只写了占位）。
            // 值来自后端 publicView 的 `value`，只对 source=platform 下发。
            box.querySelectorAll('.wa-knowledge-source[data-env-var]').forEach(el => {
                const e = byVar[el.getAttribute('data-env-var')];
                if (!e) return;
                if (e.value) {
                    el.textContent = e.value;
                    el.style.color = 'var(--g)';
                    el.style.fontFamily = 'var(--mono,monospace)';
                } else if (e.code === 'EMPTY_LITERAL') {
                    el.textContent = '平台取不到值';
                    el.style.color = 'var(--r)';
                } else {
                    el.textContent = '平台提供（无值）';
                    el.style.color = 'var(--y)';
                }
            });
            stateCells.forEach(td => {
                const e = byVar[td.dataset.envVar];
                if (!e) { td.textContent = '—'; td.style.color = 'var(--t3)'; return; }
                // state 由后端按类型算好（live / written_not_live / absent /
                // written_but_broken / written_but_stale）；这里只做文案映射，
                // 不再用 present 数组自己推——不同类型的"已注入"判据不一样。
                const state = e.state || (e.ok ? 'live' : 'absent');
                let label, color, tip = e.message || e.code || '';
                if (e.code === 'NO_BINDING') {
                    label = '未选凭据'; color = 'var(--y)';
                } else if (e.code === 'NO_CREDENTIAL') {
                    label = '凭据不可用'; color = 'var(--r)';
                } else if (state === 'live') {
                    label = '✓ 已注入'; color = 'var(--g)';
                    if (e.shared) tip = '用的是平台共享凭据';
                } else if (state === 'written_not_live') {
                    // 文件写了但进程没拿到——这是最容易被误读成"已注入"的状态
                    label = '⚠ 已写入未生效'; color = 'var(--y)';
                } else if (state === 'written_but_broken' || state === 'written_but_stale'
                        || e.code === 'GIT_HELPER_CONFLICT' || e.code === 'FOREIGN_FILE'
                        || e.code === 'FOREIGN_TABLE' || e.code === 'CONTENT_MISMATCH'
                        || e.code === 'BAD_PERM' || e.code === 'WRITE_FAILED'
                        || e.code === 'VERIFY_FAILED') {
                    label = '✗ 注入失败'; color = 'var(--r)';
                } else if (e.literal) {
                    // 平台已按登录态算出值，只是还没写进这台机器。
                    // 说清"值有了、缺注入"，别让人误以为是缺配置。
                    label = '待注入'; color = 'var(--y)';
                    tip = tip || '平台已算出值（取自你的 aTrust 登录态），尚未写入执行机；点「重新注入」即可';
                } else {
                    label = '待注入'; color = 'var(--y)';
                }
                td.textContent = label;
                td.style.color = color;
                td.title = tip;
            });
            if (note) note.innerHTML = '';
        }
        if (!verdict) return;
        if (!list.length) {
            // 模板没声明变量时"已注入"是个自相矛盾的结论（注入什么？），
            // 结论只说声明本身的状态，执行机残留单独在 note 里提示。
            verdict.textContent = '— 未声明变量';
            verdict.style.color = 'var(--t3)';
        } else if (list.filter(e => !e.literal).some(e => !e.ok)) {
            // 有人没选/选了取不到：还没到"注入"这一步，先说待办。
            // **字面值变量（e.literal）不算在内**——那是平台按 aTrust 身份
            // 直接给的（OPS_USER_NAME 等），用户本来就不需要为它选凭据。
            const needBind = list.filter(e => !e.literal);
            const unbound = needBind.filter(e => !e.ok).length;
            if (unbound) {
                verdict.textContent = `待绑定（${unbound}/${needBind.length} 个还没备好凭据）`;
                verdict.style.color = 'var(--y)';
            } else {
                // 需要绑定的都齐了，剩下的就是看注入本身成没成
                verdict.textContent = k.injected ? '✅ 已注入' : '待注入';
                verdict.style.color = k.injected ? 'var(--g)' : 'var(--y)';
            }
        } else if (k.injected) {
            // 字面值变量也是真注入到配置里的，若 present 里没有同样算缺失；
            // 但"部分注入"的提示没意义——它会让人以为是自己少配了什么。
            const missing = list.filter(e => !e.literal
                && !(k.present || []).includes(e.env_var));
            if (missing.length) {
                verdict.textContent = `⚠ 部分注入（${missing.length} 个未进配置）`;
                verdict.style.color = 'var(--y)';
            } else {
                verdict.textContent = '✅ 已注入';
                verdict.style.color = 'var(--g)';
            }
        } else {
            // 一条都没到 live：若其中已有凭据/值能备齐的，说"待注入"比"未注入"准确；
            // 全都有值却一条没落地，才叫未注入。
            const liveCount = list.filter(e => e.state === 'live').length;
            if (liveCount) {
                verdict.textContent = `⚠ 部分生效（${liveCount}/${list.length} 已写入执行机）`;
                verdict.style.color = 'var(--y)';
            } else {
                verdict.textContent = '✗ 未注入';
                verdict.style.color = 'var(--r)';
            }
        }
        verdict.title = k.message || '';
    } catch (e) {
        if (verdict) { verdict.textContent = `状态查询失败：${e.message}`; verdict.style.color = 'var(--r)'; }
    }
}

/** 手动重新注入（换凭据后 / 初始化时没注进去）。会重启执行机的 codex。 */
async function injectKnowledgeToken(workspaceId, btn) {
    if (!confirm('重新注入会重启执行机上的 codex，正在进行的会话会被中断。继续？')) return;
    const old = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = '注入中…'; }
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${workspaceId}/inject-knowledge-token`, { method: 'POST' });
        const d = await r.json();
        const k = d.knowledge_inject || {};
        if (k.injected) {
            showToast(k.restarted ? '已注入并重启 codex，新会话即可用' : (k.restart_message || '已注入'), 'success');
        } else {
            showToast(k.message || '注入失败', 'error');
        }
        await loadKnowledgeInjectStatus(workspaceId);
    } catch (e) {
        showToast('注入失败: ' + e.message, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = old; }
    }
}

/** 技能名失焦时向 hub 查一次存在性，给个即时提示。 */
async function checkWorkspaceSkill(input) {
    const slug = (input?.value || '').trim();
    const hint = input?.parentElement?.querySelector('.wa-skill-hint');
    if (!hint) return;
    if (!slug) { hint.textContent = ''; return; }
    hint.style.color = 'var(--t3)';
    hint.textContent = '校验中...';
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/skills/check?slug=${encodeURIComponent(slug)}`);
        const d = await r.json();
        if (!d.success) { hint.textContent = d.error || '校验失败'; hint.style.color = 'var(--r)'; return; }
        if (!d.verified) {
            hint.textContent = '⚠️ 未校验（' + (d.reason || '无法连接 hub') + '）';
            hint.style.color = 'var(--y)';
        } else if (d.exists) {
            // 自动识别是技能还是插件：安装方式不同，先告诉用户会按哪种装
            const kind = d.item_type === 'plugin' ? '插件' : '技能';
            hint.textContent = `✓ hub 上存在（${kind}）${d.version ? '，版本 ' + d.version : ''}`;
            hint.style.color = 'var(--g)';
            if (input) input.dataset.itemType = d.item_type || 'skill';
        } else {
            hint.textContent = '✗ hub 上不存在该技能或插件';
            hint.style.color = 'var(--r)';
        }
    } catch (e) {
        hint.textContent = '校验请求失败';
        hint.style.color = 'var(--r)';
    }
}

/** 往技能组里加一个技能（后端会再向 hub 校验一次）。 */
async function addWorkspaceSkill(input) {
    const item = input?.closest('.wa-item');
    const id = item?.dataset?.id;
    const slug = (input?.value || '').trim();
    if (!id || !slug) return;
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${id}/skills`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // 检查时识别到的类型一并带上；没检查就让后端再识别一次
            body: JSON.stringify({ slug, type: input?.dataset?.itemType || undefined })
        });
        const d = await r.json();
        if (!r.ok || !d.success) {
            showToast(d.error || '添加失败', 'error');
            if (d.errors?.length) showToast(d.errors.join('；'), 'error');
            return;
        }
        const kind = d.item_type === 'plugin' ? '插件' : '技能';
        if (d.verified === false) {
            showToast(`已添加 ${kind} ${slug}（未校验：${d.reason || '无法连接 hub'}）`, 'warning');
        } else {
            showToast(`已添加${kind} ${slug}${d.version ? ' (v' + d.version + ')' : ''}`, 'success');
        }
        await loadWorkspaceAgents();
    } catch (e) {
        showToast('添加失败: ' + e.message, 'error');
    }
}

/** 从技能组移除一个技能。 */
async function removeWorkspaceSkill(btn, slug) {
    const item = btn?.closest('.wa-item');
    const id = item?.dataset?.id;
    if (!id) return;
    try {
        const r = await fetch(`${API_BASE}/api/workspace-agents/${id}/skills/${encodeURIComponent(slug)}`, {
            method: 'DELETE'
        });
        const d = await r.json();
        if (!r.ok || !d.success) { showToast(d.error || '移除失败', 'error'); return; }
        await loadWorkspaceAgents();
    } catch (e) {
        showToast('移除失败: ' + e.message, 'error');
    }
}

async function createWorkspaceAgent() {
    const statusEl = document.getElementById('wa-create-status');
    const name = document.getElementById('wa-new-name')?.value?.trim();
    const workPath = document.getElementById('wa-new-path')?.value?.trim();
    const skills = (document.getElementById('wa-new-skills')?.value || '')
        .split(',').map(x => x.trim()).filter(Boolean);
    const setStatus = (t, color) => {
        if (statusEl) { statusEl.textContent = t; statusEl.style.color = color || 'var(--t2)'; }
    };
    // 只有"创建中…"留在原地：它是瞬时的。结论性的（成功/失败/校验不过）
    // 一律走气泡——那类文字一旦留在按钮旁，就再也说不清是哪一次操作的了。
    if (!name) return showToast('请填写工作区名', 'error');
    if (!workPath) return showToast('请填写工作路径', 'error');
    // 模板只声明"需要哪些变量"，不填凭据（凭据是各使用者在自己的机器上选的）
    const requiredEnvVars = readEnvMapEditor('new');
    // 前端先挡一道：环境变量名写错，注入过去也不会有任何技能读它
    const bad = requiredEnvVars.find(m => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(m.env_var));
    if (bad) {
        return showToast(`环境变量名不合法: "${bad.env_var}"（只能是字母数字下划线，不能以数字开头）`, 'error');
    }
    setStatus('创建中…');
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name, work_path: workPath, skills, required_env_vars: requiredEnvVars,
            })
        });
        const d = await resp.json();
        if (!resp.ok) {
            const extra = d.errors && d.errors.length ? `：${d.errors.join('；')}` : '';
            throw new Error((d.error || '创建失败') + extra);
        }
        // 成功只用气泡提示，不在按钮后留一行常驻文字：表单已清空、
        // 列表已刷新，那句"已创建"留在原地就成了过期信息，还占着位置。
        setStatus('');
        document.getElementById('wa-new-name').value = '';
        document.getElementById('wa-new-path').value = '';
        document.getElementById('wa-new-skills').value = '';
        showToast(`已创建工作区：${name}`, 'success');
        await loadWorkspaceAgents();
    } catch (e) {
        setStatus('');
        showToast(`创建失败：${e.message}`, 'error');
    }
}

/**
 * 在**我自己的**执行机上初始化/刷新某个工作区模板的运行时。
 * 工作空间名与路径取自模板（公共）；机器用 CSC 基础配置里那个 IP（个人）。
 * 不会改动模板行，别人不受影响。
 */
async function initWorkspaceAgentRuntime(btn) {
    const item = btn.closest('.wa-item');
    if (!item) return;
    const id = item.dataset.id;
    const ip = document.getElementById('csc-cloud-ip')?.value?.trim();
    const pwd = document.getElementById('csc-cloud-password')?.value;
    if (!ip) { alert('请先在「CSC 执行机基础配置」里填写云端 VSCode 环境 IP'); return; }
    if (!pwd) { alert('请填写云端后台密码'); return; }
    btn.disabled = true;
    const old = btn.textContent;
    // 初始化现在会把模板的能力组也装到执行机（首次要下载，可能较久），
    // 文案要说清楚，否则像是卡死了。
    btn.textContent = '初始化中（首次会部署能力，可能较久）…';
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/init-runtime`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cloud_ip: ip, cloud_password: pwd })
        });
        const d = await resp.json();
        if (!resp.ok) {
            const err = new Error((d.detail && d.detail.error) || d.error || '初始化失败');
            err.code = d.code;
            throw err;
        }
        // 初始化成功但环境变量没注进去，依赖那些变量的技能会在开头就失败——
        // 必须当场说出来，不能只显示"初始化成功"。
        // 三种"没注入"要分开讲：模板没声明（不用注入）/ 我还没选凭据（要我去选）/
        // 其它失败（要看原因）。混成一句"未注入"会让人不知道该干什么。
        // 能力部署失败不能用一句"初始化成功"盖过去：绑定虽然成立，但没有
        // 插件/技能的工作区对用户来说就是不能用。这里直接摊开原因，并告诉他
        // 下一步点「更新能力」重试即可（不必重新初始化）。
        if (d.capability_error) {
            alert(`工作区已绑定，但能力部署失败，工作区暂时还不能正常使用：\n\n${d.capability_error}\n\n`
                + '排除原因后点「↻ 更新能力到执行机」重试，不需要重新初始化。');
        }
        const k = d.knowledge_inject || {};
        const cap = d.capabilities || null;
        const capNote = (cap && cap.ok)
            ? `，能力已部署${(cap.installed || []).length ? `（新装 ${cap.installed.length} 个）` : ''}`
            : '';
        if (k.code === 'NO_REQUIREMENT' || k.code === 'NO_MAPPING') {
            showToast(`工作区已初始化${capNote}（模板没要求环境变量，无需注入）`, 'success');
        } else if (k.code === 'NO_BINDING') {
            showToast(`工作区已初始化${capNote}；模板要求的变量还没选凭据，选好后点「重新注入」`, 'warning');
        } else if (k.injected) {
            showToast(`工作区已初始化${capNote}，环境变量已注入${k.restarted ? '（codex 已重启）' : ''}`, 'success');
        } else {
            showToast(`工作区已初始化${capNote}，但环境变量未注入：${k.message || k.code || '未知原因'}`, 'error');
        }
        await loadWorkspaceAgents();
    } catch (e) {
        // 设备掉线是"绑定其实已经建好了，只是机器没连线"，跟其它初始化失败不是
        // 一回事：不用改任何配置，等执行机的 agent 恢复后再点一次就行。
        // 说清楚这一层，否则人会以为要重填 IP/密码。
        if (e.code === 'DEVICE_OFFLINE') {
            alert(`${e.message}\n\n绑定信息已保存，不需要重新填 IP 和密码；`
                + '执行机恢复连接后再点一次「初始化」即可。');
        } else {
            alert(`初始化失败：${e.message}`);
        }
        await loadWorkspaceAgents();
    } finally {
        btn.disabled = false;
        btn.textContent = old;
    }
}

/**
 * 检查执行机的 cs-cloud 默认 agent（读值 + 存库）。
 *
 * 为什么值得单独一个按钮：`default_agent` 停在 csc 时，一切看起来都正常，
 * 但 AI 会话全跑在 csc 上——能力不加载、注入的环境变量全部落空。
 * 这个按钮不动机器配置（不纠正、不重启），可以随时点。
 *
 * 结果会入库：检查完刷新页面还能看到上次查到什么，不用反复点。
 * 「检查」和「入库」不分开——用户只想知道现在是什么，存不存不该他操心。
 */
async function checkAgentBaseline(id, btn) {
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '检查中…';
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/check-baseline`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const d = await resp.json();
        if (!resp.ok) throw new Error(d.message || d.error || '检查失败');
        if (!d.ok) throw new Error(d.message || d.code || '检查失败');

        const isCodex = d.agent === d.required_agent;
        // 结果已入库就直接重载，让页面从库里读——省得前端自己拼文案，也避免
        // 页面显示和服务端记录不一致。只有没存进去（机器还没初始化过，没有绑定行）
        // 才退回到就地渲染，并如实说明"没能存"。
        if (d.saved) {
            await loadWorkspaceAgents();
        } else {
            const row = btn.closest('.wa-agent-baseline');
            const val = row && row.querySelector('.wa-agent-baseline-val');
            const info = row && row.querySelector('.wa-agent-baseline-info');
            if (val) {
                val.textContent = isCodex
                    ? `${d.agent}（未能存库）`
                    : `${d.agent || '未知'} ⚠ 不是 ${d.required_agent}`;
                val.style.color = isCodex ? 'var(--g)' : 'var(--r)';
            }
            if (info) {
                info.title = `刚检查：当前是 ${d.agent || '未知'}。`
                    + '这台机器还没初始化过，结果没有绑定行可存，刷新后会丢。'
                    + '点「初始化/刷新」会建立绑定并记录基线。';
            }
        }
        if (isCodex) {
            showToast(`默认 agent 是 ${d.agent}，正常`, 'success');
        } else {
            // 说清楚后果，不只是"不一致"
            showToast(`默认 agent 是 ${d.agent || '未知'}，不是 ${d.required_agent}——所有会话会跑在 `
                + `${d.agent || '该 agent'} 上，能力和注入的变量都不生效。`
                + '点「初始化/刷新」会纠正并写入记录。', 'error');
        }
    } catch (e) {
        alert(`检查失败：${e.message}`);
    } finally {
        btn.disabled = false;
        btn.textContent = old;
    }
}

/**
 * 只刷新执行机信息（codex / cs-cloud 版本、检测时间），不重做初始化。
 * 版本平时不会自动变：daemon 会自动升级 codex，不刷新页面就一直显示旧值。
 */
async function waRefreshTools(id, btn) {
    const old = btn ? btn.textContent : '';
    if (btn) {
        btn.disabled = true;
        btn.textContent = '刷新中…';
    }
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/refresh-tools`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const d = await resp.json();
        if (!resp.ok || !d.success) throw new Error(d.message || d.error || '刷新失败');
        const t = d.tools || {};
        showToast(`已刷新：codex ${(t.codex || {}).version || '未知'}，`
            + `cs-cloud ${(t.cs_cloud || {}).version || '未知'}`, 'success');
        await loadWorkspaceAgents();
    } catch (e) {
        showToast(`刷新执行机信息失败：${e.message}`, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = old;
        }
    }
}

/**
 * 重启执行机上的 codex 子进程。**会中断这台机器上正在跑的会话**，所以必须确认。
 *
 * 注意这里不是 daemon 重启（`cs-cloud restart`）：那种会让整台机器的会话全断，
 * 不放在页面按钮里。
 */
async function restartAgentOnHost(id, btn) {
    if (!confirm('重启 codex 会中断这台执行机上正在跑的会话（通常几秒）。\n'
        + 'daemon 不受影响，其它机器也不受影响。\n\n继续？')) return;
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '重启中…';
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/restart-agent`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const d = await resp.json();
        if (!resp.ok || !d.ok) throw new Error(d.message || d.code || '重启失败');
        showToast(d.message || 'codex 已重启', 'success');
        await loadWorkspaceAgents();
    } catch (e) {
        alert(`重启失败：${e.message}`);
    } finally {
        btn.disabled = false;
        btn.textContent = old;
    }
}

/** 修复各步骤的中文名，报告里按这个说，不暴露内部 step key */
const WA_REPAIR_STEP_LABELS = {
    upgrade: '升级 cs-cloud',
    config_agent: '纠正默认 agent',
    restart_agent: '重启 codex',
    restart_daemon: '重启 daemon',
};

/**
 * 一键修复：升级 → 纠正 agent → 重启 codex → 重启 daemon。
 *
 * 只在执行机"已经不工作"时才该点：最后一步重启 daemon，**这台机器所有会话都会断**。
 * 所以确认框里把这条说在最前面，不藏在细节里。
 *
 * 失败时把每一步的结果列出来，而不是只说"修复失败"——人需要知道停在哪一步：
 * 停在 upgrade 是版本/网络问题，停在 config_agent 是 agent 没装或文件只读，
 * 处理方式完全不同。
 */
async function repairAgentHost(id, btn) {
    if (!confirm('修复会依次执行：\n'
        + '  1. 升级 cs-cloud\n'
        + '  2. 把默认 agent 纠正为 codex\n'
        + '  3. 重启 codex\n'
        + '  4. 重启 daemon\n\n'
        + '第 4 步会让这台执行机上**所有**正在跑的会话中断。\n'
        + '这是异常修复手段，执行机正常时不需要点。\n\n继续？')) return;
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '修复中…';
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/repair`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const d = await resp.json();
        const lines = (d.steps || []).map(s => {
            const name = WA_REPAIR_STEP_LABELS[s.step] || s.step;
            return `${s.ok ? '✓' : '✗'} ${name}：${s.message}`;
        }).join('\n');
        if (!resp.ok || !d.ok) {
            // 中止时也要把已完成的步骤显示出来，否则人不知道修到哪儿了
            const head = d.failedStep
                ? `修复在「${WA_REPAIR_STEP_LABELS[d.failedStep] || d.failedStep}」停下`
                : '修复失败';
            alert(`${head}\n\n${lines || (d.message || d.code || '')}`);
            return;
        }
        alert(`修复完成\n\n${lines}`);
        await loadWorkspaceAgents();
    } catch (e) {
        alert(`修复失败：${e.message}`);
    } finally {
        btn.disabled = false;
        btn.textContent = old;
    }
}

/**
 * 把技能组同步到我的执行机：后端 SSH 过去执行 cs-cloud skillhub 安装/升级。
 * 技能安装是逐条的，可能跑几十秒，按钮要禁用并显示进度。
 */
/**
 * 更新能力到执行机——走 SSE，边装边报进度。
 *
 * 一次同步可能好几分钟（大技能要逐个下载几百个资产，还会撞 429 退避），
 * 只等一个最终响应的话页面只能盯着"更新中…"，看不出卡在哪、还剩几个。
 *
 * 进度条按"已完成技能数 / 待装技能数"推进，装到第几个、正在装谁、
 * 是不是在退避重试，都写在下面那行小字里。
 */
/**
 * 在进度框里摊开"哪几个技能没装上、为什么"。
 *
 * 以前这些只塞进 hint.title，悬停才看得见；进度框 1.2 秒后自己收起，
 * 结果页面上只剩一句"安装失败"，执行机报的原始错误完全看不到。
 * 失败恰恰是最需要细节的时候——人得知道是欠费、限流、还是 hub 上没这个技能。
 */
function waRenderSyncFailures(box, r, whyText, topDetail) {
    if (!box) return;
    box.querySelectorAll('.wa-sync-fail').forEach(el => el.remove());

    const fails = Array.isArray(r.failures) ? r.failures : [];
    const wrap = document.createElement('div');
    wrap.className = 'wa-sync-fail';
    wrap.style.cssText = 'margin-top:6px;font-size:11px;line-height:1.6';

    const head = document.createElement('div');
    head.style.cssText = 'color:var(--r);margin-bottom:4px';
    head.textContent = `未装上 ${fails.length} 个${whyText ? '：' + whyText : ''}`;
    wrap.appendChild(head);

    if (fails.length) {
        const ul = document.createElement('ul');
        ul.style.cssText = 'margin:0;padding-left:16px;color:var(--t2)';
        fails.forEach(f => {
            const li = document.createElement('li');
            li.style.marginBottom = '2px';
            // 后端字段名是 phase（install / verify），不是 stage
            const stage = f.phase ? `（${f.phase === 'verify' ? '复验' : '安装'}）` : '';
            li.textContent = `${f.slug || '未知能力'}${stage} ${f.error || '未知错误'}`;
            // 执行机原始输出单独一行、可选中复制：报障时要把它贴给人看
            const d = String(f.detail || '').trim();
            if (d && d !== f.error) {
                const pre = document.createElement('div');
                pre.style.cssText = 'font-family:ui-monospace,Menlo,monospace;font-size:10px;'
                    + 'color:var(--t3);white-space:pre-wrap;word-break:break-all;'
                    + 'max-height:88px;overflow:auto;margin:2px 0 4px;padding:4px 6px;'
                    + 'background:var(--surface-3);border-radius:4px';
                pre.textContent = d;
                li.appendChild(pre);
            }
            ul.appendChild(li);
        });
        wrap.appendChild(ul);
    } else if (topDetail) {
        // 没有逐条失败信息（比如连接就没成功），至少把顶层原因露出来
        const pre = document.createElement('div');
        pre.style.cssText = 'font-family:ui-monospace,Menlo,monospace;font-size:10px;'
            + 'color:var(--t3);white-space:pre-wrap;word-break:break-all;'
            + 'max-height:120px;overflow:auto;padding:4px 6px;'
            + 'background:var(--surface-3);border-radius:4px';
        pre.textContent = topDetail;
        wrap.appendChild(pre);
    }
    box.appendChild(wrap);
}

function syncWorkspaceSkills(id, btn) {
    const card = btn.closest('.wa-item') || btn.parentElement;
    const hint = card?.querySelector('.wa-sync-hint');
    const box = card?.querySelector('.wa-sync-progress');
    const bar = box?.querySelector('.wa-sync-bar');
    const step = box?.querySelector('.wa-sync-step');
    const force = !!card?.querySelector('.wa-force')?.checked;
    const old = btn.textContent;

    // keep：失败时不要自动收起进度框——失败详情就挂在那里面，
    // 1.2 秒后藏起来等于刚显示就消失，人根本来不及看。
    const stop = (keep) => {
        btn.disabled = false;
        btn.textContent = old;
        if (box && !keep) setTimeout(() => { box.style.display = 'none'; }, 1200);
    };
    const setStep = (text, color) => {
        if (step) { step.textContent = text; step.style.color = color || 'var(--t3)'; }
    };
    const setPct = (done, total) => {
        if (!bar) return;
        // total 未知时给一条满格的浅色条表示"在跑但不计比例"
        bar.style.width = total > 0 ? `${Math.round((done / total) * 100)}%` : '100%';
        bar.style.opacity = total > 0 ? '1' : '0.35';
    };

    btn.disabled = true;
    btn.textContent = '更新中…';
    if (hint) { hint.textContent = ''; hint.title = ''; }
    if (box) {
        // 重试成功后旧的失败明细不能留着，否则页面同时说"成功"和列着上次的错误
        box.querySelectorAll('.wa-sync-fail').forEach(el => el.remove());
        box.style.display = 'block';
        setPct(0, 0);
    }
    setStep('连接执行机…');

    const qs = new URLSearchParams();
    if (force) qs.set('force', '1');
    // 与状态行同一组标签：装的范围就是页面上正在看的那部分
    const scopeTags = waScopeTags(id);
    if (scopeTags.length) qs.set('tags', scopeTags.join(','));
    const url = `${API_BASE}/api/workspace-agents/${encodeURIComponent(id)}/sync-skills/stream` +
        (qs.toString() ? `?${qs}` : '');

    // EventSource 自带断线重连，但这里同步不是幂等轻操作，重连会重复装。
    // 收到 done 就主动 close；出错也只报错不重连。
    const es = new EventSource(url, { withCredentials: true });
    let finished = false;

    es.addEventListener('progress', (ev) => {
        let p = {};
        try { p = JSON.parse(ev.data); } catch (_) { return; }
        if (p.total > 0) setPct(p.done || 0, p.total);
        const color = p.phase === 'retry' ? 'var(--y)' : p.phase === 'failed' ? 'var(--r)' : 'var(--t3)';
        setStep(p.message || p.phase || '', color);
    });

    es.addEventListener('done', (ev) => {
        finished = true;
        es.close();
        let d = {};
        try { d = JSON.parse(ev.data); } catch (_) {}
        const r = d.result || {};

        if (!d.ok) {
            // 部分成功也要露出来：已经装上的不该被一句"失败"盖掉。
            //
            // 以前把 detail 只塞进 hint.title（悬停才看得见），页面上只剩一个错误码，
            // 等于没告诉人为什么失败。现在直接在进度框里摊开：每条失败带
            // slug + 阶段 + 错误码 + 执行机原始输出。
            const done = (r.installed || []).length ? `（已装：${r.installed.join('、')}）` : '';
            const raw = String(r.detail || d.error || '').trim();
            // 429 是 hub 网关对单连接的资产请求数有上限（第 65 个文件起），
            // cs-cloud 每次重试都从第一个文件重新下载，所以等和重试都过不去；
            // 勾"强制覆盖"只会再下一遍、更糟。大插件要拆成单个技能装。
            const why = /429|Too Many Requests/i.test(raw)
                ? 'hub 限流 429：网关限制单条连接最多约 65 个资产请求，插件文件多（上百个）必然撞上；'
                    + 'cs-cloud 失败后从头重下，重试无效。请改为逐个技能安装，或联系 hub 维护方调大上限。'
                : '';
            setStep(`✗ ${d.message || d.error || '同步失败'}${done}`, 'var(--r)');
            waRenderSyncFailures(box, r, why, raw);
            if (hint) { hint.textContent = ''; hint.title = ''; hint.style.color = ''; }
            setPct(0, 0);
            stop(true);
            return;
        }
        if (d.reason === 'NO_SKILLS') {
            setStep('当前使用场景（或能力组）没有条目，没有要装的', 'var(--y)');
            stop();
            return;
        }

        const parts = [];
        if ((r.changed || []).length) parts.push(`升级 ${r.changed.length} 个`);
        if ((r.repaired || []).length) parts.push(`补装 ${r.repaired.length} 个（记录有、文件不在）`);
        if ((r.reinstalled || []).length) parts.push(`覆盖 ${r.reinstalled.length} 个（版本未变）`);
        if ((r.skipped || []).length) parts.push(`已是最新 ${r.skipped.length} 个`);
        // 落盘目录：agent 选错时（csc → ~/.costrict/skills）一眼能看出来
        const where = r.dir ? ` → ${r.dir}/skills` : '';
        setStep('✓ ' + (parts.join('，') || '完成') + where, 'var(--g)');
        setPct(1, 1);
        stop();
        // 装完立刻刷新状态行，不用手动刷页面
        const st = card?.querySelector('.wa-skill-status[data-id]');
        if (st) refreshWorkspaceSkillStatus(Number(st.dataset.id), st);
    });

    // 连不上或流被中断：EventSource 的 error 在正常关闭时也会触发，靠 finished 区分
    es.addEventListener('error', () => {
        if (finished) return;
        finished = true;
        es.close();
        setStep('✗ 连接中断（同步可能仍在执行机上继续，稍后可再点更新核对状态）', 'var(--r)');
        setPct(0, 0);
        stop();
    });
}

async function deleteWorkspaceAgent(btn) {
    const item = btn.closest('.wa-item');
    if (!item) return;
    const waId = item.dataset.id;

    // 先问清楚"谁在用"，把名单摆出来再确认。
    // 删模板会连带删掉这些人的运行时绑定 —— 他们机器上的目录还在，
    // 但平台不再能替他们跑任务，必须让他们知道，而不是只问一句"确定吗"。
    let users = [];
    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(waId)}/users`);
        if (resp.ok) { const d = await resp.json(); users = d.users || []; }
    } catch (e) { /* 取不到名单不阻塞，退化为普通确认 */ }

    if (users.length) {
        const who = users.map(u => {
            const name = u.employee_name ? `${u.employee_name}（${u.employee_id}）` : u.employee_id;
            const where = u.cloud_ip ? ` @ ${u.cloud_ip}` : '';
            const bad = u.init_status !== 'ok' ? ' · 未就绪' : '';
            return `  · ${name}${where}${bad}`;
        }).join('\n');
        const msg = `【警告】这个工作区正被 ${users.length} 人使用：\n\n${who}\n\n` +
            `删除后：\n` +
            `  1. 上述所有人的运行时绑定会一并删除，他们将无法再用这个工作区跑任务；\n` +
            `  2. 他们需要重新初始化才能恢复；\n` +
            `  3. 机器上的工作空间目录与文件不会被删除。\n\n` +
            `确定要删除吗？`;
        if (!confirm(msg)) return;
    } else {
        if (!confirm('这个工作区目前没有使用者。删除后平台不再管理它（不会删除机器上的工作空间与文件）。继续？')) return;
    }

    try {
        const resp = await fetch(`${API_BASE}/api/workspace-agents/${encodeURIComponent(waId)}`, { method: 'DELETE' });
        if (!resp.ok) { const d = await resp.json(); throw new Error(d.error || '失败'); }
        await loadWorkspaceAgents();
    } catch (e) { alert(`删除失败：${e.message}`); }
}


function addQuickAction() {
    const listEl = document.getElementById('quick-actions-list');
    if (!listEl) return;

    // 获取当前配置的数量作为新索引
    const currentCount = listEl.querySelectorAll('.quick-action-item').length;
    const index = currentCount;

    const newItem = document.createElement('div');
    newItem.className = 'quick-action-item';
    newItem.style.cssText = 'display:flex;gap:8px;align-items:center;padding:8px 12px;background:var(--surface-3);border-radius:8px';
    newItem.innerHTML = `
        <input type="checkbox" id="qa-global-${index}" style="width:16px;height:16px;cursor:pointer" title="勾选=所有用户使用(全局)，不勾选=仅自己使用(本地)" onchange="onQuickActionGlobalChange(this)">
        <input type="text" id="qa-icon-${index}" value="🚀" placeholder="图标" style="width:60px;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px;text-align:center">
        <input type="text" id="qa-label-${index}" value="" placeholder="标签名称" style="width:120px;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px">
        <input type="text" id="qa-prompt-${index}" value="" placeholder="提示词" style="flex:1;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px">
        <button class="btn btn-secondary" onclick="this.parentElement.remove()" style="padding:6px 10px;font-size:12px;color:var(--r)" aria-label="删除"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#trash"></use></svg></button>
    `;
    listEl.appendChild(newItem);
}

function onQuickActionGlobalChange(checkbox) {
    if (checkbox.checked && !confirm('确认设为全局快捷操作？\n全局操作将保存到配置文件，所有用户均可使用。')) {
        checkbox.checked = false;
    }
}

function removeQuickAction(index, isGlobal) {
    const msg = isGlobal
        ? '此快捷操作为全局配置，删除后所有用户将无法使用。确认删除？\n（需点击"保存配置"才会生效）'
        : '确认删除此快捷操作？\n（需点击"保存配置"才会生效）';
    if (!confirm(msg)) return;
    const item = document.querySelector(`#qa-icon-${index}`);
    if (item && item.parentElement) {
        item.parentElement.remove();
    }
}

async function testAIConnection() {
    // 优先读取表单当前输入，未填则 fallback 到已保存配置
    const formBaseUrl = document.getElementById('ai-base-url')?.value?.trim();
    const formHookToken = document.getElementById('ai-hook-token')?.value?.trim();
    const savedConfig = getOpenClawConfig() || {};
    const baseUrl = formBaseUrl || savedConfig.baseUrl;
    const hookToken = formHookToken || savedConfig.hookToken;

    if (!baseUrl || !hookToken) {
        const statusEl = document.getElementById('ai-connection-status');
        statusEl.textContent = '⚠️ 请先配置服务地址和 Token';
        statusEl.style.color = 'var(--y)';
        showToast('请先填写并保存配置', 'warning');
        return;
    }

    const statusEl = document.getElementById('ai-connection-status');
    statusEl.textContent = '测试中...';
    statusEl.style.color = 'var(--y)';

    try {
        const response = await fetch(`${API_BASE}/api/ai/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: 'ping',
                agent_id: '',
                base_url: baseUrl,
                hook_token: hookToken
            })
        });
        const result = await response.json();
        if (result.error) throw new Error(result.error);
        // 已经有了气泡，就别再在按钮旁留一份同样的文字
        statusEl.textContent = '';
        showToast('OpenClaw 服务连接成功', 'success');
    } catch (error) {
        statusEl.textContent = `❌ 连接失败: ${error.message}`;
        statusEl.style.color = 'var(--r)';
    }
}

async function saveAIConfig() {
    const baseUrl = document.getElementById('ai-base-url')?.value?.trim();
    const hookToken = document.getElementById('ai-hook-token')?.value?.trim();

    if (!baseUrl) {
        showToast('请输入 OpenClaw 服务地址', 'error');
        return;
    }
    if (!hookToken) {
        showToast('请输入认证 Token', 'error');
        return;
    }

    // 验证 URL 格式
    try {
        new URL(baseUrl);
    } catch (e) {
        showToast('服务地址格式不正确', 'error');
        return;
    }

    // 收集快捷操作配置（勾选=全局，不勾选=本地）
    const globalActions = [];
    const localActions = [];
    const items = document.querySelectorAll('.quick-action-item');
    items.forEach((item) => {
        const globalCheck = item.querySelector('input[id^="qa-global-"]');
        const iconInput = item.querySelector('input[id^="qa-icon-"]');
        const labelInput = item.querySelector('input[id^="qa-label-"]');
        const promptInput = item.querySelector('input[id^="qa-prompt-"]');
        if (iconInput && labelInput && promptInput) {
            const icon = iconInput.value.trim() || '🚀';
            const label = labelInput.value.trim();
            const prompt = promptInput.value.trim();
            if (label && prompt) {
                const action = { icon, label, prompt };
                if (globalCheck?.checked) {
                    globalActions.push(action);
                } else {
                    localActions.push(action);
                }
            }
        }
    });

    // 保存 base_url 和 hook_token 到 cookie
    saveOpenClawConfig(baseUrl, hookToken);

    // 保存本地快捷操作到 cookie
    saveOpenClawQuickActions(localActions);

    // 收集快捷操作和设置，保存到后端配置文件（仅全局）
    const defaultAgent = document.getElementById('ai-default-agent')?.value?.trim();
    const temperature = parseFloat(document.getElementById('ai-temperature')?.value) || 0.7;
    const maxTokens = parseInt(document.getElementById('ai-max-tokens')?.value) || 2000;
    const stream = document.getElementById('ai-stream')?.checked ?? true;

    // 只提交 openclaw：CSC 执行机配置有自己的保存按钮（saveCscExecutorConfig）。
    // 以前这里顺手把 CSC 子页的输入框一起带上，但那几个 id 不在本页 DOM 里，
    // 拼出来永远是空串，既存不进去、又会把库里已有的值覆盖掉。
    const config = {
        openclaw: {
            base_url: baseUrl,
            hook_token: hookToken,
            default_agent: defaultAgent
        },
        quick_actions: globalActions,
        settings: {
            stream,
            max_tokens: maxTokens,
            temperature
        }
    };

    try {
        const response = await fetch(`${API_BASE}/api/ai/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config)
        });
        const result = await response.json();

        if (result.success) {
            // 更新本地缓存
            if (aiConfigData) {
                if (!aiConfigData.openclaw) aiConfigData.openclaw = {};
                aiConfigData.openclaw.base_url = baseUrl;
                aiConfigData.openclaw.hook_token = hookToken;
                aiConfigData.openclaw.default_agent = defaultAgent;
                aiConfigData.quick_actions = globalActions;
                aiConfigData.settings = config.settings;
            }
            showToast('AI配置已保存', 'success');
        } else {
            showToast('保存失败: ' + (result.error || '未知错误'), 'error');
        }
    } catch (error) {
        showToast('请求失败: ' + error.message, 'error');
    }

    // 重新渲染以更新状态显示
    renderSettingsAIConfigUI();
}

function toggleCscPasswordVisibility() {
    const input = document.getElementById('csc-cloud-password');
    if (input) {
        input.type = input.type === 'password' ? 'text' : 'password';
    }
}

/**
 * 保存「CSC 执行机基础配置」。
 *
 * 不走 `saveAIConfig()`：那个是 OpenClaw 子页的保存，会先校验 base_url /
 * hook_token（CSC 页没有这些输入框），必然直接 return。这里独立提交，
 * 只写执行机地址、密码、插件目录。密码留空 = 沿用库里已保存的。
 */
async function saveCscExecutorConfig(btn) {
    const cloudIp = document.getElementById('csc-cloud-ip')?.value?.trim();
    const cloudPassword = document.getElementById('csc-cloud-password')?.value?.trim();
    const pluginDir = document.getElementById('csc-plugin-dir')?.value?.trim();

    if (!cloudIp) {
        showToast('请填写执行机 IP', 'warning');
        return;
    }
    const oldText = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
        const resp = await fetch(`${API_BASE}/api/ai/csc/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cloud_ip: cloudIp, cloud_password: cloudPassword, plugin_dir: pluginDir })
        });
        const r = await resp.json();
        if (resp.ok && r.success) {
            // 本地 cookie 也更新一份，作为"只测试不保存"时的兜底显示
            if (cloudPassword) saveCSCConfig(cloudIp, cloudPassword, pluginDir || '');
            showToast('执行机配置已保存', 'success');
            // 保存会顺带重新绑定预置工作区，刷新一下让卡片反映最新状态
            loadWorkspaceAgents();
        } else {
            showToast('保存失败：' + (r.error || '未知错误'), 'error');
        }
    } catch (e) {
        showToast('请求失败：' + e.message, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = oldText; }
    }
}

/**
 * 检查执行机：SSH / csc / codex 三项**各自独立**出结果。
 *
 * 以前是串成一条链——SSH 失败就只回一句"连接失败"，看不出机器上到底
 * 缺什么。后端现在一次返回三项，页面并排显示，失败项单独红、成功项单独绿。
 */
/**
 * 一键安装 cs-bridge + codex。
 *
 * 后端是异步任务：POST 拿到 session 后按 2s 轮询进度。
 * 其中「重启 csc cloud」会在执行机上起后台任务并打印登录链接，
 * 我们把链接渲染出来让人点，点完登录后执行机侧会自己继续，
 * 前端靠 login_state 变成 ok 自动往下走——不需要人再点任何按钮。
 */
const CSC_SETUP_POLL_MS = 2000;
let _cscSetupTimer = null;
let _cscSetupPwd = '';
let _cscSetupBtn = null;

async function installCscExecutor(btn) {
    const cloudIp = document.getElementById('csc-cloud-ip')?.value?.trim();
    const cloudPassword = document.getElementById('csc-cloud-password')?.value?.trim();
    const panel = document.getElementById('csc-setup-panel');
    if (!panel) return;
    if (!cloudIp) return showToast('请先填写执行机 IP', 'warning');
    if (!cloudPassword) return showToast('请先填写 root 密码（本机已保存密码时可留空）', 'warning');

    // 安装阶段不选模型：可用模型清单（model-catalog.json）是 csc cloud 启动后
    // 从服务端下发的，没装 csc 时根本不存在。所以选择放到流程最后一步，
    // 装完把清单读出来再让人选。
    const tip = `将在 ${cloudIp} 上安装 cs-bridge 与 codex、切换默认 agent。\n\n`
        + '装完后会让你从该机器支持的模型里选一个作为默认模型。\n'
        + '过程中会重启 csc cloud，若需登录会在面板里给出链接。是否继续？';
    if (!confirm(tip)) return;

    panel.style.display = 'block';
    panel.innerHTML = `
        <div style="font-size:12px;color:var(--t2);margin-bottom:8px">
            将在 <strong>${escapeHtml(cloudIp)}</strong> 上安装 csc 与 codex、切换默认 agent，
            装完后选择默认模型。
        </div>
        <div style="font-size:11px;color:var(--t3);margin-bottom:10px">
            过程中会重启 csc cloud，若需登录会在下方给出链接，点击完成后自动继续。
        </div>
        <button class="btn btn-primary" id="csc-setup-go" style="padding:6px 16px;font-size:12px">开始安装</button>
        <button class="btn btn-secondary" id="csc-setup-cancel" style="padding:6px 16px;font-size:12px;margin-left:8px">取消</button>`;

    document.getElementById('csc-setup-cancel').onclick = () => {
        panel.style.display = 'none'; panel.innerHTML = '';
    };
    document.getElementById('csc-setup-go').onclick =
        () => startCscSetupInstall(cloudIp, cloudPassword, btn, panel);
}

/** 真正发起安装：POST 拿到 session 后开始轮询。 */
async function startCscSetupInstall(cloudIp, cloudPassword, btn, panel) {
    if (_cscSetupTimer) { clearInterval(_cscSetupTimer); _cscSetupTimer = null; }
    btn.disabled = true;
    _cscSetupBtn = btn;
    panel.innerHTML = '<div style="font-size:12px;color:var(--t3)">正在连接执行机…</div>';

    try {
        const r = await fetch(`${API_BASE}/api/ai/csc/setup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ cloud_ip: cloudIp, cloud_password: cloudPassword }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) {
            panel.innerHTML = `<div style="font-size:12px;color:#ef4444">启动失败：${escapeHtml(d.error || `HTTP ${r.status}`)}</div>`;
            btn.disabled = false;
            return;
        }
        _cscSetupPwd = cloudPassword;
        renderCscSetup(d.session);
        _cscSetupTimer = setInterval(() => pollCscSetup(d.session.id, btn), CSC_SETUP_POLL_MS);
    } catch (e) {
        panel.innerHTML = `<div style="font-size:12px;color:#ef4444">启动失败：${escapeHtml(e.message)}</div>`;
        btn.disabled = false;
    }
}

async function pollCscSetup(sid, btn) {
    const panel = document.getElementById('csc-setup-panel');
    if (!panel) return;
    try {
        const r = await fetch(`${API_BASE}/api/ai/csc/setup/${encodeURIComponent(sid)}`, { credentials: 'include' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) {
            // 会话过期（服务重启 / 接口 4xx-5xx）就停止轮询，但原因必须留在面板上
            if (_cscSetupTimer) { clearInterval(_cscSetupTimer); _cscSetupTimer = null; }
            panel.insertAdjacentHTML('beforeend',
                `<div style="margin-top:10px;font-size:12px;color:#ef4444">轮询已停止：${escapeHtml(d.error || `HTTP ${r.status}`)}`
                + '（会话已失效，请重新点击「⬇ 安装 cs-bridge + codex」，已完成的步骤会自动跳过）</div>');
            btn.disabled = false;
            return;
        }
        renderCscSetup(d.session);
        // waiting_model：流程已走到最后一步，停下等选模型 —— 保持轮询没必要，停掉
        if (d.session.done || hasWaitingStep(d.session, 'waiting_model')) {
            if (_cscSetupTimer) { clearInterval(_cscSetupTimer); _cscSetupTimer = null; }
            btn.disabled = false;
        }
        if (d.session.done) {
            showToast(d.session.error ? `安装未完成：${d.session.error}` : '安装完成',
                d.session.error ? 'error' : 'success');
        }
    } catch (e) { /* 网络抖动，下一轮再试 */ }
}

/** 会话里是否有处于某状态的步骤。 */
function hasWaitingStep(s, state) {
    return (s.steps || []).some(x => x.state === state);
}

/** 用户在最后一步选定模型后调用。 */
async function applyCscSetupModel(sid, btn) {
    btn = btn || _cscSetupBtn;
    const panel = document.getElementById('csc-setup-panel');
    const sel = document.getElementById('csc-setup-model');
    const goBtn = document.getElementById('csc-setup-model-apply');
    if (!panel || !sel) return;
    const model = sel.value;
    if (!model) return showToast('请选择模型', 'warning');
    if (goBtn) { goBtn.disabled = true; goBtn.textContent = '应用中…'; }
    try {
        const r = await fetch(`${API_BASE}/api/ai/csc/setup/${encodeURIComponent(sid)}/model`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ model, cloud_password: _cscSetupPwd }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) {
            showToast(`设置模型失败：${d.error || `HTTP ${r.status}`}`, 'error');
            if (goBtn) { goBtn.disabled = false; goBtn.textContent = '使用该模型'; }
            return;
        }
        renderCscSetup(d.session);
        const step = (d.session.steps || []).find(x => x.id === 'model_switch');
        showToast(step && step.state === 'ok' ? step.detail : '模型已设置', 'success');
        btn.disabled = false;
    } catch (e) {
        showToast(`设置模型失败：${e.message}`, 'error');
        if (goBtn) { goBtn.disabled = false; goBtn.textContent = '使用该模型'; }
    }
}

/**
 * 是否处于"等待用户在浏览器登录"的状态。
 *
 * 只看 login_url 不够：它会一直保留（便于回溯历史），登录成功后仍在。
 * 198.51.100.130 上就出现过登录已完成、页面还挂着"需要在浏览器完成登录"，
 * 用户以为要再点一次。
 */
function cscSetupWaitingLogin(s) {
    if (!s) return false;
    return s.login_state === 'pending' && !s.done;
}

function renderCscSetup(s) {
    const panel = document.getElementById('csc-setup-panel');
    if (!panel) return;
    const icon = st => ({
        pending: '⚪', running: '⏳', waiting_login: '👉', waiting_model: '👉',
        ok: '✅', skipped: '⏭', failed: '❌',
    }[st] || '⚪');
    const color = st => (st === 'failed' ? '#ef4444' : st === 'ok' ? '#22c55e'
        : (st === 'waiting_login' || st === 'waiting_model') ? '#f59e0b' : 'var(--t3)');

    const rows = s.steps.map(x => `
        <div style="display:flex;gap:8px;align-items:flex-start;padding:3px 0">
            <span style="flex:0 0 16px">${icon(x.state)}</span>
            <span style="flex:0 0 200px;font-size:12px;color:${color(x.state)}">${escapeHtml(x.title)}</span>
            <span style="flex:1;font-size:11px;color:var(--t3);word-break:break-all">${escapeHtml(x.detail || '')}</span>
        </div>`).join('');

    // 登录步骤：优先给可点链接；识别不到就把执行机日志原文摆出来。
    // 各版本 csc 的措辞不固定（`Didn't open? Visit …` /
    // `Login URL: …` + `Please open the URL above manually`），
    // 靠正则猜永远滞后一步——原文里那行链接人一眼就能看到。
    const loginLog = s.login_log
        ? `<pre style="margin:6px 0 0;padding:8px;background:#0b0d10;color:#c9d1d9;border-radius:4px;
                     font-size:11px;line-height:1.5;max-height:200px;overflow:auto;white-space:pre-wrap;
                     word-break:break-all;user-select:all">${escapeHtml(s.login_log)}</pre>`
        : '';
    // 只在"正在等登录"时显示。登录完成后 login_url 仍然保留（便于回溯），
    // 若只看 login_url 不判状态，登录完了框还在，用户会以为还得再点一次。
    // （198.51.100.130 实测：登录成功后提示一直挂着。）
    const waitingLogin = cscSetupWaitingLogin(s);
    const loginBox = (waitingLogin && (s.login_url || loginLog)) ? `
        <div style="margin-top:10px;padding:10px;background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.4);border-radius:6px">
            <div style="font-size:12px;color:#f59e0b;margin-bottom:6px">需要在浏览器完成登录（点完会自动继续，本页无需其他操作）</div>
            ${s.login_url
                ? `<a href="${escapeHtml(s.login_url)}" target="_blank" rel="noopener"
                      style="font-size:12px;color:var(--c);word-break:break-all">${escapeHtml(s.login_url)}</a>
                   ${loginLog}`
                : `<div style="font-size:12px;color:var(--t2);margin-bottom:4px">
                       没识别出登录链接，请从下面的执行机输出里找到链接并访问：
                   </div>${loginLog}`}
        </div>` : '';

    // 需要人工介入时（典型：csc cloud restart 失败，首次初始化必须在
    // 执行机上交互式完成），单独给一个醒目区块 + 可复制的命令，
    // 而不是只把错误文字塞在一行里。
    const manualBox = (s.manual_action && s.error) ? `
        <div style="margin-top:10px;padding:10px;background:rgba(239,68,68,.08);
                    border:1px solid rgba(239,68,68,.35);border-radius:6px">
            <div style="font-size:12px;color:#ef4444;margin-bottom:6px">需要手动处理</div>
            <div style="font-size:12px;color:var(--t2);line-height:1.6">
                请登录执行机 <strong>${escapeHtml(s.host)}</strong>，手动执行：
            </div>
            <pre style="margin:6px 0;padding:6px 8px;background:var(--surface-3);border-radius:4px;
                        font-size:12px;color:var(--t);cursor:pointer;user-select:all"
                 title="点击复制" onclick="navigator.clipboard&&navigator.clipboard.writeText('${escapeHtml(s.manual_action)}')"
            >${escapeHtml(s.manual_action)}</pre>
            <div style="font-size:11px;color:var(--t3);line-height:1.6">
                首次初始化会打开浏览器要求登录，完成后终端显示 <code>Login successful</code>。
                然后回到本页重新点击「⬇ 安装 csc + codex」——已完成的步骤会自动跳过。
            </div>
        </div>` : '';

    const errBox = s.error && !s.manual_action ? `
        <div style="margin-top:10px;font-size:12px;color:#ef4444">${escapeHtml(s.error)}</div>` : '';

    // 最后一个环节：让用户从这台机器实际的模型清单里选。
    // 清单是 csc cloud 起来之后才下发的，所以只能到这一步才有得选。
    const waitingModel = (s.steps || []).some(x => x.state === 'waiting_model');
    const modelBox = (waitingModel && (s.models || []).length) ? `
        <div style="margin-top:10px;padding:10px;background:rgba(59,130,246,.08);
                    border:1px solid rgba(59,130,246,.35);border-radius:6px">
            <div style="font-size:12px;color:var(--t2);margin-bottom:6px">
                安装已完成，请选择默认模型
            </div>
            <select id="csc-setup-model" style="padding:5px 8px;background:var(--surface-3);
                    border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px;
                    min-width:280px;margin-right:8px">
                ${(s.models || []).map(m => `<option value="${escapeHtml(m)}"${
                    m === s.current_model ? ' selected' : ''}>${escapeHtml(m)}${
                    m === s.current_model ? '（当前）' : ''}</option>`).join('')}
            </select>
            <button class="btn btn-primary" id="csc-setup-model-apply"
                    style="padding:5px 14px;font-size:12px">使用该模型</button>
        </div>` : '';

    panel.innerHTML = `
        <div style="font-size:12px;color:var(--t2);margin-bottom:8px">
            ${escapeHtml(s.host)} · ${waitingModel ? '待选择模型' : (s.done ? '已结束' : '进行中')}
        </div>
        ${rows}
        ${loginBox}
        ${modelBox}
        ${manualBox}
        ${errBox}`;

    if (modelBox) {
        const applyBtn = document.getElementById('csc-setup-model-apply');
        if (applyBtn) applyBtn.onclick = () => applyCscSetupModel(s.id, _cscSetupBtn);
    }
}

async function checkCscExecutor(btn) {
    const cloudIp = document.getElementById('csc-cloud-ip')?.value?.trim();
    const cloudPassword = document.getElementById('csc-cloud-password')?.value?.trim();
    const box = document.getElementById('csc-check-results');
    if (!cloudIp) {
        showToast('请先填写执行机 IP', 'warning');
        return;
    }
    if (!box) return;
    box.style.display = 'block';
    box.innerHTML = '<span style="font-size:12px;color:var(--t3)">检查中…（SSH、csc、codex 依次探测）</span>';

    const oldText = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
    try {
        const resp = await fetch(`${API_BASE}/api/ai/csc/check`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // 密码留空时后端无法登录；这里明确要求填，避免把"未填"当成"机器没装"
            body: JSON.stringify({ cloud_ip: cloudIp, cloud_password: cloudPassword || '' })
        });
        const r = await resp.json();
        box.innerHTML = renderCscChecks(r, !!cloudPassword);
    } catch (e) {
        box.innerHTML = `<span style="font-size:12px;color:var(--r)">检查失败：${escapeHtml(e.message)}</span>`;
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = oldText; }
    }
}

/** 三项并排渲染，每项独立的成败与原因。 */
function renderCscChecks(r, hasPassword) {
    const checks = r.checks || {};
    const order = ['ssh', 'bridge', 'codex'];
    const icon = { ssh: '🔌', bridge: '🌉', codex: '🤖' };
    const cells = order.map(key => {
        const c = checks[key] || {};
        // codex 装了多份且版本不一致时给黄色警告：升级只改一份，daemon 跑的可能还是旧的
        const warn = key === 'codex' && c.ok && c.consistent === false;
        const color = c.ok ? (warn ? 'var(--y)' : 'var(--g)') : 'var(--r)';
        const mark = c.ok ? (warn ? '⚠' : '✓') : '✗';
        let sub = '';
        let extra = '';
        if (c.ok) {
            if (key === 'ssh' && c.elapsed_ms != null) sub = `${c.elapsed_ms} ms`;
            else if (key === 'codex' && c.version && c.up_to_date === false) sub = `v${c.version} → v${c.latest_version}（需升级）`;
            else if (key === 'codex' && c.version && c.up_to_date === true) sub = `v${c.version}（最新）`;
            else if (c.version) sub = `v${c.version}`;
            else sub = c.path || '已安装';
            if (warn) {
                // 各落点逐条列出，点明哪个是升级写的、哪个是 daemon 跑的
                const rows = (c.candidates || []).map(x => {
                    // 平台升级只写 <安装根>/bin/codex（即 .../.costrict/bin/codex）；
                    // daemon 跑的是 cs-bridge 自己管理的 app-server 版本目录；其余是别处单独装的副本
                    const tag = x.path.indexOf('/.codex/packages/') >= 0 ? 'daemon 实际运行'
                        : (x.path === '/usr/local/bin/codex' ? '软链'
                        : (x.path.indexOf('/.costrict/bin/') >= 0 ? '平台升级写入' : '其他落点'));
                    return `<div style="margin-top:2px">v${escapeHtml(String(x.version || '?'))} · ${escapeHtml(tag)} · <span style="word-break:break-all">${escapeHtml(x.path)}</span></div>`;
                }).join('');
                extra = `<div style="font-size:10px;color:var(--y);margin-top:4px;line-height:1.5">共 ${(c.candidates || []).length} 份、版本不一致，升级只更新其中一份：${rows}</div>`;
                sub = `v${c.version}（多份不一致）`;
            }
        } else {
            sub = c.detail || '未通过';
        }
        return `<div style="flex:1;min-width:0;padding:8px 10px;background:var(--surface-2);border-radius:8px;border-left:3px solid ${color}">
            <div style="font-size:12px;color:${color};font-weight:600">${icon[key]} ${escapeHtml(c.label || key)} ${mark}</div>
            <div style="font-size:11px;color:var(--t3);margin-top:3px;word-break:break-all">${escapeHtml(sub)}</div>
            ${extra}
        </div>`;
    }).join('');
    const hint = !hasPassword
        ? '<div style="font-size:11px;color:var(--y);margin-top:6px">当前密码框为空，本次用的是"未填密码"检查——填上密码后再点一次才能得出真实结论。</div>'
        : '';
    return `<div style="display:flex;gap:8px">${cells}</div>${hint}`;
}

/** 老 SSH 调用方式的完整链路测试：SSH + 插件目录 + 在机器上真跑一次 csc。 */
async function testCSCConnection() {
    const cloudIp = document.getElementById('csc-cloud-ip')?.value?.trim();
    const cloudPassword = document.getElementById('csc-cloud-password')?.value?.trim();
    const pluginPath = document.getElementById('csc-plugin-dir')?.value?.trim();
    if (!cloudIp || !cloudPassword) {
        showToast('请先在「CSC 执行机基础配置」里填写 IP 和后台密码', 'warning');
        return;
    }
    if (!pluginPath) {
        showToast('请先填写 reliability_helper 存放路径', 'warning');
        return;
    }
    const statusEl = document.getElementById('csc-connection-status');
    statusEl.textContent = '测试中...';
    statusEl.style.color = 'var(--y)';
    try {
        const response = await fetch(`${API_BASE}/api/ai/csc/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cloud_ip: cloudIp, cloud_password: cloudPassword, plugin_path: pluginPath })
        });
        const result = await response.json();
        if (response.ok && result.ok) {
            statusEl.textContent = '✅ 连接成功，csc 执行正常';
            statusEl.style.color = 'var(--g)';
            const tipEl = document.getElementById('csc-server-tip');
            if (tipEl) tipEl.style.display = 'none';
        } else if (response.ok && result.serverNotRunning) {
            statusEl.textContent = '';
            statusEl.style.color = 'var(--y)';
            const tipEl = document.getElementById('csc-server-tip');
            if (tipEl) { tipEl.textContent = result.output; tipEl.style.display = 'block'; }
        } else if (response.ok && !result.ok) {
            statusEl.textContent = '⚠️ csc 执行失败';
            statusEl.style.color = 'var(--y)';
            const tipEl = document.getElementById('csc-server-tip');
            if (tipEl) { tipEl.textContent = result.output || ''; tipEl.style.display = 'block'; }
        } else {
            const errMsg = result.error || '未知错误';
            const friendlyMsg = errMsg.includes('authentication') ? 'SSH 认证失败，请检查密码'
                : errMsg.includes('ENOTFOUND') || errMsg.includes('ECONNREFUSED') ? '无法连接目标 IP，请检查云端 IP 地址'
                : errMsg.includes('timed out') || errMsg.includes('ETIMEDOUT') ? '连接超时，请检查 IP 是否可达'
                : errMsg;
            statusEl.textContent = `❌ ${friendlyMsg}`;
            statusEl.style.color = 'var(--r)';
        }
    } catch (error) {
        statusEl.textContent = '❌ 请求失败，请检查服务是否运行';
        statusEl.style.color = 'var(--r)';
    }
}

// ==================== CRH Token配置 ====================

function loadSettingsCrhConfig() {
    const container = document.getElementById('settings-crh-content');
    if (!container) return;

    const savedIpdToken = getCrhToken();
    const savedAuth = getCrhAuth();
    // 同时拉取后端 system_settings（失败原因分类同步开关等）
    fetch(`${API_BASE}/api/system-settings`)
        .then(r => r.json())
        .then(result => {
            const settings = result.data || {};
            renderCrhConfigUI(savedIpdToken, savedAuth, settings);
        })
        .catch(() => renderCrhConfigUI(savedIpdToken, savedAuth, {}));
}

function renderCrhConfigUI(savedIpdToken, savedAuth, settings) {
    const container = document.getElementById('settings-crh-content');
    if (!container) return;
    settings = settings || {};

    const hasIpdToken = !!savedIpdToken;
    const hasAuth = !!savedAuth;
    const bothSet = hasIpdToken && hasAuth;

    const syncFailureToCrh = settings.sync_failure_to_crh === 'true' || settings.sync_failure_to_crh === '1';

    let html = `
        <div class="stat-card" style="padding:24px">
            <h3 style="font-size:18px;color:var(--c);margin-bottom:20px">CRH 设置</h3>
            <p style="color:var(--t2);font-size:13px;margin-bottom:24px">
                配置 CRH 平台的两个访问令牌，用于流水线编辑、定时任务修改等操作。
                <strong>两个令牌都必须配置，否则定时任务修改无法同步到 CRH 平台。</strong>
            </p>

            ${!bothSet ? `
            <div style="padding:12px 16px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.3);border-radius:10px;margin-bottom:20px;color:var(--y);font-size:13px">
                ⚠️ ${!hasAuth ? 'CRH 令牌' : ''}${!hasAuth && !hasIpdToken ? '和' : ''}${!hasIpdToken ? 'IPD 令牌' : ''}未配置，定时任务修改将无法同步到 CRH 平台。
            </div>` : ''}

            <div style="margin-bottom:20px">
                <label style="display:block;color:var(--t2);font-size:12px;margin-bottom:6px;font-weight:600">CRH 令牌（Authorization）</label>
                <div style="display:flex;gap:8px;align-items:center">
                    <input type="password" id="crh-auth-input" value="${escapeHtml(savedAuth || '')}"
                        placeholder="请输入 CRH 令牌"
                        style="flex:1;padding:10px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px;box-sizing:border-box">
                    <button class="btn btn-secondary" onclick="toggleCrhAuthVisibility()" style="padding:8px 12px;font-size:12px" title="显示/隐藏" aria-label="显示/隐藏"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#eye"></use></svg></button>
                </div>
                <p style="color:var(--t3);font-size:11px;margin-top:6px;line-height:1.6">
                    获取方式：登录 <a href="https://crh.sangfor.com" target="_blank" style="color:var(--c)">CRH 平台</a> → 点击右上角头像 → 选择「CRH 令牌」 → 复制
                </p>
            </div>

            <div style="margin-bottom:20px">
                <label style="display:block;color:var(--t2);font-size:12px;margin-bottom:6px;font-weight:600">IPD 令牌（ipd_token）</label>
                <div style="display:flex;gap:8px;align-items:center">
                    <input type="password" id="crh-ipd-token-input" value="${escapeHtml(savedIpdToken || '')}"
                        placeholder="请输入 IPD 令牌"
                        style="flex:1;padding:10px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:14px;box-sizing:border-box">
                    <button class="btn btn-secondary" onclick="toggleCrhTokenVisibility()" style="padding:8px 12px;font-size:12px" title="显示/隐藏" aria-label="显示/隐藏"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#eye"></use></svg></button>
                </div>
                <p style="color:var(--t3);font-size:11px;margin-top:6px;line-height:1.6">
                    获取方式：访问 <a href="https://ipd.atrust.sangfor.com/ipd/portal/profile" target="_blank" style="color:var(--c)">https://ipd.atrust.sangfor.com/ipd/portal/profile</a> → 复制 Token 字段值粘贴到本平台
                </p>
            </div>

            <div style="display:flex;gap:10px;margin-bottom:20px">
                <dfx-button onclick="saveSettingsCrhConfig()" data-kind="primary" data-label="保存"></dfx-button>
                <dfx-button onclick="validateCrhToken()" data-kind="default" data-label="验证连接"></dfx-button>
                ${bothSet ? `<dfx-button onclick="clearSettingsCrhConfig()" data-kind="default" data-label="清除"></dfx-button>` : ''}
            </div>

            <div id="crh-validate-result" style="display:none;padding:12px 16px;border-radius:10px;font-size:13px;margin-bottom:16px"></div>

            <div style="margin-top:24px;padding-top:20px;border-top:1px solid var(--bd)">
                <h4 style="font-size:14px;color:var(--t);margin-bottom:10px">失败原因分类同步</h4>
                <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:var(--bg);border:1px solid var(--bd);border-radius:10px">
                    <div style="flex:1;min-width:0;padding-right:14px">
                        <div style="font-size:13px;color:var(--t);font-weight:600;margin-bottom:4px">将失败原因分类同步到流水线</div>
                        <div style="font-size:11.5px;color:var(--t2);line-height:1.55">
                            开启后，新标注的失败原因分类将同步到 CRH 流水线（增量同步，不补历史记录）。<br>
                            关闭时仅本地数据库修改。当前共有 10000+ 条失败原因记录，全量同步会下发超 10000 条请求，故默认关闭。
                        </div>
                    </div>
                    <label style="position:relative;display:inline-flex;flex-shrink:0;cursor:pointer">
                        <input type="checkbox" id="sync-failure-to-crh-toggle" ${syncFailureToCrh ? 'checked' : ''} onchange="saveSyncFailureToCrh()" style="position:absolute;opacity:0;width:0;height:0">
                        <span style="display:inline-block;width:42px;height:24px;border-radius:24px;background:${syncFailureToCrh ? 'var(--g)' : 'var(--bd)'};transition:background 0.2s;position:relative">
                            <span style="position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;background:#fff;transition:transform 0.2s;transform:${syncFailureToCrh ? 'translateX(18px)' : 'translateX(0)'};box-shadow:0 1px 3px rgba(0,0,0,0.2)"></span>
                        </span>
                    </label>
                </div>
            </div>
        </div>
    `;

    container.innerHTML = html;
}

function toggleCrhAuthVisibility() {
    const input = document.getElementById('crh-auth-input');
    if (input) {
        input.type = input.type === 'password' ? 'text' : 'password';
    }
}

function toggleCrhTokenVisibility() {
    const input = document.getElementById('crh-ipd-token-input');
    if (input) {
        input.type = input.type === 'password' ? 'text' : 'password';
    }
}

async function saveSettingsCrhConfig() {
    const ipdInput = document.getElementById('crh-ipd-token-input');
    const authInput = document.getElementById('crh-auth-input');
    const ipdToken = ipdInput ? ipdInput.value.trim() : '';
    const auth = authInput ? authInput.value.trim() : '';
    saveCrhToken(ipdToken);
    saveCrhAuth(auth);
    renderCrhConfigUI(ipdToken, auth, {});
    showToast((ipdToken || auth) ? 'CRH 令牌已保存' : 'CRH 令牌已清除', 'success');
}

async function saveSyncFailureToCrh() {
    const toggle = document.getElementById('sync-failure-to-crh-toggle');
    if (!toggle) return;
    const value = toggle.checked ? 'true' : 'false';
    try {
        const r = await api.put('/api/system-settings', { settings: { sync_failure_to_crh: value } });
        if (!r || r.success !== true) throw new Error((r && r.error) || '保存失败');
        showToast(`失败原因分类同步已${value === 'true' ? '开启' : '关闭'}`, 'success');
        // 切换开关动画
        const slider = toggle.nextElementSibling;
        slider.style.background = value === 'true' ? 'var(--g)' : 'var(--bd)';
        slider.querySelector('span').style.transform = value === 'true' ? 'translateX(18px)' : 'translateX(0)';
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
        toggle.checked = !toggle.checked;
    }
}

function clearSettingsCrhConfig() {
    clearCrhToken();
    clearCrhAuth();
    renderCrhConfigUI('', '', {});
    showToast('CRH 令牌已清除', 'success');
}

async function validateCrhToken() {
    const ipdInput = document.getElementById('crh-ipd-token-input');
    const authInput = document.getElementById('crh-auth-input');
    const ipdToken = ipdInput ? ipdInput.value.trim() : '';
    const auth = authInput ? authInput.value.trim() : '';

    if (!ipdToken || !auth) {
        showToast('请同时填写 CRH 令牌和 IPD 令牌', 'error');
        return;
    }

    const resultEl = document.getElementById('crh-validate-result');
    resultEl.style.display = 'block';
    resultEl.textContent = '验证中...';
    resultEl.style.background = 'rgba(59,130,246,0.1)';
    resultEl.style.color = 'var(--c)';
    resultEl.style.border = '1px solid rgba(59,130,246,0.3)';

    try {
        const response = await fetch(`${API_BASE}/api/crh/validate-token?${new URLSearchParams({ ipd_token: ipdToken, authorization: auth })}`);
        const result = await response.json();

        if (result.code === 0 && result.data?.valid) {
            resultEl.innerHTML = `✅ 连接成功！两个令牌均有效。`;
            resultEl.style.background = 'rgba(16,185,129,0.1)';
            resultEl.style.color = 'var(--g)';
            resultEl.style.border = '1px solid rgba(16,185,129,0.3)';
        } else {
            const errMsg = result.data?.message || result.error || '验证失败';
            resultEl.innerHTML = `❌ 验证失败：${escapeHtml(errMsg)}`;
            resultEl.style.background = 'rgba(239,68,68,0.1)';
            resultEl.style.color = 'var(--r)';
            resultEl.style.border = '1px solid rgba(239,68,68,0.3)';
        }
    } catch (e) {
        resultEl.innerHTML = '❌ 请求失败，请检查服务是否运行';
        resultEl.style.background = 'rgba(239,68,68,0.1)';
        resultEl.style.color = 'var(--r)';
        resultEl.style.border = '1px solid rgba(239,68,68,0.3)';
    }
}

// ── 测试环境补齐：showTcModal / closeTcModal ────────────────
// 生产把这两个定义放在 pages/test-cases.js 里，而测试环境没有「测试用例」页面，
// 把 test-cases.js 裁剪掉了。这里搬回测试侧原有的实现，否则
// 「能力自动更新」弹窗（waOpenAutoUpdateDialog）会在调用时 ReferenceError。
function showTcModal(opt) {
    const o = opt || {};
    closeTcModal();
    const wrap = document.createElement('div');
    wrap.id = 'tc-modal-overlay';
    wrap.className = 'tc-modal-overlay';
    const width = Number(o.width) > 0 ? Number(o.width) : 560;
    wrap.innerHTML = `<div class="tc-modal" style="width:${width}px">
        <div class="tc-modal-header">
            <span>${o.title || ''}</span>
            <button class="tc-modal-close" onclick="closeTcModal()" aria-label="关闭">×</button>
        </div>
        <div class="tc-modal-body">${o.bodyHtml || ''}</div>
    </div>`;
    // 点遮罩空白处关闭（点内容不关）
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeTcModal(); });
    document.body.appendChild(wrap);
    return wrap.querySelector('.tc-modal-body');
}

function closeTcModal() {
    const wrap = document.getElementById('tc-modal-overlay');
    if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap);
}
