describe('crh_log_analyzer', () => {
  const { parseLastStep, parseTraceback, parseCaseMethod, extractBuildId } = require('../../Service/utils/crh_log_analyzer');

  test('parseLastStep 提取最后一个 CASE_STEP', () => {
    const log = `[2026-07-03 04:18:00] CASE_STEP test_xxx.py:100 步骤 1\n[2026-07-03 04:18:30] CASE_STEP test_xxx.py:475 步骤 8`;
    const r = parseLastStep(log);
    expect(r).toBeTruthy();
    expect(r.file).toBe('test_xxx.py');
    expect(r.line).toBe(475);
    expect(r.step_desc).toContain('步骤 8');
  });

  test('parseLastStep 空/无匹配返回 null', () => {
    expect(parseLastStep('')).toBeNull();
    expect(parseLastStep('no case step here')).toBeNull();
  });

  test('parseTraceback 提取异常首行 + 最后帧', () => {
    const log = `some text\nTraceback (most recent call last):\n  File "foo.py", line 10, in bar\nAttributeError: 'str' object has no attribute 'get'`;
    const r = parseTraceback(log);
    expect(r).toBeTruthy();
    expect(r.error_type).toBe('AttributeError');
    expect(r.error_msg).toContain("'str' object has no attribute 'get'");
    expect(r.file).toBe('foo.py');
    expect(r.line).toBe(10);
    expect(r.func).toBe('bar');
  });

  test('parseTraceback 无异常返回 null', () => {
    expect(parseTraceback('')).toBeNull();
    expect(parseTraceback('no traceback here')).toBeNull();
  });

  test('parseCaseMethod 从 case_id 反推方法名', () => {
    expect(parseCaseMethod('scp_stability_tenant_vm_high')).toBe('test_scp_stability_tenant_vm_high');
    expect(parseCaseMethod('')).toBeNull();
    expect(parseCaseMethod(null)).toBeNull();
  });

  test('extractBuildId 从 JSON 数组 url 提取 id', () => {
    expect(extractBuildId('["https://example.internal/build?id=12345"]')).toBe('12345');
    expect(extractBuildId('https://example.internal/build?id=abc-678')).toBe('abc-678');
    expect(extractBuildId('')).toBeNull();
    expect(extractBuildId(null)).toBeNull();
    expect(extractBuildId('not a url')).toBeNull();
  });
});

describe('crh_log_analyzer getCaseLog', () => {
  let mgr;
  let cpMock;

  beforeEach(() => {
    jest.resetModules();
    cpMock = {
      crhRequest: jest.fn()
    };
    jest.doMock('../../Service/utils/crh', () => cpMock);
    mgr = require('../../Service/utils/crh_log_analyzer');
  });

  afterEach(() => {
    jest.dontMock('../../Service/utils/crh');
    jest.restoreAllMocks();
  });

  test('getCaseLog 拿日志 + caseMeta', async () => {
    cpMock.crhRequest.mockImplementation(async (host, opts) => {
      if (opts.path.includes('/task/group/cases')) {
        return {
          status: 200,
          data: {
            code: 200,
            data: [
              { case_id: 'case-001', case_report_id: 'rpt-001', case_name: 'foo' },
              { case_id: 'case-002', case_report_id: 'rpt-002', case_name: 'bar' }
            ]
          }
        };
      }
      if (opts.path.includes('/data/case/log')) {
        return {
          status: 200,
          data: { code: 200, data: '[2026-07-03 04:18:30] CASE_STEP foo.py:475 step 8\nAttributeError: bar' }
        };
      }
      return { status: 404, data: {} };
    });

    const result = await mgr.getCaseLog('["https://crh/build?id=bld-1"]', 'case-002');
    expect(result.logContent).toContain('CASE_STEP foo.py:475');
    expect(result.caseMeta.case_id).toBe('case-002');
  });

  test('getCaseLog build_id 缺失抛错', async () => {
    await expect(mgr.getCaseLog('', 'case-1')).rejects.toThrow(/build_id|case_id/i);
  });

  test('getCaseLog case_id 不在 build 里抛错', async () => {
    cpMock.crhRequest.mockResolvedValue({
      status: 200,
      data: { code: 200, data: [{ case_id: 'other', case_report_id: 'rpt' }] }
    });
    await expect(mgr.getCaseLog('["https://crh/build?id=bld-1"]', 'case-missing')).rejects.toThrow(/not found/i);
  });

  test('getCaseLog CRH 接口失败抛错', async () => {
    cpMock.crhRequest.mockResolvedValue({ status: 500, data: {} });
    await expect(mgr.getCaseLog('["https://crh/build?id=bld-1"]', 'case-1')).rejects.toThrow(/get_task_group_cases failed/i);
  });
});
