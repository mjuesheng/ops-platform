/**
 * 设置页纯逻辑模型测试（settingsModel.ts）。
 * 覆盖原 settings.js 7 个旧 Jest 中与前端相关的纯函数口径：
 * 凭据验证展示、作用域/权限列、设置页 tab 路由、工作区场景标签、调试面板存储、
 * 自动更新/修复文案、CSC 安装会话判定、环境变量需求归一化、定时任务 cron 与同步规则。
 */
import { describe, expect, it } from 'vitest';
import {
  ENV_VAR_NAME_RE,
  PRODUCT_LABELS,
  SETTINGS_TABS,
  SYNC_PRODUCTS,
  TASK_KEYS,
  WA_DEBUG_UI_KEY,
  autoStatusInfo,
  autoUpdateSummary,
  buildCredentialPayload,
  buildEnvBindings,
  buildScheduleCron,
  buildScheduleDesc,
  countBoundEnv,
  credentialHostsFromRequirements,
  credentialOptionKey,
  credentialScopeView,
  credentialServiceView,
  cscCheckMark,
  cscCheckTag,
  cscModelOptionText,
  cscSetupStatusText,
  cscSetupWaitingLogin,
  cscStepIcon,
  cscStepTone,
  emptySyncRule,
  envTypeDangerous,
  envTypeLabel,
  envTypeTarget,
  friendlyCscError,
  hasWaitingStep,
  identityText,
  invalidEnvVar,
  isHttpUrl,
  isSettingsTab,
  isWorkspaceOwner,
  itemKindLabel,
  knowledgeSourceView,
  knowledgeStateView,
  knowledgeVerdictView,
  maskSecret,
  normalizeEnvRows,
  normalizeProductCode,
  normalizeScopeTags,
  parseCron,
  platformFieldLabel,
  readDebugUi,
  readTabFromHash,
  repairStepLabel,
  rulePathsText,
  scopeQuery,
  settingsOpenTabUrl,
  settingsTabFromPage,
  settingsTabFromHash,
  settingsTabHash,
  splitTagsText,
  tokenRowKey,
  unknownProductTags,
  validateCredentialHost,
  verifyDisplay,
  workspaceAllTags,
  workspaceEnvRequirement,
  workspaceItemList,
  workspaceScopeChips,
  writeDebugUi,
} from './settingsModel';
import type { CredentialRow, WorkspaceAgent } from '../../api/settings';

const GITEA = 'https://gitea.example.test';
const TROUBLE = 'https://trouble.example.test';

describe('凭据验证结论 · verifyDisplay', () => {
  it('通过 → ok，简短一句，不带占位括号', () => {
    const d = verifyDisplay({ ok: true });
    expect(d.kind).toBe('ok');
    expect(d.label).toBe('凭据可用');
    expect(d.label).not.toMatch(/[()（）]/);
    expect(d.note).toBeUndefined();
  });

  it('IDENTITY_ONLY → note，说明未验证 clone 权限', () => {
    const d = verifyDisplay({ ok: true, code: 'IDENTITY_ONLY', can_write: true });
    expect(d.kind).toBe('note');
    expect(d.note).toContain('未验证 clone 权限');
    expect(d.label).toBe('凭据有效');
  });

  it('PUBLIC → note，说明匿名可读不能当权限证明', () => {
    const d = verifyDisplay({ ok: true, code: 'PUBLIC' });
    expect(d.kind).toBe('note');
    expect(d.label).toBe('可连通，仓库公开');
    expect(d.note).toContain('仓库允许匿名读取');
  });

  it('IDENTITY_ONLY 且写权限判不了 → 说明要填仓库地址才能实测', () => {
    const d = verifyDisplay({ ok: true, code: 'IDENTITY_ONLY', can_write: null });
    expect(d.note).toContain('写权限要填仓库地址');
    expect(d.note).toContain('repo:<仓库地址>');
  });

  it('IDENTITY_ONLY 但写权限已测出 → 不重复提示填仓库地址', () => {
    const d = verifyDisplay({ ok: true, code: 'IDENTITY_ONLY', can_write: false });
    expect(d.note).not.toContain('写权限要填仓库地址');
  });

  it('失败 → error，原样带出后端原因', () => {
    const d = verifyDisplay({ ok: false, message: '认证失败：token 无效' });
    expect(d.kind).toBe('error');
    expect(d.error).toBe('认证失败：token 无效');
  });

  it('失败但没给 message 也要有兜底文案', () => {
    expect(verifyDisplay({ ok: false }).error).toBe('验证失败');
  });

  it('三种结论的 (kind,label) 互不相同', () => {
    const ok = verifyDisplay({ ok: true });
    const pub = verifyDisplay({ ok: true, code: 'PUBLIC' });
    const fail = verifyDisplay({ ok: false, message: 'x' });
    expect(ok.kind).not.toBe(pub.kind);
    expect(ok.kind).not.toBe(fail.kind);
    expect(pub.label).not.toBe(ok.label);
  });
});

