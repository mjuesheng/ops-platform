describe('ai_failure_analysis', () => {
  const { groupBySignature, analyzeSignatureGroup, analyzeInspectionFailures, getFailuresByPipelineAndTime, init } = require('../../Service/utils/ai_failure_analysis');

  test('groupBySignature 按 normalizeFailureReason 归并', () => {
    const rows = [
      { pipeline_id: 'p1', case_id: 'c1', real_case_name: 'foo', failure_reason: "AttributeError: 'str' object has no attribute 'get'", create_time: new Date('2026-07-03') },
      { pipeline_id: 'p1', case_id: 'c2', real_case_name: 'bar', failure_reason: "AttributeError: 'str' object has no attribute 'get'", create_time: new Date('2026-07-04') },
      { pipeline_id: 'p1', case_id: 'c3', real_case_name: 'baz', failure_reason: 'TimeoutError', create_time: new Date('2026-07-05') }
    ];
    const groups = groupBySignature(rows);
    expect(groups.length).toBe(2);
    const attrGroup = groups.find(g => g.signature.includes('AttributeError'));
    expect(attrGroup.all.length).toBe(2);
    expect(attrGroup.failure_count).toBe(2);
  });

  test('groupBySignature 空数组返回空', () => {
    expect(groupBySignature([])).toEqual([]);
  });
});

