import { describe, expect, it } from 'vitest';
import type { LeakIssuePayload } from '../../api/monitor';
import {
  DEFAULT_DESC_CONTENT,
  DEFAULT_GITLAB_PROJECT,
  DEFAULT_HCI_VERSION,
  DEFAULT_SCP_VERSION,
  SSH_PASSWORD_SUFFIX,
  appendChatHistory,
  appendTcQueue,
  buildChatHistoryMessages,
  buildIssueChatBody,
  buildIssueConfirmMessage,
  buildLeakFormValues,
  buildLeakRawText,
  buildSshInfoBlock,
  buildTcQueueEntry,
  extractSseContent,
  formatLeakTimeRange,
  gitlabTokenUrlCandidates,
  issueAgentLabel,
  leakTypeLabel,
  readEnvVersion,
  readUpgradeAuthInfo,
  splitSseLines,
  sshPasswordForLeak,
} from './opsIssueModel';

const basePayload: LeakIssuePayload = {
  clusterIp: '10.0.0.1',
  nodeIp: '10.0.0.2',
  days: 3,
  process: 'model-router',
  type: 'handle',
  rValue: 1.2,
  analysis: '',
  grafanaUrl: 'http://grafana/d/x',
  product: 'hci',
  fromTs: '',
  toTs: '',
};