describe('身份信息（这份凭据是谁的）', () => {
  it('后端给了 identity 就显示姓名（账号）', () => {
    const d = verifyDisplay({ ok: true, identity: { name: '张三', username: 'zhangsan' } });
    expect(identityText(d.who)).toBe('张三（zhangsan）');
  });

  it('只有账号没有姓名时显示账号，不显示空括号', () => {
    const d = verifyDisplay({ ok: true, identity: { username: 'zhangsan' } });
    expect(identityText(d.who)).toBe('zhangsan');
    expect(identityText(d.who)).not.toContain('（');
  });

  it('后端没给 identity 时不留占位，也不显示 undefined', () => {
    const d = verifyDisplay({ ok: true });
    expect(d.who).toBeNull();
    expect(identityText(d.who)).toBe('');
  });

  it('identityText 三种组合', () => {
    expect(identityText({ name: 'A', username: 'a' })).toBe('A（a）');
    expect(identityText({ name: 'A' })).toBe('A');
    expect(identityText({ username: 'b' })).toBe('b');
  });
});

describe('凭据权限列 · credentialScopeView', () => {
  const row = (extra: Partial<CredentialRow>): CredentialRow => ({ provider: 'gitlab', host: GITEA, ...extra });

  it('排障平台显示"不涉及"，不是"未测"', () => {
    const v = credentialScopeView(row({ host: TROUBLE, write_check: 'not_applicable', checked_at: '2026-11-10' }));
    expect(v.text).toBe('不涉及');
  });

  it('已判出的 scope 优先于判定方式', () => {
    expect(credentialScopeView(row({ write_check: 'repo_permissions', scope: 'read', checked_at: 'x' })).text).toBe('只读');
    expect(credentialScopeView(row({ write_check: 'repo_permissions', scope: 'write', checked_at: 'x' })).text).toBe('可写');
    expect(credentialScopeView(row({ write_check: 'not_applicable', scope: 'read', checked_at: 'x' })).text).toBe('只读');
  });

  it('Gitea 验过但仓库没返回 permissions → 说的是缺字段，不是缺仓库', () => {
    const v = credentialScopeView(row({ write_check: 'repo_permissions', checked_at: '2026-11-10' }));
    expect(v.text).toBe('未测（仓库未返回权限）');
    expect(v.text).not.toContain('缺仓库');
  });

  it('Gitea 还没验过 → 待验证', () => {
    expect(credentialScopeView(row({ write_check: 'repo_permissions' })).text).toBe('待验证');
  });

  it('普通 git 主机仍沿用"缺仓库"的说法', () => {
    expect(credentialScopeView(row({ host: 'https://git.sangfor.com', write_check: 'git_probe', checked_at: 'x' })).text).toBe('未测（缺仓库）');
    expect(credentialScopeView(row({ host: 'https://git.sangfor.com', write_check: 'git_probe' })).text).toBe('待验证');
  });
});

