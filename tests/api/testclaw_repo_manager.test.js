'use strict';

/**
 * testclaw_repo_manager 单测。
 *
 * 仓库列表来自运维侧的 config/testclaw_repos.json（部署配置，不随代码分发），
 * 这里用 fs 桩提供一份最小配置：测试自造配置，不读也不改部署环境的 config/。
 */
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '../../config/testclaw_repos.json');

const REPO_CONFIG = {
  'testclaw-scp': {
    repo_url: 'ssh://git@example.internal/testclaw-scp.git',
    default_branch: 'master',
    cache_path: '/tmp/.testclaw_repos/testclaw-scp',
    pipeline_id_prefixes: ['6a2812c926b2389826e1019f', '6a2935cb', '6a213aa8'],
  },
};

/** 只拦截仓库配置这一个路径，其余 fs 行为透传 */
function mockRepoConfigFile() {
  const realExists = fs.existsSync.bind(fs);
  const realRead = fs.readFileSync.bind(fs);
  const isConfig = p => String(p) === CONFIG_PATH;
  jest.spyOn(fs, 'existsSync').mockImplementation(p => (isConfig(p) ? true : realExists(p)));
  jest.spyOn(fs, 'readFileSync').mockImplementation((p, enc) =>
    (isConfig(p) ? JSON.stringify(REPO_CONFIG) : realRead(p, enc)));
}

describe('testclaw_repo_manager', () => {
  let mgr;

  beforeEach(() => {
    mockRepoConfigFile();
    mgr = require('../../Service/utils/testclaw_repo_manager');
  });

  afterEach(() => jest.restoreAllMocks());

  test('findRepoByPipelineId 返回 SCP 仓库配置', () => {
    const repo = mgr.findRepoByPipelineId('6a2812c926b2389826e1019f');
    expect(repo).toBeTruthy();
    expect(repo.repo_url).toContain('testclaw-scp');
    expect(repo.key).toBe('testclaw-scp');
  });

  test('findRepoByPipelineId 返回其它 SCP 流水线', () => {
    expect(mgr.findRepoByPipelineId('6a2935cbxxx')).toBeTruthy();
    expect(mgr.findRepoByPipelineId('6a213aa8xxx')).toBeTruthy();
  });

  test('findRepoByPipelineId 未知前缀返回 null', () => {
    expect(mgr.findRepoByPipelineId('unknown-pipeline-id')).toBeNull();
  });

  test('findRepoByPipelineId 空/无效入参返回 null', () => {
    expect(mgr.findRepoByPipelineId(null)).toBeNull();
    expect(mgr.findRepoByPipelineId('')).toBeNull();
    expect(mgr.findRepoByPipelineId(undefined)).toBeNull();
  });
});

describe('testclaw_repo_manager git 输出解析', () => {
  let mgr;
  let cpMock;

  beforeEach(() => {
    jest.resetModules();
    mockRepoConfigFile();
    cpMock = {
      execSync: jest.fn(),
      spawnSync: jest.fn((cmd, args) => {
        if (cmd === 'git' && args.includes('log')) {
          return {
            status: 0,
            stdout: 'f389511|汪仕鑫00000|2026-07-03 10:37:00 +0800|[fixed]修复jmeter租户操作虚拟机测试用例\nabc1234|张三93000|2026-07-02 14:00:00 +0800|另一个 commit',
            stderr: ''
          };
        }
        if (cmd === 'git' && args.includes('show')) {
          return {
            status: 0,
            stdout: '-    alloc_ulog = alloc_result.get("data", {}).get("ulog_id")\n+    alloc_data = alloc_result.get("data")\n+    alloc_ulog = alloc_data.get("ulog_id") if isinstance(alloc_data, dict) else None',
            stderr: ''
          };
        }
        return { status: 0, stdout: '', stderr: '' };
      })
    };
    jest.doMock('child_process', () => cpMock);
    mgr = require('../../Service/utils/testclaw_repo_manager');
  });

  afterEach(() => {
    jest.dontMock('child_process');
    jest.restoreAllMocks();
  });

  test('gitLogSince 解析 commit 列表', () => {
    const commits = mgr.gitLogSince('testclaw-scp', 'cases/foo.py', new Date('2026-06-26'), new Date('2026-07-04'));
    expect(commits.length).toBe(2);
    expect(commits[0].hash).toBe('f389511');
    expect(commits[0].author).toBe('汪仕鑫00000');
    expect(commits[0].message).toContain('[fixed]');
  });

  test('findFixCommit 返回最近一个 commit', () => {
    const c = mgr.findFixCommit('testclaw-scp', 'cases/foo.py', new Date('2026-07-03 04:18:00'));
    expect(c).toBeTruthy();
    expect(c.hash).toBe('f389511');
  });

  test('gitShow 返回 commit diff', () => {
    const diff = mgr.gitShow('testclaw-scp', 'f389511', 'cases/foo.py');
    expect(diff).toContain('isinstance(alloc_data, dict)');
  });

  test('gitLogSince git 失败时返回空数组', () => {
    cpMock.spawnSync.mockImplementation(() => ({ status: 128, stdout: '', stderr: 'fatal' }));
    const commits = mgr.gitLogSince('testclaw-scp', 'cases/foo.py', new Date('2026-06-26'), new Date('2026-07-04'));
    expect(commits).toEqual([]);
  });

  test('gitShow git 失败时返回空字符串', () => {
    cpMock.spawnSync.mockImplementation(() => ({ status: 128, stdout: '', stderr: 'fatal' }));
    const diff = mgr.gitShow('testclaw-scp', 'f389511', 'cases/foo.py');
    expect(diff).toBe('');
  });
});