describe('运维 Issue 模板与格式化', () => {
  it('typeLabel 仅 memory 映射为内存泄露，其余为句柄泄露', () => {
    expect(leakTypeLabel('memory')).toBe('内存泄露');
    expect(leakTypeLabel('handle')).toBe('句柄泄露');
    expect(leakTypeLabel('other')).toBe('句柄泄露');
  });

  it('SSH 密码后缀幂等拼接，空密码回落 -', () => {
    expect(sshPasswordForLeak('Abc@123')).toBe(`Abc@123${SSH_PASSWORD_SUFFIX}`);
    expect(sshPasswordForLeak(`Abc@123${SSH_PASSWORD_SUFFIX}`)).toBe(
      `Abc@123${SSH_PASSWORD_SUFFIX}`,
    );
    expect(sshPasswordForLeak('')).toBe('-');
  });

  it('SSH 信息块在密码为空时回落 -，端口/用户为空时回落默认值', () => {
    expect(
      buildSshInfoBlock({ ip: '10.0.0.1', port: '', user: '', password: '' }),
    ).toBe('[SSH_INFO]\nIP: 10.0.0.1\nPORT: 22\nUSER: root\nPASSWORD: -\n[/SSH_INFO]');
    expect(
      buildSshInfoBlock({ ip: '10.0.0.1', port: 22345, user: 'sysadm', password: 'secret' }),
    ).toBe('[SSH_INFO]\nIP: 10.0.0.1\nPORT: 22345\nUSER: sysadm\nPASSWORD: secret\n[/SSH_INFO]');
  });

  it('时间范围优先 fromTs/toTs，否则回退检测周期', () => {
    expect(formatLeakTimeRange({ days: 3, fromTs: '', toTs: '' })).toBe('3天检测周期');
    expect(formatLeakTimeRange({ days: 7, fromTs: '', toTs: '2026-01-02T00:00:00Z' })).toBe(
      '7天检测周期',
    );
    const from = '2026-01-01T00:00:00Z';
    const to = '2026-01-02T00:00:00Z';
    const expectedFrom = new Date(from).toLocaleString('zh-CN', { hour12: false });
    const expectedTo = new Date(to).toLocaleString('zh-CN', { hour12: false });
    expect(formatLeakTimeRange({ days: 3, fromTs: from, toTs: to })).toBe(
      `${expectedFrom} ~ ${expectedTo}`,
    );
  });

  it('rawText 模板包含完整 7 节与 SSH 信息块', () => {
    const sshInfoBlock = '[SSH_INFO]\nIP: 10.0.0.1\nPORT: 22\nUSER: root\nPASSWORD: -';
    const rawText = buildLeakRawText({
      clusterIp: '10.0.0.1',
      nodeIp: '10.0.0.2',
      days: 3,
      processName: 'model-router',
      type: 'memory',
      rValue: 1.2,
      analysis: '',
      grafanaUrl: 'http://grafana/d/x',
      hciVersion: 'HCI_V',
      scpVersion: 'SCP_V',
      timeRangeStr: '3天检测周期',
      sshInfoBlock,
    });
    expect(rawText).toBe(
      [
        '## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：',
        '否',
        '',
        '## 2、环境信息与日志链接（必填）：',
        '### 2.1、HCI版本信息',
        'HCI_V',
        '',
        '### 2.2、SCP版本信息',
        'SCP_V',
        '',
        '### 2.3、环境IP信息或排障日志链接',
        '集群IP：10.0.0.1',
        '节点IP：10.0.0.2',
        '',
        sshInfoBlock,
        '',
        '## 3、问题时间（必填）：',
        '3天检测周期',
        '',
        '## 4、相关数据（必填）：',
        '### 4.1 监控数据',
        '进程：model-router',
        '检测周期：3天',
        '泄露判定值 r：1.2',
        '',
        '### 4.2 监控链接',
        'http://grafana/d/x',
        '',
        '## 5、问题现象（必填）：',
        'model-router进程疑似内存泄露，3天内内存/句柄持续增长',
        '',
        '## 6、期望现象（必填）：',
        '无资源泄漏趋势',
        '',
        '## 7、附件',
        '请附上 Grafana 趋势截图',
      ].join('\n'),
    );
    expect(rawText.match(/^## \d、/gm)).toHaveLength(7);
  });

  it('rawText 有分析内容时使用分析文案', () => {
    const rawText = buildLeakRawText({
      clusterIp: '10.0.0.1',
      nodeIp: '10.0.0.2',
      days: 1,
      processName: 'p',
      type: 'handle',
      rValue: 3,
      analysis: '句柄持续增长',
      grafanaUrl: 'u',
      hciVersion: 'h',
      scpVersion: 's',
      timeRangeStr: '1天检测周期',
      sshInfoBlock: 'ssh',
    });
    expect(rawText).toContain('p进程疑似句柄泄露，1天内句柄持续增长');
  });
});

describe('版本、认证、GitLab 与表单组装', () => {
  it('auth-info 成功与默认值解析', () => {
    expect(
      readUpgradeAuthInfo({
        code: 0,
        sshUser: 'root2',
        sshPort: 22345,
        password: 'pwd',
        username: 'admin2',
      }),
    ).toEqual({ sshUser: 'root2', sshPort: 22345, password: 'pwd', username: 'admin2' });
    expect(readUpgradeAuthInfo({ code: 0, ssh_user: 'root3', ssh_port: 2200 })).toEqual({
      sshUser: 'root3',
      sshPort: 2200,
      password: '',
      username: 'admin',
    });
    expect(readUpgradeAuthInfo({ code: 1, sshUser: 'x' })).toEqual({
      sshUser: 'root',
      sshPort: 22,
      password: '',
      username: 'admin',
    });
  });

  it('env-version 成功、缺省与失败回退', () => {
    expect(readEnvVersion({ code: 0, data: { hci_version: '1.2', scp_version: '2.0' } })).toEqual({
      hciVersion: '1.2',
      scpVersion: '2.0',
    });
    expect(readEnvVersion({ code: 0, data: {} })).toEqual({
      hciVersion: '不涉及',
      scpVersion: '不涉及',
    });
    expect(readEnvVersion({ code: 1, data: { hci_version: '1.2' } })).toEqual({
      hciVersion: DEFAULT_HCI_VERSION,
      scpVersion: DEFAULT_SCP_VERSION,
    });
    expect(readEnvVersion(null)).toEqual({
      hciVersion: DEFAULT_HCI_VERSION,
      scpVersion: DEFAULT_SCP_VERSION,
    });
  });

  it('gitlab token 地址候选：普通地址只试一次，mq. 地址追加 http 回落', () => {
    expect(gitlabTokenUrlCandidates('http://code.sangfor.org')).toEqual([
      'http://code.sangfor.org',
    ]);
    expect(gitlabTokenUrlCandidates('https://mq.code.sangfor.org')).toEqual([
      'https://mq.code.sangfor.org',
      'http://code.sangfor.org',
    ]);
    expect(gitlabTokenUrlCandidates('http://mq.code.sangfor.org')).toEqual([
      'http://mq.code.sangfor.org',
      'http://code.sangfor.org',
    ]);
  });

  it('表单组装：账号填充、ssh 密码拼接后缀、token 与 rawData 写入', () => {
    const values = buildLeakFormValues({
      payload: { ...basePayload, type: 'memory' },
      sshInfo: { sshUser: 'root', sshPort: 22, password: 'Pass#1', username: 'admin' },
      gitlabUrl: 'http://mq.code.sangfor.org',
      gitlabProject: '00000/dfx-issues',
      savedToken: 'tok-1',
      hciVersion: '1.0',
      scpVersion: '不涉及',
    });
    expect(values.envIp).toBe('10.0.0.1');
    expect(values.gitlabUrl).toBe('http://mq.code.sangfor.org');
    expect(values.gitlabToken).toBe('tok-1');
    expect(values.gitlabProject).toBe('00000/dfx-issues');
    expect(values.frontendUser).toBe('admin');
    expect(values.frontendPass).toBe('Pass#1');
    expect(values.sshUser).toBe('root');
    expect(values.sshPass).toBe(`Pass#1${SSH_PASSWORD_SUFFIX}`);
    expect(values.sshPort).toBe('22');
    expect(values.desc).toBe(values.rawData);
    expect(values.desc).toContain('PASSWORD: Pass#1sangfornetwork');
    expect(values.desc).toContain('## 7、附件');
  });

  it('表单组装：无 token 时为空、空密码时 sshPass 仍拼后缀且 SSH 块密码为 -', () => {
    const values = buildLeakFormValues({
      payload: basePayload,
      sshInfo: { sshUser: '', sshPort: '', password: '', username: '' },
      gitlabUrl: 'http://code.sangfor.org',
      gitlabProject: DEFAULT_GITLAB_PROJECT,
      savedToken: '',
      hciVersion: DEFAULT_HCI_VERSION,
      scpVersion: DEFAULT_SCP_VERSION,
    });
    expect(values.gitlabToken).toBe('');
    expect(values.frontendPass).toBe('');
    expect(values.sshPass).toBe(SSH_PASSWORD_SUFFIX);
    expect(values.sshPort).toBe('22');
    expect(values.sshUser).toBe('root');
    expect(values.desc).toContain('PASSWORD: -');
    expect(values.desc).toContain('USER: root');
  });
});

describe('确认消息与 AI 请求体', () => {
  const sshInfoBlock = '[SSH_INFO]\nIP: 10.0.0.1\nPORT: 22\nUSER: root\nPASSWORD: pwd\n[/SSH_INFO]';

  it('确认消息模板完整且缺省字段回落 - / 22', () => {
    const msg = buildIssueConfirmMessage({
      envIp: '10.0.0.1',
      gitlabProject: '00000/dfx-issues',
      frontendUser: '',
      frontendPass: '',
      sshUser: '',
      sshPass: '',
      sshPort: '',
      gitlabToken: '',
      descContent: '详情正文',
      sshInfoBlock,
    });
    expect(msg).toBe(
      `请帮我按照以下信息创建issue，非必要情况不需要向我确认：

环境IP: 10.0.0.1
前台用户: -
前台密码: '-'
后台用户: -
后台密码: '-'
SSH端口: 22
Issue项目地址: 00000/dfx-issues
访问令牌: -
详情信息:
详情正文

【重要】在生成 issue 描述时，"### 2.3、环境IP信息或排障日志链接" 这一节除了列出环境IP，必须紧接着附上以下 SSH 信息块（保持原样，不要改格式）：

${sshInfoBlock}

即 2.3 节的内容应为：
10.0.0.1

${sshInfoBlock}`,
    );
  });

  it('确认消息有值时不回落并保留默认详情占位', () => {
    const msg = buildIssueConfirmMessage({
      envIp: '10.0.0.9',
      gitlabProject: 'http://mq.code/00000/dfx-issues',
      frontendUser: 'admin',
      frontendPass: 'fp',
      sshUser: 'root',
      sshPass: 'sp',
      sshPort: '22345',
      gitlabToken: 'tok',
      descContent: DEFAULT_DESC_CONTENT,
      sshInfoBlock,
    });
    expect(msg).toContain('前台用户: admin');
    expect(msg).toContain("前台密码: 'fp'");
    expect(msg).toContain('SSH端口: 22345');
    expect(msg).toContain('访问令牌: tok');
    expect(msg).toContain(`详情信息:\n${DEFAULT_DESC_CONTENT}`);
  });

  it('agent 显示名称映射', () => {
    expect(issueAgentLabel('csc_assistant')).toBe('CSC助手');
    expect(issueAgentLabel('reliability_helper')).toBe('运维助手');
    expect(issueAgentLabel('platform_builtin')).toBe('平台内置助手');
    expect(issueAgentLabel('other')).toBe('other');
  });

  it('csc_assistant 缺配置返回警告文案，配置完整时附带 CSC 字段', () => {
    expect(
      buildIssueChatBody('csc_assistant', 'hi', { cscConfig: null, openClawConfig: null }),
    ).toEqual({
      ok: false,
      message: '请先在设置页面配置 CSC 信息（cloud_ip / password / plugin_path）',
    });
    expect(
      buildIssueChatBody('csc_assistant', 'hi', {
        cscConfig: { cloudIp: '1.1.1.1', password: 'pw', pluginPath: '/p' },
        openClawConfig: null,
      }),
    ).toEqual({
      ok: true,
      body: {
        message: 'hi',
        stream: true,
        agent_id: 'csc_assistant',
        backend: 'csc',
        cloud_ip: '1.1.1.1',
        cloud_password: 'pw',
        plugin_path: '/p',
      },
    });
  });

  it('platform_builtin 仅带 backend: local_csc', () => {
    expect(
      buildIssueChatBody('platform_builtin', 'hi', { cscConfig: null, openClawConfig: null }),
    ).toEqual({ ok: true, body: { message: 'hi', stream: true, backend: 'local_csc' } });
  });

  it('reliability_helper 缺 OpenClaw 配置返回警告文案，完整时附带服务地址与 token', () => {
    expect(
      buildIssueChatBody('reliability_helper', 'hi', {
        cscConfig: null,
        openClawConfig: { baseUrl: '', hookToken: 't' },
      }),
    ).toEqual({ ok: false, message: '请先在设置页面配置 OpenClaw 服务地址和认证 Token' });
    expect(
      buildIssueChatBody('reliability_helper', 'hi', {
        cscConfig: null,
        openClawConfig: { baseUrl: 'http://oc', hookToken: 't' },
      }),
    ).toEqual({
      ok: true,
      body: {
        message: 'hi',
        stream: true,
        agent_id: 'reliability_helper',
        base_url: 'http://oc',
        hook_token: 't',
      },
    });
  });
});

describe('AI 队列、历史与 SSE 解析', () => {
  it('队列条目结构使用数字时间与 tc_ 前缀 msgId', () => {
    const now = 1700000000000;
    expect(buildTcQueueEntry('csc_assistant', '消息', now)).toEqual({
      agentId: 'csc_assistant',
      msgId: `tc_${now}`,
      messages: [{ role: 'user', content: '消息', time: now }],
    });
  });

  it('队列追加保留已有条目，非法 JSON / 非数组按空队列处理', () => {
    const entry = buildTcQueueEntry('csc_assistant', 'b', 2);
    expect(appendTcQueue(null, entry)).toBe(JSON.stringify([entry]));
    expect(appendTcQueue('{"not":"array"}', entry)).toBe(JSON.stringify([entry]));
    expect(appendTcQueue('[bad', entry)).toBe(JSON.stringify([entry]));
    const existing = buildTcQueueEntry('reliability_helper', 'a', 1);
    expect(appendTcQueue(JSON.stringify([existing]), entry)).toBe(
      JSON.stringify([existing, entry]),
    );
  });

  it('对话历史消息构建与追加（解析失败或非数组不写入）', () => {
    const time = '2026-01-01T00:00:00.000Z';
    const msgs = buildChatHistoryMessages('问', '答', time);
    expect(msgs).toEqual([
      { role: 'user', content: '问', time },
      { role: 'assistant', content: '答', time },
    ]);
    expect(appendChatHistory(null, msgs)).toBe(JSON.stringify(msgs));
    expect(appendChatHistory('[bad', msgs)).toBeNull();
    expect(appendChatHistory('{"a":1}', msgs)).toBeNull();
    const old = [{ role: 'assistant', content: 'old', time: 't' }];
    expect(appendChatHistory(JSON.stringify(old), msgs)).toBe(JSON.stringify([...old, ...msgs]));
  });

  it('SSE 行解析：data 行取 content，done 与非 data 行忽略', () => {
    expect(extractSseContent('data: {"content":"你好"}')).toBe('你好');
    expect(extractSseContent('data: {"content":""}')).toBe('');
    expect(extractSseContent('data: {"content":123}')).toBe('');
    expect(extractSseContent('data: {"done":true}')).toBe('');
    expect(extractSseContent('event: message')).toBe('');
    expect(extractSseContent('data: not-json')).toBe('');
    expect(extractSseContent('data: [1,2]')).toBe('');
  });

  it('SSE 分块拆行保留未完成片段', () => {
    expect(splitSseLines('data: a\ndata: b\n')).toEqual({
      lines: ['data: a', 'data: b'],
      rest: '',
    });
    expect(splitSseLines('data: a\ndata: b')).toEqual({
      lines: ['data: a'],
      rest: 'data: b',
    });
    expect(splitSseLines('')).toEqual({ lines: [], rest: '' });
  });

  it('多块 SSE 累积内容', () => {
    let buffer = '';
    let content = '';
    const chunks = ['data: {"content":"你"}\ndata: {"con', 'tent":"好"}\n', 'data: {"done":true}\n'];
    for (const chunk of chunks) {
      buffer += chunk;
      const split = splitSseLines(buffer);
      buffer = split.rest;
      for (const line of split.lines) content += extractSseContent(line);
    }
    expect(content).toBe('你好');
  });
});