describe('凭据服务标签与密钥脱敏', () => {
  it('服务列给出 provider、个人/共享、默认、明文传输、已停用', () => {
    const v = credentialServiceView({
      provider: 'gitlab',
      host: 'http://git.example.test',
      mine: true,
      is_default: true,
      enabled: false,
    });
    expect(v.text).toBe('gitlab · 个人 · 默认 · 明文传输 · 已停用');
  });

  it('maskSecret 保留末 4 位且最多 32 个掩码字符', () => {
    expect(maskSecret('abc')).toBe('•••');
    expect(maskSecret('glpat-12345678')).toBe('••••••••••' + '5678');
    expect(maskSecret('x'.repeat(40)).length).toBe(36);
  });

  it('tokenRowKey 与 credentialOptionKey 口径', () => {
    expect(tokenRowKey({ provider: 'gitlab', host: GITEA, label: 'default', owner_id: 'u1' }))
      .toBe(`gitlab@u1@${GITEA}@default`);
    expect(credentialOptionKey({ provider: 'gitlab', host: GITEA, label: 'work' }))
      .toBe(`gitlab|${GITEA}|work`);
    expect(credentialOptionKey({})).toBe('gitlab||');
  });

  it('validateCredentialHost 校验地址与协议前缀', () => {
    expect(validateCredentialHost('gitlab', '')).toBe('请输入地址');
    expect(validateCredentialHost('gitlab', 'git.example.test')).toBe('地址要带协议前缀，例如 https://git.example.test');
    expect(validateCredentialHost('gitlab', 'https://git.example.test')).toBeNull();
    expect(validateCredentialHost('collect', '')).toBeNull();
  });

  it('buildCredentialPayload 用默认值补齐', () => {
    expect(buildCredentialPayload({ secret: 's' })).toEqual({
      provider: 'gitlab',
      host: '',
      secret: 's',
      label: 'default',
      scope: 'read',
      secret_type: 'token',
      is_default: false,
      shared: false,
    });
  });
});

describe('设置页标签与新窗口跳转', () => {
  it('settingsOpenTabUrl 用 hash 直达标签并做 URL 编码', () => {
    expect(settingsOpenTabUrl('http://localhost', '/app.html', 'gitlab')).toBe('http://localhost/app.html#settings?tab=gitlab');
    expect(settingsOpenTabUrl('http://h', '/a', 'a b&c')).toBe('http://h/a#settings?tab=a%20b%26c');
  });

  it('settingsTabHash 与 readTabFromHash 往返', () => {
    expect(settingsTabHash('crh')).toBe('#settings?tab=crh');
    expect(readTabFromHash('#settings?tab=crh')).toBe('crh');
    expect(readTabFromHash('#settings')).toBe('');
  });

  it('pageParams 里带 tab → 能解析；没有或不合法返回 null', () => {
    expect(settingsTabFromPage({ tab: 'gitlab' })).toBe('gitlab');
    expect(settingsTabFromPage({})).toBeNull();
    expect(settingsTabFromPage({ tab: 'nope' })).toBeNull();
    expect(settingsTabFromPage(null)).toBeNull();
  });

  it('pageParams 读不到时从 hash 兜底解析', () => {
    expect(settingsTabFromHash('#settings?tab=crh')).toBe('crh');
    expect(settingsTabFromHash('#settings')).toBeNull();
    expect(settingsTabFromHash('#settings?tab=bad')).toBeNull();
  });

  it('五个标签：schedule / gitlab / crh / monitor / ai', () => {
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(['schedule', 'gitlab', 'crh', 'monitor', 'ai']);
    expect(isSettingsTab('ai')).toBe(true);
    expect(isSettingsTab('other')).toBe(false);
  });
});

