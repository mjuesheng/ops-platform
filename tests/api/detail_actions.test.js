'use strict';

/**
 * detail.js 退役前的行为锁：仍被外部调用的 5 个动作函数。
 *
 * 被测实现文件从 `Web_UI/app.html` 实际加载的脚本里定位：
 *   - 退役前是 `Web_UI/pages/detail.js`
 *   - 退役后是 `Web_UI/pages/detail-actions.js`
 * 同一套断言两边都要通过，证明“只是搬家，行为完全一致”。
 *
 * 按现有 legacy 测试的做法：vm 执行源码，document / fetch / toast 用桩接住。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');

/** 从 app.html 引用的脚本中定位“包含 showSuitesForOwner 的那一个” */
function resolveImplementation() {
    const appHtml = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');
    const scripts = [...appHtml.matchAll(/<script\s+src="([^"]+)"/g)]
        .map((m) => m[1].split('?')[0]);
    const hits = [];
    for (const rel of scripts) {
        const abs = path.join(ROOT, 'Web_UI', rel);
        if (!fs.existsSync(abs)) continue;
        const src = fs.readFileSync(abs, 'utf8');
        if (src.includes('function showSuitesForOwner(')) hits.push({ file: abs, src });
    }
    if (hits.length !== 1) {
        throw new Error(`应恰好有一个脚本定义 showSuitesForOwner，实际 ${hits.length} 个: ${hits.map((h) => h.file).join(', ')}`);
    }
    return hits[0];
}

const IMPL = resolveImplementation();

function makeClassList() {
    const classes = new Set();
    return {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
    };
}

function makeEl(extra = {}) {
    return {
        textContent: '',
        innerHTML: '',
        value: '',
        style: {},
        classList: makeClassList(),
        ...extra,
    };
}

