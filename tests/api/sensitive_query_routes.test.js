'use strict';

/**
 * 高严重度安全修复契约测试：敏感参数只走请求体，不进 URL。
 * 覆盖 CRH 令牌校验、升级前虚拟机预检、监控自定义进程扫描、资源池筛选编码，
 * 以及前端调用链与接口文档/清单同步。
 * 这些路由依赖较重，按仓库既有做法以源码契约钉住关键行为。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

describe('敏感参数不进 URL · 前后端契约', () => {
  test('CRH 令牌校验：仅 POST 且从请求体读取 ipd_token/authorization', () => {
    const pipeline = read('Service/dfx_platform/pipeline.js');
    expect(pipeline).toContain("router.post('/api/crh/validate-token'");
    expect(pipeline).not.toContain("router.get('/api/crh/validate-token'");
    expect(pipeline).toContain('const { ipd_token, authorization } = req.body || {}');
    expect(pipeline).not.toMatch(/validate-token[\s\S]{0,400}req\.query/);
    const settings = read('frontend/src/api/settings.ts');
    expect(settings).toContain("apiJson('/api/crh/validate-token', {");
    expect(settings).toContain("method: 'POST'");
    expect(settings).toContain('body: { ipd_token: ipdToken, authorization }');
    expect(settings).not.toContain('/api/crh/validate-token?');
    expect(read('docs/api/pipeline.md')).toContain('POST /api/crh/validate-token');
  });

  test('升级前虚拟机预检：仅 POST，密码走请求体与子进程环境变量，不进 argv/URL', () => {
    const upgrade = read('Service/dfx_platform/upgrade.js');
    expect(upgrade).toContain("router.post('/api/upgrade/check-vms'");
    expect(upgrade).not.toContain("router.get('/api/upgrade/check-vms'");
    expect(upgrade).toContain('const { clusterIp, username, password } = req.body || {}');
    expect(upgrade).toContain('env.HCI_UPGRADE_PASSWORD = password');
    expect(upgrade).toContain('spawn(NODE_BIN, [FIX_VM_SCRIPT, clusterIp], { env })');
    expect(upgrade).not.toMatch(/check-vms[\s\S]{0,400}req\.query/);
    const env = read('frontend/src/api/environments.ts');
    expect(env).toContain("apiFetch('/api/upgrade/check-vms', {");
    expect(env).toContain("method: 'POST'");
    expect(env).toContain('body: { clusterIp, username, password }');
    expect(env).not.toContain('/api/upgrade/check-vms?');
    expect(read('docs/api/upgrade.md')).toContain('POST /api/upgrade/check-vms');
  });

  test('监控自定义进程扫描：GET 拒绝 custom_nodes，POST /config/scan 走请求体', () => {
    const monitor = read('Service/api_server/modules/monitor.js');
    expect(monitor).toContain('custom_nodes 不支持通过 URL 传递，请使用 POST /api/monitor/processes/config/scan');
    expect(monitor).toContain("router.post('/api/monitor/processes/config/scan'");
    expect(monitor).toContain('handleProcessesConfig(req, res, req.body || {})');
    expect(monitor).toContain('if (req.query.custom_nodes !== undefined)');
    const legacy = read('Web_UI/common/api.js');
    expect(legacy).not.toContain('/api/monitor/processes/config/scan?custom_nodes');
    const api = read('frontend/src/api/monitor.ts');
    expect(api).toContain("legacyJson<ProcessConfigData>('/api/monitor/processes/config/scan', {");
    expect(api).toContain('body: { clusterIp, ...params }');
    expect(api).not.toContain('custom_nodes: params.custom_nodes');
    expect(read('docs/api/monitor.md')).toContain('POST /api/monitor/processes/config/scan');
    expect(read('docs/api/MANIFEST.md')).toContain('| POST | /api/monitor/processes/config/scan | monitor.js |');
  });

  test('资源池筛选参数只做一次 JSON 编码', () => {
    const env = read('frontend/src/api/environments.ts');
    expect(env).toContain('query: { filter: JSON.stringify(filter) }');
    expect(env).not.toContain('JSON.stringify(JSON.stringify(filter))');
    expect(env).toContain("apiJson<ResourceListResponse>('/api/resource-pool/list', {");
  });

  test('运行时权限/会话接口与调用链都带 workspace_agent_id', () => {
    const api = read('frontend/src/api/aiAssistant.ts');
    expect(api).toContain('workspace_agent_id: workspaceAgentId');
    expect(api).toMatch(/export function getSessionPermissions\(\s*cid: string,\s*workspaceAgentId\?: string \| number,\s*\)/);
    expect(api).toMatch(/export function deleteAiSession\(\s*cid: string,\s*workspaceAgentId\?: string \| number,\s*\)/);
    const hook = read('frontend/src/modules/ai-assistant/useRuntimeChat.ts');
    expect(hook).toContain('await deleteAiSession(cid, workspaceAgentId.value)');
    const modal = read('frontend/src/modules/ai-assistant/PermissionRecordsModal.vue');
    expect(modal).toContain('getSessionPermissions(cid, props.workspaceAgentId)');
    const page = read('frontend/src/modules/ai-assistant/AiAssistantPage.vue');
    expect(page).toContain(':workspace-agent-id="workspaceAgentId"');
  });

  test('人名注入修复：渲染走转义文本与 data-owner 委托，不拼内联 onclick', () => {
    const page = read('frontend/src/modules/personnel/PersonnelPage.vue');
    expect(page).toContain('const owner = escapeCell(row.name)');
    expect(page).toContain('data-owner="${owner}"');
    expect(page).not.toContain('onclick="window.__personnelOpenDetail');
    expect(page).toContain("target?.closest?.('button.action-btn')");
    expect(page).toContain('data-action="detail"');
  });

  test('保存竞态修复：保存返回前若继续编辑，不用旧载荷覆盖新编辑', () => {
    const editor = read('frontend/src/modules/test-plan/usePlanGridEditor.ts');
    expect(editor).toContain('const beforeSave = JSON.stringify(doc.value)');
    expect(editor).toContain('if (JSON.stringify(doc.value) === beforeSave)');
    expect(editor).toContain('doc.value = payload');
  });

  test('Markdown 围栏修复：带语言/多个反引号的围栏也进入代码块分支', () => {
    const model = read('frontend/src/modules/ai-assistant/aiAssistantModel.ts');
    expect(model).toContain('const fence = line.match(/^```+\\s*(.*)$/);');
    expect(model).toContain('if (!para.length)');
    expect(model).toContain('para.push(line);');
    expect(model).toContain('i++;');
  });
});