describe('定时任务与同步规则', () => {
  it('每日 cron 解析与生成', () => {
    expect(parseCron('30 2 * * *')).toMatchObject({ type: 'daily', time: '02:30' });
    const form = { name: 'collect', enabled: true, type: 'daily' as const, time: '02:30', weeklyTime: '02:00', weekDays: [], intervalValue: 6, intervalUnit: 'hours' as const, days: 7, cron: '30 2 * * *', description: '', syncRules: [] };
    expect(buildScheduleCron(form)).toBe('30 02 * * *');
    expect(buildScheduleDesc(form)).toBe('每天 02:30 执行');
  });

  it('每周 cron 解析与生成', () => {
    expect(parseCron('0 3 * * 1,3')).toMatchObject({ type: 'weekly', weeklyTime: '03:00', weekDays: [1, 3] });
    const form = { name: 'inspect', enabled: true, type: 'weekly' as const, time: '02:00', weeklyTime: '03:00', weekDays: [1, 3], intervalValue: 6, intervalUnit: 'hours' as const, days: 7, cron: '0 3 * * 1,3', description: '', syncRules: [] };
    expect(buildScheduleCron(form)).toBe('00 03 * * 1,3');
    expect(buildScheduleDesc(form)).toBe('每周一、周三 03:00 执行');
  });

  it('周期执行 cron 解析与生成（分钟 / 小时）', () => {
    expect(parseCron('*/15 * * * *')).toMatchObject({ type: 'interval', intervalValue: 15, intervalUnit: 'minutes' });
    expect(parseCron('0 */6 * * *')).toMatchObject({ type: 'interval', intervalValue: 6, intervalUnit: 'hours' });
    const minutes = { name: 'collect', enabled: true, type: 'interval' as const, time: '02:00', weeklyTime: '02:00', weekDays: [], intervalValue: 15, intervalUnit: 'minutes' as const, days: 7, cron: '', description: '', syncRules: [] };
    expect(buildScheduleCron(minutes)).toBe('*/15 * * * *');
    expect(buildScheduleDesc(minutes)).toBe('每 15 分钟执行');
    const hours = { ...minutes, intervalValue: 6, intervalUnit: 'hours' as const };
    expect(buildScheduleCron(hours)).toBe('0 */6 * * *');
    expect(buildScheduleDesc(hours)).toBe('每 6 小时执行');
  });

  it('cron 段数不足时按每日默认处理', () => {
    expect(parseCron('bad cron').type).toBe('daily');
  });

  it('工作区/同步规则默认值与路径文案', () => {
    expect(TASK_KEYS).toEqual(['collect', 'inspect', 'pipeline_sync', 'resource_leak', 'env_probe', 'issue_sync']);
    expect(emptySyncRule()).toEqual({ product: 'HCI', version: '', paths: [] });
    expect(rulePathsText({ product: 'HCI', version: '6.12.0', paths: [] })).toBe('(无目录)');
    expect(rulePathsText({ product: 'HCI', version: '6.12.0', paths: ['官方/20-性能', '官方/21-稳定性'] }))
      .toBe('官方/20-性能, 官方/21-稳定性');
  });
});

describe('监控接入文案', () => {
  it('isHttpUrl 识别 http/https 开头', () => {
    expect(isHttpUrl('http://a')).toBe(true);
    expect(isHttpUrl('https://a')).toBe(true);
    expect(isHttpUrl('ftp://a')).toBe(false);
    expect(isHttpUrl('')).toBe(false);
  });
});

describe('工作区条目与场景标签', () => {
  it('workspaceItemList 优先 items，否则由 skills 推导', () => {
    const w = { id: 1, skills: ['a', 'b'] } as WorkspaceAgent;
    expect(workspaceItemList(w)).toEqual([
      { slug: 'a', type: 'skill', tags: [] },
      { slug: 'b', type: 'skill', tags: [] },
    ]);
    expect(workspaceItemList({ id: 1, skills: ['a'], items: [{ slug: 'p', type: 'plugin', tags: ['hci'] }] } as WorkspaceAgent))
      .toEqual([{ slug: 'p', type: 'plugin', tags: ['hci'] }]);
  });

  it('normalizeScopeTags 只保留非空字符串', () => {
    expect(normalizeScopeTags(['hci', '', ' acg ', null, 1])).toEqual(['hci', ' acg ']);
    expect(normalizeScopeTags(undefined)).toEqual([]);
  });

  it('workspaceAllTags 按首次出现顺序去重', () => {
    const w = {
      id: 1,
      items: [
        { slug: 'a', tags: ['hci', 'scp'] },
        { slug: 'b', tags: ['scp', 'hci', 'acg'] },
      ],
    } as WorkspaceAgent;
    expect(workspaceAllTags(w)).toEqual(['hci', 'scp', 'acg']);
  });

  it('模板里已删除的旧标签也要画出来，才能取消选择', () => {
    const w = { id: 1, items: [{ slug: 'a', tags: ['hci'] }] } as WorkspaceAgent;
    expect(workspaceScopeChips(w, ['hci', 'old'])).toEqual(['hci', 'old']);
  });

  it('scopeQuery 没选返回空串，选了做 URL 编码', () => {
    expect(scopeQuery([])).toBe('');
    expect(scopeQuery(['hci', 'acg'])).toBe('tags=hci%2Cacg');
  });

  it('unknownProductTags：正常/事故值/大小写/无清单/空输入/原样返回', () => {
    const PROD = ['hci', 'scp', 'acg'];
    expect(unknownProductTags(['hci', 'scp', 'acg'], PROD)).toEqual([]);
    expect(unknownProductTags(['hci', 'scp', 'scg', 'scc'], PROD)).toEqual(['scg', 'scc']);
    expect(unknownProductTags(['HCI', 'ACG'], PROD)).toEqual([]);
    expect(unknownProductTags(['Scg'], PROD)).toEqual(['Scg']);
    expect(unknownProductTags(['scg', 'whatever'], [])).toEqual([]);
    expect(unknownProductTags(['scg'], [])).toEqual([]);
    expect(unknownProductTags([], PROD)).toEqual([]);
  });

  it('splitTagsText 兼容中英文逗号并去空', () => {
    expect(splitTagsText('hci, acg，scp,')).toEqual(['hci', 'acg', 'scp']);
  });

  it('itemKindLabel / isWorkspaceOwner', () => {
    expect(itemKindLabel('plugin')).toBe('插件');
    expect(itemKindLabel(undefined)).toBe('技能');
    expect(isWorkspaceOwner({ id: 1, owner_id: 'u1' } as WorkspaceAgent, 'u1')).toBe(true);
    expect(isWorkspaceOwner({ id: 1, created_by: 'u2' } as WorkspaceAgent, 'u2')).toBe(true);
    expect(isWorkspaceOwner({ id: 1, owner_id: 'u1' } as WorkspaceAgent, 'other')).toBe(false);
    expect(isWorkspaceOwner({ id: 1, owner_id: 'u1' } as WorkspaceAgent, null)).toBe(false);
  });
});

