/**
 * experience-draft.v2 校验器测试
 */
const v = require('../../Service/dfx_platform/draft_v2_validate');

function baseDraft(over = {}) {
  return {
    schema_version: 'experience-draft.v2',
    experience_kind: 'simple',
    proposed_verdict: 'bug',
    match_conditions: [{ field: 'description', operator: 'contains', value: '磁盘时延' }],
    conclusion_rules: [{ condition_text: '写时延>1000ms', verdict: 'bug', description: '外置存储IO写时延过高' }],
    scope: { product_ids: ['hci'], platforms: [] },
    ...over
  };
}

describe('validateDraftV2', () => {
  it('合法草案通过', () => {
    const r = v.validateDraftV2(baseDraft());
    expect(r.ok).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it('schema_version 错误', () => {
    const r = v.validateDraftV2(baseDraft({ schema_version: 'v1' }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/schema_version/);
  });

  it('experience_kind 非法', () => {
    const r = v.validateDraftV2(baseDraft({ experience_kind: 'nope' }));
    expect(r.ok).toBe(false);
  });

  it('proposed_verdict 非法', () => {
    const r = v.validateDraftV2(baseDraft({ proposed_verdict: 'whatever' }));
    expect(r.ok).toBe(false);
  });

  it('operator 非白名单（拒绝 contains_or_semantic）', () => {
    const r = v.validateDraftV2(baseDraft({
      match_conditions: [{ field: 'description', operator: 'contains_or_semantic', value: 'x' }]
    }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/operator/);
  });

  it('match field 非白名单', () => {
    const r = v.validateDraftV2(baseDraft({
      match_conditions: [{ field: 'raw_thing', operator: 'equals', value: 'x' }]
    }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/field/);
  });

  it('conclusion_rules 多于一条报错', () => {
    const r = v.validateDraftV2(baseDraft({
      conclusion_rules: [{ verdict: 'bug' }, { verdict: 'bug' }]
    }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/仅允许一条/);
  });

  it('conclusion verdict 必须等于 proposed_verdict', () => {
    const r = v.validateDraftV2(baseDraft({
      conclusion_rules: [{ condition_text: 'x', verdict: 'not_bug', description: 'y' }]
    }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/必须等于/);
  });

  it('temporary 必须给 expire_time', () => {
    const r = v.validateDraftV2(baseDraft({ experience_kind: 'temporary' }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/expire_time/);
  });

  it('temporary 的 expire_time 必须含时区', () => {
    const bad = v.validateDraftV2(baseDraft({ experience_kind: 'temporary', expire_time: '2026-09-21' }));
    expect(bad.ok).toBe(false);
    const good = v.validateDraftV2(baseDraft({ experience_kind: 'temporary', expire_time: '2026-09-22T00:00:00+08:00' }));
    expect(good.ok).toBe(true);
  });

  it('scope 空数组 = 未知（warning，非 error）', () => {
    const r = v.validateDraftV2(baseDraft({ scope: { product_ids: [], platforms: [] } }));
    expect(r.ok).toBe(true);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it('scope 含 "*" 给 warning', () => {
    const r = v.validateDraftV2(baseDraft({ scope: { product_ids: ['*'] } }));
    expect(r.ok).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/\*/);
  });

  it('凭据键名报错', () => {
    const r = v.validateDraftV2(baseDraft({ password: '<REDACTED>' }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/凭据/);
  });

  it('eval 注入报错', () => {
    const r = v.validateDraftV2(baseDraft({ symptom: 'try eval(1)' }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/注入/);
  });

  it('非对象报错', () => {
    expect(v.validateDraftV2(null).ok).toBe(false);
    expect(v.validateDraftV2([]).ok).toBe(false);
    expect(v.validateDraftV2('x').ok).toBe(false);
  });

  it('displayVerdict 映射', () => {
    expect(v.displayVerdict('bug')).toBe('suspected_bug');
    expect(v.displayVerdict('not_bug')).toBe('known_non_bug');
  });
});