describe('ai_failure_analysis analyzeSignatureGroup', () => {
  let poolMock;
  let crhMock;
  let repoMock;
  let llmMock;
  let pipelineMock;
  let ai;

  beforeEach(() => {
    jest.resetModules();
    poolMock = {
      query: jest.fn()
    };
    crhMock = {
      getCaseLog: jest.fn(),
      parseLastStep: jest.fn(),
      parseTraceback: jest.fn(),
      parseCaseMethod: jest.fn()
    };
    repoMock = {
      findRepoByPipelineId: jest.fn(),
      ensureRepo: jest.fn(),
      findFixCommit: jest.fn(),
      gitShow: jest.fn()
    };
    llmMock = {
      analyzeRootCause: jest.fn()
    };
    pipelineMock = {
      normalizeFailureReason: jest.fn(reason => reason || '')
    };

    jest.doMock('../../Service/utils/crh_log_analyzer', () => crhMock);
    jest.doMock('../../Service/utils/testclaw_repo_manager', () => repoMock);
    jest.doMock('../../Service/utils/llm_client', () => llmMock);
    jest.doMock('../../Service/dfx_platform/pipeline', () => pipelineMock);

    ai = require('../../Service/utils/ai_failure_analysis');
    ai.init(poolMock);
  });

  afterEach(() => {
    jest.dontMock('../../Service/utils/crh_log_analyzer');
    jest.dontMock('../../Service/utils/testclaw_repo_manager');
    jest.dontMock('../../Service/utils/llm_client');
    jest.dontMock('../../Service/dfx_platform/pipeline');
    jest.restoreAllMocks();
  });

  test('已有记录 + force=false 时只更新 failure_count 不调 LLM', async () => {
    poolMock.query.mockResolvedValueOnce([[{ id: 99, analysis_status: 'success' }]]);
    poolMock.query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    const group = {
      signature: 'sig1',
      rep: { pipeline_id: 'p1', case_id: 'c1', failure_reason: 'err', build_urls: '["?id=b1"]', create_time: new Date('2026-07-03') },
      all: [{ id: 1 }, { id: 2 }]
    };
    const r = await ai.analyzeSignatureGroup(group, 100, false);
    expect(r.skipped).toBe(true);
    expect(poolMock.query).toHaveBeenCalledTimes(2);
    expect(crhMock.getCaseLog).not.toHaveBeenCalled();
    expect(llmMock.analyzeRootCause).not.toHaveBeenCalled();
  });

  test('新记录走完整流程：CRH → git → LLM → 写库', async () => {
    poolMock.query.mockResolvedValueOnce([[]]); // existing = empty
    poolMock.query.mockResolvedValueOnce([{ insertId: 5, affectedRows: 1 }]);

    crhMock.getCaseLog.mockResolvedValue({
      logContent: '[2026-07-03 04:18:30] CASE_STEP foo.py:475 step 8\nAttributeError: bar',
      caseMeta: { case_id: 'c1', case_name: 'foo' }
    });
    crhMock.parseLastStep.mockReturnValue({ file: 'foo.py', line: 475, step_desc: 'step 8' });
    crhMock.parseTraceback.mockReturnValue({ error_type: 'AttributeError', error_msg: 'bar', file: 'foo.py', line: 475, func: 'baz' });
    crhMock.parseCaseMethod.mockReturnValue('test_c1');

    repoMock.findRepoByPipelineId.mockReturnValue({ key: 'testclaw-scp', repo_url: 'https://git/foo.git', default_branch: 'master' });
    repoMock.findFixCommit.mockReturnValue({ hash: 'abc1234', author: 'dev', date: '2026-07-03', message: 'fix' });
    repoMock.gitShow.mockReturnValue('+ isinstance(x, dict)');

    llmMock.analyzeRootCause.mockResolvedValue({
      suspected_root_cause: '根因',
      fix_status: 'fixed',
      fix_commit_confidence: 'high',
      llm_raw_response: '{}'
    });

    const group = {
      signature: 'sig_new',
      rep: { pipeline_id: 'p1', case_id: 'c1', real_case_name: 'foo', failure_reason: 'err', build_urls: '["https://crh/build?id=b1"]', create_time: new Date('2026-07-03') },
      all: [{ id: 1 }, { id: 2 }, { id: 3 }]
    };
    const r = await ai.analyzeSignatureGroup(group, 100, false);
    expect(r.skipped).toBe(false);
    expect(crhMock.getCaseLog).toHaveBeenCalled();
    expect(repoMock.ensureRepo).toHaveBeenCalledWith('testclaw-scp');
    expect(repoMock.findFixCommit).toHaveBeenCalled();
    expect(llmMock.analyzeRootCause).toHaveBeenCalled();
    // 第二个 pool.query 是 INSERT，验证调用
    expect(poolMock.query).toHaveBeenCalledTimes(2);
  });

  test('CRH 调用失败时写入 failed 状态', async () => {
    poolMock.query.mockResolvedValueOnce([[]]); // existing = empty
    poolMock.query.mockResolvedValueOnce([{ insertId: 6, affectedRows: 1 }]); // INSERT failed record

    crhMock.getCaseLog.mockRejectedValue(new Error('CRH down'));

    const group = {
      signature: 'sig_fail',
      rep: { pipeline_id: 'p1', case_id: 'c1', real_case_name: 'foo', failure_reason: 'err', build_urls: '["?id=b1"]', create_time: new Date('2026-07-03') },
      all: [{ id: 1 }]
    };
    const r = await ai.analyzeSignatureGroup(group, 100, false);
    expect(r.failed).toBe(true);
    expect(r.error).toContain('CRH down');
  });
});