describe('调试面板状态持久化 · readDebugUi / writeDebugUi', () => {
  function memoryStorage(initial: string | null = null) {
    let value = initial;
    return {
      getItem: () => value,
      setItem: (_key: string, next: string) => { value = next; },
      dump: () => value,
    };
  }

  it('没存过时默认收起、分支为空', () => {
    expect(readDebugUi(memoryStorage())).toEqual({ open: false, branch: '' });
  });

  it('展开状态写进去后能读回来', () => {
    const s = memoryStorage();
    writeDebugUi({ open: true }, s);
    expect(readDebugUi(s).open).toBe(true);
  });

  it('写分支不会把 open 冲掉，反之亦然（patch 语义）', () => {
    const s = memoryStorage();
    writeDebugUi({ open: true, branch: '79579/scc' }, s);
    writeDebugUi({ open: false }, s);
    expect(readDebugUi(s)).toEqual({ open: false, branch: '79579/scc' });
    writeDebugUi({ branch: 'dev' }, s);
    expect(readDebugUi(s)).toEqual({ open: false, branch: 'dev' });
  });

  it('存储里是坏 JSON 时回到默认值，不抛异常', () => {
    expect(readDebugUi(memoryStorage('{bad json'))).toEqual({ open: false, branch: '' });
  });

  it('存储里 branch 不是字符串时按空处理（防止回填出 [object Object]）', () => {
    expect(readDebugUi(memoryStorage(JSON.stringify({ open: true, branch: { a: 1 } }))).branch).toBe('');
  });

  it('storage 不可用（隐私模式抛异常）时读写都不炸', () => {
    const bad = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(readDebugUi(bad)).toEqual({ open: false, branch: '' });
    expect(writeDebugUi({ open: true }, bad)).toEqual({ open: true, branch: '' });
    expect(readDebugUi(null)).toEqual({ open: false, branch: '' });
  });

  it('WA_DEBUG_UI_KEY 保持兼容', () => {
    expect(WA_DEBUG_UI_KEY).toBe('wa_debug_ui');
  });
});

describe('自动更新与修复文案', () => {
  it('autoStatusInfo 覆盖各状态与默认', () => {
    expect(autoStatusInfo('ok')).toEqual({ text: '成功', tone: 'var(--g)' });
    expect(autoStatusInfo('skipped_debug').text).toBe('跳过（调试中）');
    expect(autoStatusInfo(undefined).text).toBe('还没跑过');
    expect(autoStatusInfo('weird').text).toBe('weird');
  });

  it('repairStepLabel 翻译四个步骤', () => {
    expect(repairStepLabel('upgrade')).toBe('升级 cs-cloud');
    expect(repairStepLabel('config_agent')).toBe('纠正默认 agent');
    expect(repairStepLabel('restart_agent')).toBe('重启 codex');
    expect(repairStepLabel('restart_daemon')).toBe('重启 daemon');
    expect(repairStepLabel('other')).toBe('other');
  });

  it('autoUpdateSummary 给出开/关/调试暂停文案', () => {
    expect(autoUpdateSummary(null).label).toBe('关');
    expect(autoUpdateSummary({ auto_update_enabled: true, auto_update_interval_hours: 6 } as never).label).toBe('开 · 6h');
    expect(autoUpdateSummary({ auto_update_enabled: true, auto_update_interval_hours: 6, auto_update_last_status: 'skipped_debug' } as never))
      .toMatchObject({ paused: true, label: '暂停（调试中）' });
  });
});