function loadModule() {
    const elements = {};
    const timers = [];
    const sandbox = {
        console: { log: jest.fn(), error: jest.fn() },
        window: {},
        document: { getElementById: (id) => elements[id] || null },
        API_BASE: '/test',
        fetch: jest.fn(),
        showToast: jest.fn(),
        escapeHtml: (s) => {
            if (!s) return '';
            return String(s)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        },
        nicModelLabel: jest.fn((nic) => `NICMODEL:${nic.model}`),
        saveCredentialToServer: jest.fn(),
        switchPage: jest.fn(),
        testSuiteSwitchTab: jest.fn(),
        testSuiteSuiteAllData: [],
        loadTestSuiteSuiteData: jest.fn(),
        setTimeout: jest.fn((fn, ms) => {
            timers.push({ fn, ms });
            return timers.length;
        }),
        clearTimeout: jest.fn(),
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(IMPL.src, ctx, { filename: IMPL.file });
    return {
        sandbox,
        elements,
        timers,
        ctx,
        get: (name) => vm.runInContext(name, ctx),
        run: (code) => vm.runInContext(code, ctx),
    };
}

function responseOf(data) {
    return { ok: true, status: 200, json: async () => data };
}

function setupDetailEnvDom(m, { actionDisplay = 'inline-block' } = {}) {
    const modal = makeEl();
    const title = makeEl();
    const content = makeEl();
    const actionBtn = makeEl({ style: { display: actionDisplay } });
    m.elements['detail-info-modal'] = modal;
    m.elements['detail-info-modal-title'] = title;
    m.elements['detail-info-modal-content'] = content;
    m.elements['detail-info-modal-action'] = actionBtn;
    return { modal, title, content, actionBtn };
}

describe('detail 动作模块 · 全局接口', () => {
    it('5 个外部入口都以全局函数存在，且 detailAllData 可被环境页写入', () => {
        const m = loadModule();
        for (const name of [
            'showSuitesForOwner',
            'showNodeHardware',
            'showDetailEnvDetail',
            'closeGitLabTokenModal',
            'saveGitLabTokenAndReload',
        ]) {
            expect(typeof m.sandbox[name]).toBe('function');
        }
        // environments.js 会执行 `if (typeof detailAllData !== 'undefined') detailAllData.envs = ...`
        expect(m.run('typeof detailAllData')).toBe('object');
        expect(m.run('Array.isArray(detailAllData.envs)')).toBe(true);
        m.run("detailAllData.envs = [{ cluster_ip: '1.2.3.4' }]");
        expect(m.run('detailAllData.envs[0].cluster_ip')).toBe('1.2.3.4');
        // Vue 环境页通过 window.detailAllData 写入同一对象
        expect(m.run('window.detailAllData === detailAllData')).toBe(true);
    });
});

describe('detail 动作模块 · GitLab Token 弹窗', () => {
    it('关闭弹窗：移除 on class 并清空待保存地址', async () => {
        const m = loadModule();
        const modal = makeEl();
        modal.classList.add('on');
        m.elements['gitlab-token-modal'] = modal;
        m.run("pendingGitLabUrl = 'https://git.example.com'");

        m.sandbox.closeGitLabTokenModal();

        expect(modal.classList.contains('on')).toBe(false);
        expect(m.run('pendingGitLabUrl')).toBe('');

        // 清空后再保存，走“无法确定域名”分支，证明 pending 确已清空
        m.elements['gitlab-token-input'] = makeEl({ value: 'tok' });
        await m.sandbox.saveGitLabTokenAndReload();
        expect(m.sandbox.showToast).toHaveBeenCalledWith('无法确定要保存到哪个域名', 'error');
        expect(m.sandbox.saveCredentialToServer).not.toHaveBeenCalled();
    });

    it('关闭弹窗：弹窗不存在时不抛错', () => {
        const m = loadModule();
        expect(() => m.sandbox.closeGitLabTokenModal()).not.toThrow();
    });

    it('保存：未输入 / 只有空白时提示“请输入Token”，不调用保存接口', async () => {
        const m = loadModule();
        m.elements['gitlab-token-input'] = makeEl({ value: '   ' });
        m.run("pendingGitLabUrl = 'https://git.example.com'");

        await m.sandbox.saveGitLabTokenAndReload();

        expect(m.sandbox.showToast).toHaveBeenCalledWith('请输入Token', 'error');
        expect(m.sandbox.saveCredentialToServer).not.toHaveBeenCalled();
    });

    it('保存：token 输入框不存在时同样提示“请输入Token”', async () => {
        const m = loadModule();
        await m.sandbox.saveGitLabTokenAndReload();
        expect(m.sandbox.showToast).toHaveBeenCalledWith('请输入Token', 'error');
    });

    it('保存：没有待保存地址时提示“无法确定要保存到哪个域名”', async () => {
        const m = loadModule();
        m.elements['gitlab-token-input'] = makeEl({ value: 'tok' });

        await m.sandbox.saveGitLabTokenAndReload();

        expect(m.sandbox.showToast).toHaveBeenCalledWith('无法确定要保存到哪个域名', 'error');
        expect(m.sandbox.saveCredentialToServer).not.toHaveBeenCalled();
    });

    it('保存成功：以 trim 后的 token 调保存接口，提示成功并关闭弹窗', async () => {
        const m = loadModule();
        const modal = makeEl();
        modal.classList.add('on');
        m.elements['gitlab-token-modal'] = modal;
        m.elements['gitlab-token-input'] = makeEl({ value: '  tok  ' });
        m.run("pendingGitLabUrl = 'https://git.example.com'");
        m.sandbox.saveCredentialToServer.mockResolvedValue(undefined);

        await m.sandbox.saveGitLabTokenAndReload();

        expect(m.sandbox.saveCredentialToServer).toHaveBeenCalledWith('https://git.example.com', 'tok');
        expect(m.sandbox.showToast).toHaveBeenCalledWith('令牌已保存到服务端', 'success');
        expect(modal.classList.contains('on')).toBe(false);
        expect(m.run('pendingGitLabUrl')).toBe('');
    });

    it('保存失败：提示“保存失败: 原因”，弹窗保持打开', async () => {
        const m = loadModule();
        const modal = makeEl();
        modal.classList.add('on');
        m.elements['gitlab-token-modal'] = modal;
        m.elements['gitlab-token-input'] = makeEl({ value: 'tok' });
        m.run("pendingGitLabUrl = 'https://git.example.com'");
        m.sandbox.saveCredentialToServer.mockRejectedValue(new Error('boom'));

        await m.sandbox.saveGitLabTokenAndReload();

        expect(m.sandbox.showToast).toHaveBeenCalledWith('保存失败: boom', 'error');
        expect(modal.classList.contains('on')).toBe(true);
    });
});

describe('detail 动作模块 · 环境详情弹窗（HCI）', () => {
    it('先显示加载态，再渲染集群信息、节点表、日志服务器', async () => {
        const m = loadModule();
        const { modal, title, content, actionBtn } = setupDetailEnvDom(m);
        m.run("detailAllData.envs = [{ cluster_ip: '10.0.0.1', log_server_ip: '10.9.9.9' }]");
        m.sandbox.fetch.mockResolvedValue(responseOf({
            cluster: {
                product: 'HCI', cluster_ip: '10.0.0.1', node_count: 2, remark: null,
            },
            nodes: [
                { status: 'online', manage_ip: '10.0.0.2', esn: 'ESN1', product_version: '7.0', location: '机房' },
                { status: 'mystery', manage_ip: '10.0.0.3', esn: 'ESN2' },
            ],
        }));

        const p = m.sandbox.showDetailEnvDetail('10.0.0.1');

        // 同步状态：标题、加载占位、操作按钮隐藏、弹窗打开
        expect(title.textContent).toBe('环境详情');
        expect(content.innerHTML).toBe('<p class="empty">加载中...</p>');
        expect(actionBtn.style.display).toBe('none');
        expect(modal.classList.contains('on')).toBe(true);

        await p;

        expect(m.sandbox.fetch).toHaveBeenCalledWith('/test/api/hardware/env/10.0.0.1');
        expect(content.innerHTML).toContain('集群信息');
        expect(content.innerHTML).toContain('集群IP');
        expect(content.innerHTML).toContain('10.0.0.1');
        expect(content.innerHTML).toContain('节点列表 (2个)');
        expect(content.innerHTML).toContain('在线');
        expect(content.innerHTML).toContain('st success');
        // 未知状态走兜底：原文 + idle
        expect(content.innerHTML).toContain('st idle">mystery');
        // 非 SCP：表格含 ESN、操作列
        expect(content.innerHTML).toContain('ESN');
        expect(content.innerHTML).toContain(`showNodeHardware('ESN1')`);
        // 环境数据按 cluster_ip 命中，展示日志服务器
        expect(content.innerHTML).toContain('日志服务器');
        expect(content.innerHTML).toContain('10.9.9.9');
    });

    it('环境数据也可按 env_key 命中', async () => {
        const m = loadModule();
        const { content } = setupDetailEnvDom(m);
        m.run("detailAllData.envs = [{ cluster_ip: '10.0.0.1', env_key: 'env-key-1', log_server_ip: '10.9.9.8' }]");
        m.sandbox.fetch.mockResolvedValue(responseOf({ cluster: { product: 'HCI', cluster_ip: '10.0.0.1' }, nodes: [] }));

        await m.sandbox.showDetailEnvDetail('env-key-1');

        expect(m.sandbox.fetch).toHaveBeenCalledWith('/test/api/hardware/env/env-key-1');
        expect(content.innerHTML).toContain('日志服务器');
        expect(content.innerHTML).toContain('10.9.9.8');
        expect(content.innerHTML).toContain('暂无节点信息');
    });
});

describe('detail 动作模块 · 环境详情弹窗（SCP / 异常）', () => {
    it('SCP 产品：节点表不显示 ESN 与操作列，状态映射生效', async () => {
        const m = loadModule();
        const { content } = setupDetailEnvDom(m);
        m.sandbox.fetch.mockResolvedValue(responseOf({
            cluster: { product: 'SCP', cluster_ip: '10.0.0.1' },
            nodes: [{ manage_ip: '10.0.0.2', status: 'idle', product_version: '2.0', location: '位置A' }],
        }));

        await m.sandbox.showDetailEnvDetail('10.0.0.1');

        expect(content.innerHTML).toContain('位置A');
        // SCP 分支直接展示 node.status 原文（不做状态中文映射）
        expect(content.innerHTML).toContain('>idle<');
        expect(content.innerHTML).not.toContain('空闲');
        // SCP 不渲染 ESN 列与操作列，但仍渲染节点列表
        expect(content.innerHTML).not.toContain('ESN');
        expect(content.innerHTML).not.toContain('showNodeHardware(');
        expect(content.innerHTML).toContain('节点列表 (1个)');
    });

    it('无节点信息时显示“暂无节点信息”', async () => {
        const m = loadModule();
        const { content } = setupDetailEnvDom(m);
        m.sandbox.fetch.mockResolvedValue(responseOf({ cluster: { product: 'HCI' }, nodes: [] }));

        await m.sandbox.showDetailEnvDetail('1.2.3.4');

        expect(content.innerHTML).toContain('暂无节点信息');
        expect(content.innerHTML).not.toContain('节点列表');
    });

    it('接口失败时在弹窗内容里显示“加载失败: 原因”', async () => {
        const m = loadModule();
        const { content } = setupDetailEnvDom(m);
        m.sandbox.fetch.mockRejectedValue(new Error('boom'));

        await m.sandbox.showDetailEnvDetail('1.2.3.4');

        expect(content.innerHTML).toBe('<p class="empty" style="color:var(--r)">加载失败: boom</p>');
    });
});

describe('detail 动作模块 · 节点硬件详情', () => {
    it('无 ESN 或 ESN 为 - 时提示错误，不发起请求', async () => {
        const m = loadModule();

        await m.sandbox.showNodeHardware('');
        await m.sandbox.showNodeHardware('-');

        expect(m.sandbox.showToast).toHaveBeenCalledTimes(2);
        expect(m.sandbox.showToast).toHaveBeenNthCalledWith(1, '该节点无ESN信息', 'error');
        expect(m.sandbox.showToast).toHaveBeenNthCalledWith(2, '该节点无ESN信息', 'error');
        expect(m.sandbox.fetch).not.toHaveBeenCalled();
    });

    it('传入 view 时只渲染到它的 content，不碰弹窗标题，并转义字段与特殊网卡型号', async () => {
        const m = loadModule();
        const content = makeEl();
        const title = makeEl({ textContent: '原标题' });
        m.elements['detail-info-modal-title'] = title;
        m.elements['detail-info-modal-content'] = makeEl({ textContent: '原弹窗内容' });
        m.sandbox.fetch.mockResolvedValue(responseOf({
            cpu: [{ slot: '1', model: '<X>', vendor: 'ACME' }],
            nic: [{ slot: 'N1', model: 'Intel', vendor: 'Intel Corp' }],
        }));

        const p = m.sandbox.showNodeHardware('node/1 a', { content });

        // 同步加载态
        expect(content.innerHTML).toBe('<dfx-state data-kind="loading" data-label="加载硬件信息..."></dfx-state>');
        expect(title.textContent).toBe('原标题');

        await p;

        expect(m.sandbox.fetch).toHaveBeenCalledWith('/test/api/hardware/node/node%2F1%20a');
        expect(content.innerHTML).toContain('CPU (1)');
        expect(content.innerHTML).toContain('插槽');
        expect(content.innerHTML).toContain('&lt;X&gt;');
        expect(content.innerHTML).toContain('网卡 (1)');
        expect(m.sandbox.nicModelLabel).toHaveBeenCalledWith(expect.objectContaining({ model: 'Intel' }));
        expect(content.innerHTML).toContain('NICMODEL:Intel');
    });

    it('不传 view 时写入弹窗标题与内容容器，并带 max-height 滚动样式', async () => {
        const m = loadModule();
        const modalTitle = makeEl();
        const modalContent = makeEl();
        m.elements['detail-info-modal-title'] = modalTitle;
        m.elements['detail-info-modal-content'] = modalContent;
        m.sandbox.fetch.mockResolvedValue(responseOf({}));

        const p = m.sandbox.showNodeHardware('ESN9');

        expect(modalTitle.textContent).toBe('节点硬件详情 - ESN: ESN9');
        expect(modalContent.innerHTML).toBe('<dfx-state data-kind="loading" data-label="加载硬件信息..."></dfx-state>');

        await p;

        expect(modalContent.innerHTML).toContain('max-height:500px;overflow-y:auto');
    });

    it('接口返回 error 时显示转义后的错误，不渲染硬件块', async () => {
        const m = loadModule();
        const content = makeEl();
        m.sandbox.fetch.mockResolvedValue(responseOf({ error: '<bad>' }));

        await m.sandbox.showNodeHardware('ESN1', { content });

        expect(content.innerHTML).toBe('<p class="empty" style="color:var(--r)">&lt;bad&gt;</p>');
        expect(content.innerHTML).not.toContain('CPU');
    });

    it('请求抛错时显示转义后的“加载失败: 原因”', async () => {
        const m = loadModule();
        const content = makeEl();
        m.sandbox.fetch.mockRejectedValue(new Error('<boom>'));

        await m.sandbox.showNodeHardware('ESN1', { content });

        expect(content.innerHTML).toBe('<p class="empty" style="color:var(--r)">加载失败: &lt;boom&gt;</p>');
    });
});

describe('detail 动作模块 · 人员页「测试套」跳转', () => {
    it('切到测试套页，100ms 后切 tab 并设置负责人筛选后重新取数', () => {
        const m = loadModule();
        const filter = makeEl({ value: '原值' });
        m.elements['ts-suite-owner-filter'] = filter;
        m.sandbox.testSuiteSuiteAllData = [{ name: '套1' }];

        m.sandbox.showSuitesForOwner('张三');

        expect(m.sandbox.switchPage).toHaveBeenCalledWith('test-suite');
        expect(m.sandbox.testSuiteSwitchTab).not.toHaveBeenCalled();
        expect(m.sandbox.setTimeout).toHaveBeenCalledTimes(1);
        expect(m.sandbox.setTimeout.mock.calls[0][1]).toBe(100);

        m.sandbox.setTimeout.mock.calls[0][0]();

        expect(m.sandbox.testSuiteSwitchTab).toHaveBeenCalledWith('suite');
        expect(filter.value).toBe('张三');
        expect(m.sandbox.loadTestSuiteSuiteData).toHaveBeenCalledTimes(1);
    });

    it('测试套数据为空时不设置筛选、不重新取数，但仍切换 tab', () => {
        const m = loadModule();
        const filter = makeEl({ value: '原值' });
        m.elements['ts-suite-owner-filter'] = filter;
        m.sandbox.testSuiteSuiteAllData = [];

        m.sandbox.showSuitesForOwner('张三');
        m.sandbox.setTimeout.mock.calls[0][0]();

        expect(m.sandbox.testSuiteSwitchTab).toHaveBeenCalledWith('suite');
        expect(filter.value).toBe('原值');
        expect(m.sandbox.loadTestSuiteSuiteData).not.toHaveBeenCalled();
    });

    it('筛选控件不存在时不抛错、不重新取数', () => {
        const m = loadModule();
        m.sandbox.testSuiteSuiteAllData = [{ name: '套1' }];

        m.sandbox.showSuitesForOwner('张三');
        expect(() => m.sandbox.setTimeout.mock.calls[0][0]()).not.toThrow();
        expect(m.sandbox.loadTestSuiteSuiteData).not.toHaveBeenCalled();
    });
});
