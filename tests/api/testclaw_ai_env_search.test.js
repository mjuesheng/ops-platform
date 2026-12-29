'use strict';

/**
 * AI 运维历史巡检栏的「环境」选择控件。
 *
 * 历史：原来是 <select>（不能打字搜索），后来改成一版自制组合框，
 * 现在产品侧为 input + datalist：#ops-ai-env-select 为输入框，
 * #ops-ai-env-list 为候选列表，过滤交给浏览器原生 datalist，
 * 标签由 opsAiEnvLabel() 统一生成（位于 frontend/src/modules/ops/opsAiModel.ts）。
 *
 * P3 迁移：旧页面脚本已由 Vue 页签组件替代（OpsAiTab.vue），
 * 本文件改为校验新实现的契约：
 *   1. opsAiEnvLabel 的标签格式（IP + 产品 | 版本 | 状态 的降级规则）
 *   2. 环境输入框与 datalist 的页面接线、候选值/标签绑定、用户输入保留
 *   3. 选择环境后触发自动填充（onEnvSelect → resolveEnvAutofill）
 *
 * 注意：旧版「按字典序 + IP 数字顺序排序」的能力当前仍不存在
 * （envs 直接按后端返回顺序渲染，未排序），不假装它还在。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const MODULE_DIR = path.join(ROOT, 'frontend/src/modules/ops');
const MODEL_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(MODULE_DIR, 'OpsAiTab.vue'), 'utf8');

function loadModel() {
    let js = require('module').stripTypeScriptTypes(MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(
        `${js}\n;__r = { opsAiEnvLabel, findOpsEnvRecord, opsEnvKey, opsEnvMaintainer, resolveEnvAutofill };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadModel();

describe('AI 巡检 · 环境选择控件', () => {
    describe('opsAiEnvLabel：候选标签格式', () => {
        const label = (env, fallback) => model.opsAiEnvLabel(env, fallback);

        test('常规环境 → IP (产品 | 版本 | 状态)', () => {
            expect(label({ cluster_ip: '10.0.0.10', platform_product_code: 'hci', version: '6.8', cluster_status: 'running' }))
                .toBe('10.0.0.10 (HCI | 6.8 | running)');
        });

        test('版本缺失或为 - 时不出现空段', () => {
            expect(label({ cluster_ip: '10.0.0.2', platform_product_code: 'scp', version: '-', cluster_status: 'running' }))
                .toBe('10.0.0.2 (SCP | running)');
        });

        test('版本与产品同名时不重复显示（避免 HCI (HCI | HCI | running)）', () => {
            expect(label({ cluster_ip: '10.0.0.3', platform_product_code: 'acg', version: 'acg', cluster_status: 'online' }))
                .toBe('10.0.0.3 (ACG | online)');
        });

        test('平台归属优先于硬件库回落的产品（ACG 环境没有硬件库记录）', () => {
            // 后端会把无硬件库记录的 ACG 环境 product 回落成 HCI，platform_product_code 才准
            expect(label({ cluster_ip: '10.0.0.4', product: 'hci', platform_product_code: 'acg', cluster_status: 'running' }))
                .toContain('ACG');
        });

        test('产品缺省回落 HCI；IP 缺省依次回落 display_name / manage_ip / env_name / fallback', () => {
            expect(label({ display_name: '单节点A' })).toBe('单节点A (HCI)');
            expect(label({ manage_ip: '10.9.9.9' })).toBe('10.9.9.9 (HCI)');
            expect(label({ env_name: 'env-x' })).toBe('env-x (HCI)');
            expect(label(null, '占位')).toBe('占位');
        });
    });

    describe('环境候选：取值与标识', () => {
        const envList = [
            { cluster_ip: '10.0.0.2', platform_product_code: 'scp', version: '5.1', cluster_status: 'running' },
            { cluster_ip: '10.0.0.10', platform_product_code: 'hci', version: '6.8', cluster_status: 'running' },
            { env_key: 'single-a', platform_product_code: 'hci', cluster_status: 'running' },
        ];

        test('候选值优先取 cluster_ip / env_key（opsEnvKey），无标识返回空串', () => {
            expect(model.opsEnvKey(envList[0])).toBe('10.0.0.2');
            expect(model.opsEnvKey(envList[2])).toBe('single-a');
            expect(model.opsEnvKey({ platform_product_code: 'hci' })).toBe('');
            expect(model.opsEnvKey(null)).toBe('');
            // 组件候选值在此基础上再回落 manage_ip / env_ip / env_name
            expect(TAB_SRC).toContain('function envOptionValue(env: OpsEnvRow): string {');
            expect(TAB_SRC).toContain("return opsEnvKey(env) || String(env.manage_ip || env.env_ip || env.env_name || '');");
        });

        test('候选 key 稳定（值 + env_id/id/env_key），避免同值重复选项冲突', () => {
            expect(TAB_SRC).toContain('function envOptionKey(env: OpsEnvRow): string {');
            expect(TAB_SRC).toContain('return `${envOptionValue(env)}|${String(env.env_id ?? env.id ?? env.env_key ?? \'\')}`;');
        });

        test('候选列表渲染：每个环境一个 option，value 取环境标识，label 用 opsAiEnvLabel', () => {
            expect(TAB_SRC).toContain('<datalist id="ops-ai-env-list">');
            expect(TAB_SRC).toContain('v-for="env in envs"');
            expect(TAB_SRC).toContain(':key="envOptionKey(env)"');
            expect(TAB_SRC).toContain(':value="envOptionValue(env)"');
            expect(TAB_SRC).toContain(':label="opsAiEnvLabel(env)"');
            // 取值函数链：cluster_ip / env_key / display_name → manage_ip / env_ip / env_name
            for (const key of ['cluster_ip', 'env_key', 'display_name', 'manage_ip', 'env_ip', 'env_name']) {
                expect(MODEL_SRC + TAB_SRC).toContain(key);
            }
        });

        test('查找环境记录按 cluster_ip / env_key / display_name 三种值匹配，未命中返回 undefined', () => {
            expect(model.findOpsEnvRecord('10.0.0.10', envList)).toBe(envList[1]);
            expect(model.findOpsEnvRecord('single-a', envList)).toBe(envList[2]);
            expect(model.findOpsEnvRecord('not-exist', envList)).toBeUndefined();
            expect(model.findOpsEnvRecord('', [])).toBeUndefined();
        });
    });

    describe('输入框 / 选择行为', () => {
        test('刷新候选不清掉用户已经选/已经输入的值（输入值受 envIp 状态控制）', () => {
            expect(TAB_SRC).toContain('const envIp = ref(\'\');');
            expect(TAB_SRC).toContain(':value="envIp"');
            expect(TAB_SRC).toContain('@input="onEnvInput"');
            expect(TAB_SRC).toContain('envIp.value = inputValue(event);');
            // 重新加载环境列表不得重置用户输入
            const loadEnvs = TAB_SRC.slice(
                TAB_SRC.indexOf('async function loadEnvs()'),
                TAB_SRC.indexOf('function activateLoad()'),
            );
            expect(loadEnvs).not.toContain('envIp.value');
        });

        test('用户没输入时不写入空值（初始值为空串，不写占位）', () => {
            expect(TAB_SRC).toContain("const envIp = ref('');");
            expect(MODEL_SRC).toContain("return String((env && (env.cluster_ip || env.env_key || env.display_name)) || '');");
            expect(TAB_SRC).not.toContain("envIp.value = '-';");
        });

        test('选择环境后触发自动填充（@change → onEnvSelect → resolveEnvAutofill）', () => {
            expect(TAB_SRC).toContain('@change="onEnvSelect"');
            const fn = TAB_SRC.slice(
                TAB_SRC.indexOf('function onEnvSelect(): void {'),
                TAB_SRC.indexOf('function onInspectTypeChange'),
            );
            expect(fn).toContain('findOpsEnvRecord(envIp.value.trim(), envs.value) ?? null');
            expect(fn).toContain('resolveEnvAutofill(');
            expect(fn).toContain('inspectType.value = result.inspectType;');
            expect(fn).toContain('port.value = result.port;');
            expect(fn).toContain('sshUser.value = result.sshUser;');
            expect(fn).toContain('user.value = result.user;');
            expect(fn).toContain('password.value = result.password;');
            expect(fn).toContain('sshPassword.value = result.sshPassword;');
            expect(fn).toContain('resetPromptIfClean();');
        });

        test('环境不存在或事件目标非输入框时安全处理，不抛错', () => {
            // 事件提取有类型守卫，未知目标返回空串
            const inputValueFn = TAB_SRC.slice(
                TAB_SRC.indexOf('function inputValue(event: Event): string {'),
                TAB_SRC.indexOf('function resetPromptIfClean'),
            );
            expect(inputValueFn).toContain('target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement');
            expect(inputValueFn).toContain("return '';");
            // 未匹配到环境时传入 null，resolveEnvAutofill 正常返回默认值
            const result = model.resolveEnvAutofill(null, {
                inspectType: 'stability', port: '22', sshUser: 'root', user: 'admin', password: '', sshPassword: '',
            }, { password: false, sshPassword: false }, 'hci');
            expect(result).toBeTruthy();
            expect(model.opsAiEnvLabel(null)).toBe('');
        });
    });

    describe('页面接线', () => {
        test('OpsAiTab.vue 用 input + datalist 承载环境选择（可打字搜索）', () => {
            expect(TAB_SRC).toContain('id="ops-ai-env-select"');
            expect(TAB_SRC).toContain('id="ops-ai-env-list"');
            expect(TAB_SRC).toContain('<datalist id="ops-ai-env-list">');
            // input 必须绑定到 datalist，否则候选不会弹出
            expect(TAB_SRC).toContain('list="ops-ai-env-list"');
        });

        test('AI 面板读取用户输入走 envIp（绑定 ops-ai-env-select）并用于提交', () => {
            expect(TAB_SRC).toContain('id="ops-ai-env-select"');
            expect(TAB_SRC).toContain(':value="envIp"');
            const submitFn = TAB_SRC.slice(
                TAB_SRC.indexOf('async function submitInspection(): Promise<void> {'),
                TAB_SRC.indexOf('// ==================== 记录表状态'),
            );
            expect(submitFn).toContain('const envIpText = envIp.value.trim();');
            expect(submitFn).toContain('findOpsEnvRecord(envIpText, envs.value) ?? null');
        });

        test('环境与筛选数据在激活/挂载时加载（替代旧 syncAiEnvSelect 调用点）', () => {
            const activate = TAB_SRC.slice(
                TAB_SRC.indexOf('function activateLoad(): void {'),
                TAB_SRC.indexOf('function refresh(): void {'),
            );
            expect(activate).toContain('void loadEnvs();');
            expect(activate).toContain('void loadAll();');
            expect(TAB_SRC).toContain("if (active) activateLoad();");
            expect(TAB_SRC).toContain('onMounted(() => {');
            // 加载环境后写回 envs，不直接操作 DOM 元素
            expect(TAB_SRC).toContain('envs.value = Array.isArray(res.data) ? res.data : [];');
        });

        test('opsAiEnvLabel 由模型统一导出（旧 ops.js 已退役）', () => {
            expect(MODEL_SRC).toContain('export function opsAiEnvLabel(');
            expect(TAB_SRC).toContain('opsAiEnvLabel,');
            expect(TAB_SRC).toContain(':label="opsAiEnvLabel(env)"');
            expect(TAB_SRC).toContain("from './opsAiModel'");
            expect(MODEL_SRC).toContain('export function opsAiEnvLabel');
        });
    });

    /**
     * TODO（已知能力缺口，2026-12-09 记录；P3 迁移后仍存在）
     *
     * 候选顺序取决于后端返回顺序，未按字典序 + IP 数字顺序排序。
     * 若要补回，应在渲染/加载 envs 时排序（IP 段按数值比较），然后在此处
     * 补回相应断言。在补回之前，不保留一条"假装它还在"的排序断言。
     *
     * 另：旧 syncAiEnvSelect 会跳过没有可用标识的环境；新实现直接 v-for
     * envs 渲染全部候选，空标识环境的 option value 为空串。
     */
});