describe('环境变量需求与绑定', () => {
  it('envTypeLabel / envTypeTarget / envTypeDangerous / platformFieldLabel', () => {
    expect(envTypeLabel('codex_env')).toBe('codex 环境变量');
    expect(envTypeLabel('file')).toBe('凭据文件');
    expect(envTypeLabel('unknown')).toBe('unknown');
    expect(envTypeTarget('file', { env_var: 'A', description: '', type: 'file', path: '/root/token' })).toBe('/root/token');
    expect(envTypeTarget('file', { env_var: 'A', description: '', type: 'file' })).toBe('模板指定的路径');
    expect(envTypeTarget('system_env', { env_var: 'A', description: '', type: 'system_env' })).toBe('/etc/profile.d/dfx-ops-console-env.sh');
    expect(envTypeDangerous('system_env')).toBe(true);
    expect(envTypeDangerous('codex_env')).toBe(false);
    expect(platformFieldLabel('employee_name')).toBe('姓名');
    expect(platformFieldLabel('x')).toBe('x');
  });

  it('normalizeEnvRows 跳过全空行、保留 platform 与 file 字段', () => {
    const rows = normalizeEnvRows([
      { env_var: ' A ', description: ' d ', type: 'file', path: ' /p ' },
      { env_var: '', description: '', type: 'codex_env' },
      { env_var: 'B', description: '', type: 'codex_env', source: 'platform', platform: 'employee_id' },
    ]);
    expect(rows).toEqual([
      { env_var: 'A', description: 'd', type: 'file', path: '/p' },
      { env_var: 'B', description: '', type: 'codex_env', source: 'platform', platform: 'employee_id' },
    ]);
  });

  it('invalidEnvVar 按环境变量名规则挑出第一个非法项', () => {
    expect(ENV_VAR_NAME_RE.test('OPS_TOKEN_1')).toBe(true);
    expect(invalidEnvVar([{ env_var: '1BAD', description: '', type: 'codex_env' }])?.env_var).toBe('1BAD');
    expect(invalidEnvVar([{ env_var: 'OK_1', description: '', type: 'codex_env' }])).toBeUndefined();
  });

  it('buildEnvBindings 支持只绑一部分，total 不含 platform', () => {
    const required = [
      { env_var: 'A', description: '', type: 'codex_env' },
      { env_var: 'B', description: '', type: 'codex_env' },
      { env_var: 'P', description: '', type: 'codex_env', source: 'platform', platform: 'employee_id' },
    ];
    const built = buildEnvBindings(required, { A: 'gitlab|https://g|default' });
    expect(built.total).toBe(2);
    expect(built.bindings).toEqual([{ env_var: 'A', provider: 'gitlab', host: 'https://g', label: 'default' }]);
    expect(built.incomplete).toEqual(['B']);
  });

  it('countBoundEnv 把 platform 视为已满足', () => {
    const required = [
      { env_var: 'A', description: '', type: 'codex_env' },
      { env_var: 'P', description: '', type: 'codex_env', source: 'platform' },
    ];
    expect(countBoundEnv(required, [{ env_var: 'A', host: 'https://g' }])).toBe(2);
    expect(countBoundEnv(required, [])).toBe(1);
  });

  it('credentialHostsFromRequirements 从说明里抠出主机', () => {
    const hosts = credentialHostsFromRequirements([
      { env_var: 'A', description: '拉取 https://git.example.test/repo 的凭据', type: 'codex_env' },
      { env_var: 'B', description: '用 https://git.example.test/repo 同一个', type: 'codex_env' },
      { env_var: 'P', description: 'https://ignored.test', type: 'codex_env', source: 'platform' },
    ]);
    expect(hosts).toEqual(['https://git.example.test']);
  });

  it('workspaceEnvRequirement 归一化后端字段', () => {
    expect(workspaceEnvRequirement('plain')).toBeNull();
    expect(workspaceEnvRequirement({ env_var: 'A', description: 'd', type: 'file', path: '/x' })).toEqual({
      env_var: 'A',
      description: 'd',
      type: 'file',
      source: undefined,
      platform: undefined,
      path: '/x',
    });
  });
});