describe('ai_failure_analysis 运行状态 + 重复触发保护', () => {
  let poolMock;
  let crhMock;
  let repoMock;
  let llmMock;
  let pipelineMock;
  let ai;

  beforeEach(() => {
    jest.resetModules();
    poolMock = { query: jest.fn() };
    crhMock = {
      getCaseLog: jest.fn(),
      parseLastStep: jest.fn(),
      parseTraceback: jest.fn(),
      parseCaseMethod: jest.fn()
    };
    repoMock = {
      findRepoByPipelineId: jest.fn(),
      ensureRepo: jest.fn(),
      findFixCommit: jest.fn(),
      gitShow: jest.fn()
    };
    llmMock = { analyzeRootCause: jest.fn() };
    pipelineMock = { normalizeFailureReason: jest.fn(r => r || '') };

    jest.doMock('../../Service/utils/crh_log_analyzer', () => crhMock);
    jest.doMock('../../Service/utils/testclaw_repo_manager', () => repoMock);
    jest.doMock('../../Service/utils/llm_client', () => llmMock);
    jest.doMock('../../Service/dfx_platform/pipeline', () => pipelineMock);

    ai = require('../../Service/utils/ai_failure_analysis');
    ai.init(poolMock);
  });

  afterEach(() => {
    jest.dontMock('../../Service/utils/crh_log_analyzer');
    jest.dontMock('../../Service/utils/testclaw_repo_manager');
    jest.dontMock('../../Service/utils/llm_client');
    jest.dontMock('../../Service/dfx_platform/pipeline');
    jest.restoreAllMocks();
  });

  test('未运行时 getRunningStatus 返回 null', () => {
    expect(ai.getRunningStatus(1234)).toBeNull();
  });

  test('并发触发同 inspectionId 第二次返回 already_running', async () => {
    poolMock.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM inspection_result')) {
        return [[{ id: 1, env_ip: '198.51.100.12', start_time: new Date('2026-07-01'), end_time: new Date('2026-07-02'), create_time: new Date() }]];
      }
      if (sql.includes('SELECT DISTINCT pipeline_id')) {
        return [[]]; // 让分析快速结束
      }
      return [[]];
    });

    // 第一次触发，未 await，让它跑起来
    const p1 = ai.analyzeInspectionFailures(1);
    // 在第一次还在跑时立刻调第二次（poolMock 会让它进 query 但很快 resolve）
    // 由于是同步执行体 + 立即 await pool.query，runningState 已写入
    const p2 = ai.analyzeInspectionFailures(1);
    const r2 = await p2;
    expect(r2.already_running).toBe(true);

    await p1;
    // 跑完后状态清空
    expect(ai.getRunningStatus(1)).toBeNull();
  });
});

describe('ai_failure_analysis analyzeInspectionFailures', () => {
  let poolMock;
  let ai;

  beforeEach(() => {
    jest.resetModules();
    poolMock = { query: jest.fn() };
    jest.doMock('../../Service/utils/crh_log_analyzer', () => ({ getCaseLog: jest.fn(), parseLastStep: jest.fn(), parseTraceback: jest.fn(), parseCaseMethod: jest.fn() }));
    jest.doMock('../../Service/utils/testclaw_repo_manager', () => ({ findRepoByPipelineId: jest.fn(), ensureRepo: jest.fn(), findFixCommit: jest.fn(), gitShow: jest.fn() }));
    jest.doMock('../../Service/utils/llm_client', () => ({ analyzeRootCause: jest.fn() }));
    jest.doMock('../../Service/dfx_platform/pipeline', () => ({ normalizeFailureReason: jest.fn(r => r || '') }));
    ai = require('../../Service/utils/ai_failure_analysis');
    ai.init(poolMock);
  });

  afterEach(() => {
    jest.dontMock('../../Service/utils/crh_log_analyzer');
    jest.dontMock('../../Service/utils/testclaw_repo_manager');
    jest.dontMock('../../Service/utils/llm_client');
    jest.dontMock('../../Service/dfx_platform/pipeline');
    jest.restoreAllMocks();
  });

  test('巡检不存在返回 error', async () => {
    poolMock.query.mockResolvedValueOnce([[]]);
    const r = await ai.analyzeInspectionFailures(999);
    expect(r.error).toBeTruthy();
  });

  test('巡检无关联失败用例返回 total=0', async () => {
    poolMock.query.mockResolvedValueOnce([[{ id: 1, env_ip: '198.51.100.12', start_time: new Date('2026-07-01'), end_time: new Date('2026-07-02'), create_time: new Date('2026-07-02') }]]);
    poolMock.query.mockResolvedValueOnce([[]]); // case_result rows
    const r = await ai.analyzeInspectionFailures(1);
    expect(r.total).toBe(0);
  });
});