describe('知识注入状态口径', () => {
  it('没选凭据 / 凭据不可用 / 待注入 / 已注入 分开说', () => {
    expect(knowledgeStateView({ env_var: 'A', code: 'NO_BINDING' }).text).toBe('未选凭据');
    expect(knowledgeStateView({ env_var: 'A', code: 'NO_CREDENTIAL' }).text).toBe('凭据不可用');
    expect(knowledgeStateView({ env_var: 'A' }).text).toBe('待注入');
    expect(knowledgeStateView({ env_var: 'A', state: 'live', ok: true }).text).toBe('✓ 已注入');
    expect(knowledgeStateView({ env_var: 'A', state: 'live', ok: true, shared: true }).title).toBe('用的是平台共享凭据');
    expect(knowledgeStateView({ env_var: 'A', state: 'written_not_live' }).text).toBe('⚠ 已写入未生效');
    expect(knowledgeStateView({ env_var: 'A', state: 'written_but_broken' }).text).toBe('✗ 注入失败');
    expect(knowledgeStateView({ env_var: 'A', code: 'GIT_HELPER_CONFLICT' }).text).toBe('✗ 注入失败');
    expect(knowledgeStateView(undefined).text).toBe('—');
  });

  it('模板没声明变量时结论是「未声明变量」', () => {
    expect(knowledgeVerdictView({ entries: [] }).text).toBe('— 未声明变量');
  });

  it('有人没备好凭据时结论是「待绑定」', () => {
    expect(knowledgeVerdictView({ entries: [{ env_var: 'A', ok: false }, { env_var: 'B', ok: false }, { env_var: 'C', ok: true }] }).text)
      .toBe('待绑定（2/3 个还没备好凭据）');
  });

  it('部分变量没进配置时给「部分注入」而不是笼统的已注入', () => {
    expect(knowledgeVerdictView({
      injected: true,
      present: ['A'],
      entries: [{ env_var: 'A', ok: true }, { env_var: 'B', ok: true }],
    }).text).toBe('⚠ 部分注入（1 个未进配置）');
    expect(knowledgeVerdictView({
      injected: true,
      present: ['A', 'B'],
      entries: [{ env_var: 'A', ok: true }, { env_var: 'B', ok: true }],
    }).text).toBe('✅ 已注入');
  });

  it('未注入时区分部分生效与完全未注入', () => {
    expect(knowledgeVerdictView({ entries: [{ env_var: 'A', ok: true, state: 'live' }, { env_var: 'B', ok: true }] }).text)
      .toBe('⚠ 部分生效（1/2 已写入执行机）');
    expect(knowledgeVerdictView({ entries: [{ env_var: 'A', ok: true }] }).text).toBe('✗ 未注入');
  });

  it('平台来源取值显示', () => {
    expect(knowledgeSourceView({ env_var: 'P', value: '张三' })).toMatchObject({ text: '张三', tone: 'var(--g)' });
    expect(knowledgeSourceView({ env_var: 'P', code: 'EMPTY_LITERAL' })).toMatchObject({ text: '平台取不到值', tone: 'var(--r)' });
    expect(knowledgeSourceView({ env_var: 'P' })).toMatchObject({ text: '平台提供（无值）', tone: 'var(--y)' });
  });
});

describe('CSC 安装会话与检查文案', () => {
  it('登录区块显隐：仅 login_state==="pending" 且未 done 才显示', () => {
    expect(cscSetupWaitingLogin({ id: '1', login_state: 'pending' })).toBe(true);
    expect(cscSetupWaitingLogin({ id: '1', login_state: 'pending', done: true })).toBe(false);
    expect(cscSetupWaitingLogin({ id: '1', login_state: 'pending', done: true, login_url: 'https://x' })).toBe(false);
    expect(cscSetupWaitingLogin({ id: '1', done: true })).toBe(false);
    expect(cscSetupWaitingLogin(null)).toBe(false);
  });

  it('hasWaitingStep / cscSetupStatusText', () => {
    expect(hasWaitingStep({ id: '1', steps: [{ state: 'waiting_model' }] }, 'waiting_model')).toBe(true);
    expect(cscSetupStatusText({ id: '1', steps: [{ state: 'waiting_model' }] })).toBe('待选择模型');
    expect(cscSetupStatusText({ id: '1', done: true })).toBe('已结束');
    expect(cscSetupStatusText({ id: '1' })).toBe('进行中');
  });

  it('步骤图标与颜色', () => {
    expect(cscStepIcon('ok')).toBe('✅');
    expect(cscStepIcon('failed')).toBe('❌');
    expect(cscStepIcon('waiting_login')).toBe('👉');
    expect(cscStepIcon('weird')).toBe('⚪');
    expect(cscStepTone('failed')).toBe('var(--r)');
    expect(cscStepTone('ok')).toBe('var(--g)');
    expect(cscStepTone('waiting_model')).toBe('var(--y)');
    expect(cscStepTone('running')).toBe('var(--t3)');
  });

  it('模型选项带当前标记', () => {
    expect(cscModelOptionText('gpt-5', 'gpt-5')).toBe('gpt-5（当前）');
    expect(cscModelOptionText('gpt-4', 'gpt-5')).toBe('gpt-4');
  });

  it('cscCheckTag 识别 codex 落点', () => {
    expect(cscCheckTag('/root/.codex/packages/codex/bin/codex')).toBe('daemon 实际运行');
    expect(cscCheckTag('/usr/local/bin/codex')).toBe('软链');
    expect(cscCheckTag('/root/.costrict/bin/codex')).toBe('平台升级写入');
    expect(cscCheckTag('/opt/codex')).toBe('其他落点');
  });

  it('cscCheckMark：通过为绿色对号，失败为红色叉，codex 多份不一致为黄色警示', () => {
    expect(cscCheckMark('ssh', { ok: true })).toEqual({ mark: '✓', color: 'var(--g)' });
    expect(cscCheckMark('bridge', { ok: true })).toEqual({ mark: '✓', color: 'var(--g)' });
    expect(cscCheckMark('codex', { ok: true, consistent: true })).toEqual({ mark: '✓', color: 'var(--g)' });
    expect(cscCheckMark('codex', { ok: true, consistent: false })).toEqual({ mark: '⚠', color: 'var(--y)' });
    expect(cscCheckMark('ssh', { ok: true, consistent: false })).toEqual({ mark: '✓', color: 'var(--g)' });
    expect(cscCheckMark('ssh', { ok: false })).toEqual({ mark: '✗', color: 'var(--r)' });
    expect(cscCheckMark('codex', undefined)).toEqual({ mark: '✗', color: 'var(--r)' });
  });

  it('friendlyCscError 把常见错误翻成人话', () => {
    expect(friendlyCscError('Permission denied (publickey,password authentication)')).toBe('SSH 认证失败，请检查密码');
    expect(friendlyCscError('getaddrinfo ENOTFOUND host')).toBe('无法连接目标 IP，请检查云端 IP 地址');
    expect(friendlyCscError('connect ECONNREFUSED')).toBe('无法连接目标 IP，请检查云端 IP 地址');
    expect(friendlyCscError('Operation timed out')).toBe('连接超时，请检查 IP 是否可达');
    expect(friendlyCscError('ETIMEDOUT')).toBe('连接超时，请检查 IP 是否可达');
    expect(friendlyCscError('something else')).toBe('something else');
  });
});

describe('产品目录口径', () => {
  it('监控同步产品与名称覆盖 4 个产品', () => {
    expect(SYNC_PRODUCTS).toEqual(['acg', 'hci', 'hosted_cloud', 'ske']);
    expect(PRODUCT_LABELS).toEqual({
      acg: 'ACG',
      hci: 'HCI&SCP',
      hosted_cloud: '托管云',
      ske: 'SKE',
    });
  });

  it('normalizeProductCode 把历史编码归一到新目录', () => {
    expect(normalizeProductCode('scp')).toBe('hci');
    expect(normalizeProductCode('hci_sec')).toBe('hci');
    expect(normalizeProductCode('ske_business')).toBe('ske');
    expect(normalizeProductCode(' ACG ')).toBe('acg');
    expect(normalizeProductCode('hosted_cloud')).toBe('hosted_cloud');
  });
});
