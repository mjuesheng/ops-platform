/**
 * testclawReviewModel 单元测试（tc-review 子任务）。
 * 口径：对照旧 Web_UI/pages/testclaw-detail.js 与 tests/api/testclaw_user_submit.test.js
 * 的纯逻辑断言，覆盖右栏分组、草稿选择/提交、参数面板、用户提交、产物编辑与错误文案。
 */
import { describe, expect, it } from 'vitest';
import {
  TC_ARTIFACT_KIND_LABELS,
  TC_DISP_OPTIONS,
  TC_EXP_WEEK_OPTIONS,
  TC_REVIEW_CHECKBOX_ACTIONS,
  TC_USER_SUBMIT_KEYS,
  tcActionChips,
  tcActionGroupsForStage,
  tcActionMeta,
  tcActionNeedsParam,
  tcActionParamTitle,
  tcActionStateLabel,
  tcActiveActions,
  tcActiveReviewOf,
  tcApiFailText,
  tcApiReason,
  tcArtifactEditInitial,
  tcArtifactEditPatch,
  tcAssigneeRepo,
  tcBatchActions,
  tcBatchDecide,
  tcBuildUserSubmitNote,
  tcContinueChatUrl,
  tcCorrectionRecord,
  tcDefaultTargetDisp,
  tcDispOptions,
  tcDraftBodyHtml,
  tcDraftChangePoints,
  tcDraftContent,
  tcDraftMetaText,
  tcDraftOperation,
  tcDraftOperationLabel,
  tcDraftRepoName,
  tcDraftSelectState,
  tcDraftSourceLine,
  tcEvidenceText,
  tcExperienceUrl,
  tcFailedDrafts,
  tcGitlabConfigFrom,
  tcHasSpecialCheckModify,
  tcIsExpId,
  tcIsNoReviewPane,
  tcItemExperienceIds,
  tcMergeCorrectionRows,
  tcMergeReviewRows,
  tcNoReviewHint,
  tcNoReviewTitle,
  tcPanelPlan,
  tcParamConfirm,
  tcParamShowDisp,
  tcParseLabels,
  tcQueuedDrafts,
  tcQueuedGroupId,
  tcRepoChangeAssignee,
  tcRepoShortName,
  tcRescindInfo,
  tcReviewActDecide,
  tcReviewStageOf,
  tcSessionView,
  tcSideBranch,
  tcTextExpIds,
  tcUserSubmitDecide,
  tcUserSubmitDefault,
  tcUserSubmitOutcome,
  tcValidateUserSubmit,
  type TcGitlabConfig,
} from './testclawReviewModel';
import type { TcRec } from './testclawDetailModel';

const catalog: TcRec = {
  actions: [
    { key: 'submit_issue', label: '直接提交 issue', group: 'issue' },
    { key: 'submit_exp', label: '直接提交经验', group: 'experience' },
    { key: 'diagnose', label: '让AI重新诊断', group: 'diagnose', need: 'note', hint: '说明' },
    { key: 'close_ignore', label: '直接关闭', group: 'other' },
    { key: 'submit_user_issue', label: '按我说的提 issue', group: 'other' },
    { key: 'submit_user_exp', label: '按我说的提经验', group: 'other' },
    { key: 'revise_then_submit_issue', label: '修改后提交 issue', group: 'issue', need: 'note', optionalTarget: true },
  ],
  stageActions: {
    review_pending_diagnosed: [
      'submit_issue', 'submit_exp', 'diagnose', 'close_ignore',
      'submit_user_issue', 'submit_user_exp',
    ],
    supplement: ['diagnose'],
    queued: [],
  },
  correctableVerdicts: ['suspected_bug'],
  reviewVerdict: 'pending',
};

function itemWith(over: TcRec): TcRec {
  return {
    id: 7,
    source: '巡检',
    verdict: 'pending',
    disposition: 'product_issue',
    item: { id: 77, stage: 'review_pending_diagnosed', process_state: 'pending', diagnose_state: 'settled', actions: [], diagnose_summary: null },
    artifacts: [],
    ...over,
  };
}

function artIssue(over: TcRec = {}): TcRec {
  return {
    id: 101,
    kind: 'issue',
    status: 'proposed',
    payload: { title: '标题', body_md: '第一段\n\n第二段', labels: ['bug', 'p0'] },
    ...over,
  };
}

function artExp(over: TcRec = {}): TcRec {
  return {
    id: 102,
    kind: 'experience',
    status: 'proposed',
    payload: {
      title: '经验标题',
      body_md: '正文',
      operation: 'update',
      change_points: ['改点1', ' 改点2 '],
      target_experience_id: 'abcd1234',
      applicable_scenario: '日常巡检',
      trigger_condition: '出现告警',
    },
    ...over,
  };
}

const gitlab: TcGitlabConfig = {
  defaultProject: 'https://gitlab.example.com/52253/dfx-issues',
  defaultLabels: ['testclaw', 'auto'],
  repos: [
    { project: 'https://gitlab.example.com/52253/dfx-issues', name: 'DFX Issues', defaultAssignee: '肖延峰27952' },
    { project: 'https://gitlab.example.com/52253/other', name: 'Other', defaultAssignee: '' },
  ],
};

describe('接口错误文案 tcApiReason / tcApiFailText', () => {
  it('取 detail 字符串作为原因', () => {
    expect(tcApiReason({ detail: ' 原因A ' })).toBe('原因A');
  });
  it('detail 为对象时按 message/error/detail 顺序取', () => {
    expect(tcApiReason({ detail: { error: '原因B' } })).toBe('原因B');
    expect(tcApiReason({ detail: { message: '原因C', error: 'x' } })).toBe('原因C');
  });
  it('回退到 message 或 error', () => {
    expect(tcApiReason({ error: ' 出错了 ' })).toBe('出错了');
    expect(tcApiReason(null)).toBe('');
  });
  it('摘要与原因不同时拼接', () => {
    expect(tcApiFailText({ message: '提交失败', detail: '权限不足' }, '兜底')).toBe('提交失败：权限不足');
  });
  it('摘要与原因相同时不重复', () => {
    expect(tcApiFailText({ message: '提交失败', detail: '提交失败' }, '兜底')).toBe('提交失败');
  });
  it('无 message 时取 fallback', () => {
    expect(tcApiFailText({}, '提交失败（500）')).toBe('提交失败（500）');
  });
});

describe('右栏阶段与分支（旧 tcRenderDispSide）', () => {
  it('closed 阶段优先于其它分支', () => {
    expect(tcSideBranch(itemWith({ item: { stage: 'closed' } }))).toBe('closed');
  });
  it('ai_processing 与 queued 分支', () => {
    expect(tcSideBranch(itemWith({ item: { stage: 'ai_processing' } }))).toBe('ai_processing');
    expect(tcSideBranch(itemWith({ item: { stage: 'queued' } }))).toBe('queued');
  });
  it('reject_fixing 分支', () => {
    expect(tcSideBranch(itemWith({ item: { stage: 'reject_fixing' } }))).toBe('reject_fixing');
  });
  it('无需处理组走 no_review 分支', () => {
    expect(tcSideBranch(itemWith({
      item: { stage: 'no_review', process_state: 'none_needed' },
      disposition: null,
    }))).toBe('no_review');
  });
  it('有草稿时即使 process_state=none_needed 也不按无需处理', () => {
    expect(tcIsNoReviewPane(itemWith({
      item: { stage: 'no_review', process_state: 'none_needed' },
      artifacts: [artIssue()],
    }))).toBe(false);
  });
  it('失败草稿同样阻止无需处理面板', () => {
    expect(tcIsNoReviewPane(itemWith({
      item: { stage: 'no_review', process_state: 'none_needed' },
      artifacts: [artIssue({ status: 'failed' })],
    }))).toBe(false);
  });
  it('无 disposition 时走 undiagnosed 分支', () => {
    expect(tcSideBranch(itemWith({ disposition: null }))).toBe('undiagnosed');
  });
  it('有 disposition 走 disposition 分支', () => {
    expect(tcSideBranch(itemWith({}))).toBe('disposition');
  });
  it('阶段兜底：item.stage 缺失按 diagnose_state 估', () => {
    expect(tcReviewStageOf({ item: { diagnose_state: 'settled' } })).toBe('review_pending_diagnosed');
    expect(tcReviewStageOf({ item: { diagnose_state: 'none' } })).toBe('review_pending_undiagnosed');
    expect(tcReviewStageOf({ item: { stage: 'supplement', diagnose_state: 'settled' } })).toBe('supplement');
  });
});

describe('无需处理组标题与说明', () => {
  it('三种判定各自标题', () => {
    expect(tcNoReviewTitle('manual_processing')).toBe('待人工处理');
    expect(tcNoReviewTitle('known_non_bug')).toBe('已知非问题');
    expect(tcNoReviewTitle('known_bug')).toBe('已知问题');
    expect(tcNoReviewTitle('pending')).toBe('无需处理');
  });
  it('人工处理说明包含判定标签', () => {
    expect(tcNoReviewHint('manual_processing', '待人工处理')).toContain('需要人工处理（待人工处理）');
  });
  it('经验库结论说明包含判定标签', () => {
    expect(tcNoReviewHint('known_non_bug', '已知非BUG')).toContain('经验库已给出结论（已知非BUG）');
  });
});

describe('动作分组与面板计划（旧 tcFillReviewActionPanel）', () => {
  const stageKeys = ['submit_issue', 'submit_exp', 'diagnose', 'close_ignore', 'submit_user_issue', 'submit_user_exp'];

  it('按 group 分成 issue/experience/diagnose/other/userSubmit', () => {
    const g = tcActionGroupsForStage(stageKeys, catalog);
    expect(g.issue).toEqual(['submit_issue']);
    expect(g.experience).toEqual(['submit_exp']);
    expect(g.diagnose).toEqual(['diagnose']);
    expect(g.other).toEqual(['close_ignore']);
    expect(g.userSubmit).toEqual(['submit_user_issue', 'submit_user_exp']);
  });

  it('未知动作被跳过，不进入任何组', () => {
    const g = tcActionGroupsForStage(['nope', 'diagnose'], catalog);
    expect(g.diagnose).toEqual(['diagnose']);
    expect(g.other).toEqual([]);
  });

  it('只有 issue 草稿时只渲染 issue 卡且默认勾选', () => {
    const plan = tcPanelPlan(itemWith({ artifacts: [artIssue(), artExp({ status: 'published' })] }), catalog);
    expect(plan.panes.map(p => p.kind)).toEqual(['issue']);
    expect(plan.autoCheck).toBe(true);
    expect(plan.both).toBe(false);
  });

  it('两种草稿并存时都不默认勾选', () => {
    const plan = tcPanelPlan(itemWith({ artifacts: [artIssue(), artExp()] }), catalog);
    expect(plan.panes.map(p => p.kind)).toEqual(['issue', 'experience']);
    expect(plan.autoCheck).toBe(false);
    expect(plan.both).toBe(true);
  });

  it('approved_pending 阶段只有经验动作但没草稿时不画空卡', () => {
    const cat: TcRec = {
      ...catalog,
      stageActions: { approve_pending: ['submit_issue', 'submit_exp'] },
    };
    const plan = tcPanelPlan(itemWith({
      item: { stage: 'approve_pending', process_state: 'pending', diagnose_state: 'settled' },
      artifacts: [artIssue()],
    }), cat);
    expect(plan.panes.map(p => p.kind)).toEqual(['issue']);
  });

  it('同种多份 proposed 草稿取 id 最大的一份', () => {
    const plan = tcPanelPlan(itemWith({ artifacts: [artIssue({ id: 5 }), artIssue({ id: 9 })] }), catalog);
    expect(plan.panes[0].art.id).toBe(9);
  });

  it('没有草稿时 hasFailed 反映失败草稿', () => {
    const plan = tcPanelPlan(itemWith({ artifacts: [artIssue({ status: 'failed' })] }), catalog);
    expect(plan.panes).toEqual([]);
    expect(plan.hasFailed).toBe(true);
  });

  it('lowerKeys 为 other + diagnose 顺序', () => {
    const plan = tcPanelPlan(itemWith({ artifacts: [] }), catalog);
    expect(plan.lowerKeys).toEqual(['close_ignore', 'diagnose']);
    expect(plan.hasLower).toBe(true);
    expect(plan.userSubmit).toBe(true);
  });

  it('专项检查来源给出「修改专项检查」入口', () => {
    expect(tcHasSpecialCheckModify(itemWith({ source: '专项检查' }))).toBe(true);
    expect(tcHasSpecialCheckModify(itemWith({ source: '巡检' }))).toBe(false);
  });

  it('queued 阶段没有可选动作，面板为空', () => {
    const plan = tcPanelPlan(itemWith({ item: { stage: 'queued' } }), catalog);
    expect(plan.keys).toEqual([]);
    expect(plan.panes).toEqual([]);
    expect(plan.hasLower).toBe(false);
  });

  it('取动作元信息与是否需参数', () => {
    expect(tcActionMeta('diagnose', catalog).label).toBe('让AI重新诊断');
    expect(tcActionMeta('nope', catalog)).toEqual({});
    expect(tcActionNeedsParam(tcActionMeta('diagnose', catalog))).toBe(true);
    expect(tcActionNeedsParam(tcActionMeta('submit_issue', catalog))).toBe(false);
    expect(tcActionNeedsParam({ optionalTarget: true })).toBe(true);
    expect(tcActionParamTitle('让AI重新诊断', 'diagnose')).toBe('让AI重新诊断：补一个信息');
    expect(tcActionParamTitle('', 'x')).toBe('x：补一个信息');
  });
});

describe('参数面板（旧 tcPickActionParam / tcConfirmParam）', () => {
  it('方向默认值：必填方向默认产品问题，其余不限', () => {
    expect(tcDefaultTargetDisp('disposition')).toBe('product_issue');
    expect(tcDefaultTargetDisp('note')).toBeNull();
    expect(tcDefaultTargetDisp(undefined)).toBeNull();
  });
  it('是否显示方向分段', () => {
    expect(tcParamShowDisp({ need: 'disposition' })).toBe(true);
    expect(tcParamShowDisp({ optionalTarget: true })).toBe(true);
    expect(tcParamShowDisp({ need: 'note' })).toBe(false);
  });
  it('选填方向多一个「不限方向」且排第一', () => {
    expect(tcDispOptions(true).map(o => o.value)).toEqual(['', 'product_issue', 'non_product_issue', 'undetermined']);
    expect(tcDispOptions(false)).toEqual(TC_DISP_OPTIONS);
  });
  it('无方向框时说明必填', () => {
    const r = tcParamConfirm(false, '   ', null, false);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('这个动作需要写清要改什么');
  });
  it('有方向框时说明可空，方向默认不选时传 null', () => {
    const r = tcParamConfirm(true, '', null, false);
    expect(r.ok).toBe(true);
    expect(r.result).toEqual({ note: null, review_before_submit: false, target_disposition: null });
  });
  it('确认输出带复核勾选与方向', () => {
    const r = tcParamConfirm(true, '  原因 ', 'undetermined', true);
    expect(r.result).toEqual({ note: '原因', review_before_submit: true, target_disposition: 'undetermined' });
  });
  it('无方向框时忽略方向值', () => {
    const r = tcParamConfirm(false, '说明', 'product_issue', false);
    expect(r.result?.target_disposition).toBeNull();
  });
});

describe('裁决载荷与批量映射', () => {
  it('diagnose 动作反推为 rejected', () => {
    const p = tcReviewActDecide('diagnose', 'review_pending_diagnosed', {
      note: '重查', review_before_submit: false, target_disposition: 'product_issue',
    });
    expect(p.status).toBe('rejected');
    expect(p.action.action).toEqual(['diagnose']);
    expect(p.action.target_disposition).toBe('product_issue');
  });
  it('非诊断动作反推为 approved 且无参数时字段为 null/false', () => {
    const p = tcReviewActDecide('submit_issue', 'approve_pending', null);
    expect(p.status).toBe('approved');
    expect(p.note).toBeNull();
    expect(p.action.note).toBeNull();
    expect(p.action.target_disposition).toBeNull();
    expect(p.action.review_before_submit).toBe(false);
  });
  it('stage 为空时不带 stage 字段', () => {
    const p = tcReviewActDecide('close_ignore', '', null);
    expect(p.stage).toBeUndefined();
    expect(JSON.stringify(p)).not.toContain('"stage"');
  });
  it('批量映射 submit/revise 两种模式', () => {
    expect(tcBatchActions('submit', ['issue', 'experience'])).toEqual(['submit_issue', 'submit_exp']);
    expect(tcBatchActions('revise', ['experience', 'issue'])).toEqual(['revise_then_submit_exp', 'revise_then_submit_issue']);
    expect(tcBatchActions('submit', ['bad'])).toEqual([]);
  });
  it('批量裁决组合动作一次下发，approved', () => {
    const p = tcBatchDecide('revise', ['issue', 'experience'], 'approve_pending', '补复现步骤', true);
    expect(p.status).toBe('approved');
    expect(p.action.action).toEqual(['revise_then_submit_issue', 'revise_then_submit_exp']);
    expect(p.note).toBe('补复现步骤');
    expect(p.action.review_before_submit).toBe(true);
    expect(p.stage).toBe('approve_pending');
  });
  it('空勾选时批量载荷动作为空', () => {
    const p = tcBatchDecide('submit', [], 'approve_pending', null, false);
    expect(p.action.action).toEqual([]);
    expect(p.status).toBe('approved');
  });
  it('复核勾选动作名单', () => {
    expect(TC_REVIEW_CHECKBOX_ACTIONS).toEqual(['revise_then_submit_issue', 'revise_then_submit_exp']);
    expect(TC_USER_SUBMIT_KEYS).toEqual(['submit_user_issue', 'submit_user_exp']);
  });
});

describe('草稿展示（旧 tcDraftBodyHtml / 操作徽标 / 修改点 / 元信息）', () => {
  it('正文按空行分段，标题原样', () => {
    expect(tcDraftContent(artIssue())).toEqual({ title: '标题', paras: ['第一段', '第二段'] });
  });
  it('无正文时渲染占位', () => {
    const html = tcDraftBodyHtml(artIssue({ payload: { title: 'T', body_md: '' } }));
    expect(html).toContain('（无正文）');
  });
  it('草稿正文转义 HTML', () => {
    const html = tcDraftBodyHtml(artIssue({ payload: { title: '<b>', body_md: '<script>' } }));
    expect(html).toContain('&lt;b&gt;');
    expect(html).not.toContain('<script>');
  });
  it('经验草稿只有显式 update 才算修改', () => {
    expect(tcDraftOperation(artExp())).toBe('update');
    expect(tcDraftOperation(artExp({ payload: { operation: 'create' } }))).toBe('create');
    expect(tcDraftOperation(artExp({ payload: {} }))).toBe('create');
    expect(tcDraftOperation(artIssue({ payload: { operation: 'update' } }))).toBe('create');
  });
  it('issue 草稿无操作徽标，经验草稿给出新增/修改', () => {
    expect(tcDraftOperationLabel(artIssue())).toBe('');
    expect(tcDraftOperationLabel(artExp())).toBe('修改');
    expect(tcDraftOperationLabel(artExp({ payload: {} }))).toBe('新增');
  });
  it('修改点带目标经验且过滤空白', () => {
    expect(tcDraftChangePoints(artExp())).toEqual({
      show: true, title: '修改点（目标经验 abcd1234）', points: ['改点1', '改点2'], missing: false,
    });
  });
  it('修改草稿缺修改点时给出 missing', () => {
    const r = tcDraftChangePoints(artExp({ payload: { operation: 'update', target_experience_id: '' } }));
    expect(r.show).toBe(true);
    expect(r.missing).toBe(true);
    expect(r.title).toBe('修改点');
  });
  it('issue 与新增草稿不显示修改点', () => {
    expect(tcDraftChangePoints(artIssue()).show).toBe(false);
    expect(tcDraftChangePoints(artExp({ payload: { operation: 'create' } })).show).toBe(false);
  });
  it('仓库短名取末两段或对象名', () => {
    expect(tcRepoShortName('52253/dfx-issues')).toBe('52253/dfx-issues');
    expect(tcRepoShortName('https://gitlab.example.com/52253/dfx-issues/')).toBe('52253/dfx-issues');
    expect(tcRepoShortName({ name: 'DFX' })).toBe('DFX');
    expect(tcRepoShortName({ project: 'https://x/52253/dfx-issues' })).toBe('52253/dfx-issues');
    expect(tcRepoShortName('')).toBe('');
  });
  it('草稿 repo 名兼容字符串与对象', () => {
    expect(tcDraftRepoName({ repo: { project: 'a/b' } })).toBe('a/b');
    expect(tcDraftRepoName({ repo: 'a/b' })).toBe('a/b');
    expect(tcDraftRepoName(null)).toBe('');
  });
  it('issue 元信息拼标签/仓库/指派人', () => {
    expect(tcDraftMetaText(artIssue({
      payload: { labels: ['bug'], repo: { project: 'https://x/52253/dfx-issues' }, assignee_override: '张三' },
    }))).toBe('标签：bug · 仓库：52253/dfx-issues · 指派人：张三');
  });
  it('issue 未指定 override 时显示默认指派人', () => {
    expect(tcDraftMetaText(artIssue({
      payload: { labels: [], repo: '52253/dfx-issues' }, assignee: '李四',
    }))).toBe('仓库：52253/dfx-issues · 指派人：李四（默认）');
  });
  it('issue 无任何字段时给兜底文案', () => {
    expect(tcDraftMetaText(artIssue({ payload: {} }))).toBe('未指定标签/仓库');
  });
  it('经验元信息拼适用/触发', () => {
    expect(tcDraftMetaText(artExp())).toBe('适用：日常巡检 · 触发：出现告警');
    expect(tcDraftMetaText(artExp({ payload: {} }))).toBe('经验草稿');
  });
  it('草稿来源行包含巡检号、异常号与摘要', () => {
    const line = tcDraftSourceLine({ id: 3, source: '巡检', description: '节点磁盘满' }, 9001);
    expect(line).toContain('巡检 #9001');
    expect(line).toContain('异常 #3');
    expect(line).toContain('节点磁盘满');
  });
  it('无巡检号时来源兜底为本巡检', () => {
    expect(tcDraftSourceLine({ id: 3 }, '')).toBe('来源：异常 #3');
    expect(tcDraftSourceLine(null, '7')).toBe('来源：巡检 #7');
  });
  it('产物种类中文名与旧一致', () => {
    expect(TC_ARTIFACT_KIND_LABELS).toEqual({ issue: 'issue 草稿', experience: '经验草稿' });
  });
});

describe('草稿勾选与分批（旧 tcUpdateBatchHint / tcDraftSelectAll）', () => {
  it('未勾选时批量按钮禁用并给提示', () => {
    const s = tcDraftSelectState(['issue', 'experience'], []);
    expect(s.disabled).toBe(true);
    expect(s.hint).toBe('勾选上面的草稿后，这里的按钮才会生效');
    expect(s.allChecked).toBe(false);
  });
  it('全部勾选时全选框选中并列出将处理种类', () => {
    const s = tcDraftSelectState(['issue', 'experience'], ['issue', 'experience']);
    expect(s.allChecked).toBe(true);
    expect(s.hint).toBe('将处理：issue 草稿 + 经验草稿');
    expect(s.any).toBe(true);
  });
  it('部分勾选时全选框不选中', () => {
    const s = tcDraftSelectState(['issue', 'experience'], ['issue']);
    expect(s.allChecked).toBe(false);
    expect(s.disabled).toBe(false);
    expect(s.hint).toBe('将处理：issue 草稿');
  });
  it('没有草稿时全选框不选中', () => {
    expect(tcDraftSelectState([], []).allChecked).toBe(false);
  });
});

describe('按我说的提交（旧 tcOpenUserSubmit / tcUserSubmitConfirm）', () => {
  it('默认值：不勾选、临时经验否、2 周、仅当前环境', () => {
    const d = tcUserSubmitDefault([{ project: 'p/a', name: 'A', defaultAssignee: '张三' }]);
    expect(d.expOn).toBe(false);
    expect(d.issueOn).toBe(false);
    expect(d.expTemp).toBe(false);
    expect(d.weeks).toBe('2');
    expect(d.expEnv).toBe(true);
    expect(d.issueRepo).toBe('p/a');
    expect(d.issueAssignee).toBe('张三');
    expect(TC_EXP_WEEK_OPTIONS).toEqual([1, 2, 3, 4, 6, 8, 12]);
  });
  it('未选任何一类时报错', () => {
    expect(tcValidateUserSubmit(tcUserSubmitDefault()).error).toBe('至少选择"提交经验"或"提交 issue"其中之一');
  });
  it('勾选经验未填说明报错', () => {
    const s = { ...tcUserSubmitDefault(), expOn: true };
    expect(tcValidateUserSubmit(s).error).toBe('请填写经验说明');
  });
  it('勾选 issue 未填说明报错', () => {
    const s = { ...tcUserSubmitDefault(), issueOn: true };
    expect(tcValidateUserSubmit(s).error).toBe('请填写 issue 说明');
  });
  it('勾选 issue 未选仓库报错', () => {
    const s = { ...tcUserSubmitDefault(), issueOn: true, issueDesc: '说明' };
    expect(tcValidateUserSubmit(s).error).toBe('请选择 issue 仓库');
  });
  it('两类都填好校验通过', () => {
    const s = {
      ...tcUserSubmitDefault([{ project: 'p/a', name: 'A', defaultAssignee: '' }]),
      expOn: true, issueOn: true, expDesc: '经验', issueDesc: 'issue',
    };
    expect(tcValidateUserSubmit(s).ok).toBe(true);
  });
  it('说明必填只按空白判断', () => {
    const s = { ...tcUserSubmitDefault(), expOn: true, expDesc: '   ' };
    expect(tcValidateUserSubmit(s).ok).toBe(false);
  });
  it('组合提交：动作顺序 issue → 经验，提示词含仓库/指派人/有效期/范围', () => {
    const s = {
      ...tcUserSubmitDefault([{ project: '52253/dfx-issues', name: 'X', defaultAssignee: '张三' }]),
      expOn: true, issueOn: true, expTemp: true, weeks: '4', expEnv: false,
      expDesc: '现象原因', issueDesc: '复现步骤', issueRepo: '52253/dfx-issues', issueAssignee: '李四',
    };
    expect(tcValidateUserSubmit(s).ok).toBe(true);
    const out = tcUserSubmitDecide(s, 'approve_pending');
    expect(out.actions).toEqual(['submit_user_issue', 'submit_user_exp']);
    expect(out.payload.status).toBe('approved');
    expect(out.payload.stage).toBe('approve_pending');
    expect(out.payload.action.review_before_submit).toBe(false);
    expect(out.note).toContain('【审核人指定内容·直接提交】');
    expect(out.note).toContain('仓库：52253/dfx-issues');
    expect(out.note).toContain('指派人：李四');
    expect(out.note).toContain('临时经验：是（有效期 4 周）');
    expect(out.note).toContain('适用范围：不限环境');
    expect(out.note).toContain('[issue]');
    expect(out.note).toContain('[经验]');
  });
  it('只提 issue 时不出现经验段；未填指派人用默认文案', () => {
    const s = {
      ...tcUserSubmitDefault(), issueOn: true, issueDesc: ' 说明 ', issueRepo: 'p/r', issueAssignee: ' ',
    };
    const note = tcBuildUserSubmitNote(s);
    expect(note).toContain('指派人：未指定（使用仓库默认指派人）');
    expect(note).not.toContain('[经验]');
    expect(tcUserSubmitDecide(s, '').payload.stage).toBeUndefined();
  });
  it('只有经验时默认 2 周且适用范围默认仅当前相关环境', () => {
    const s = { ...tcUserSubmitDefault(), expOn: true, expDesc: 'e' };
    const note = tcBuildUserSubmitNote(s);
    expect(note).toContain('临时经验：否');
    expect(note).toContain('适用范围：仅当前相关环境');
    expect(note).not.toContain('[issue]');
  });
  it('成功关弹窗、失败恢复按钮', () => {
    expect(tcUserSubmitOutcome(true)).toBe('close');
    expect(tcUserSubmitOutcome(false)).toBe('restore');
  });
  it('切仓库带入默认指派人：空值或自动态才覆盖', () => {
    expect(tcRepoChangeAssignee('', false, '张三')).toEqual({ value: '张三', auto: true });
    expect(tcRepoChangeAssignee('旧值', true, '张三')).toEqual({ value: '张三', auto: true });
    expect(tcRepoChangeAssignee('手填', false, '张三')).toEqual({ value: '手填', auto: false });
    expect(tcRepoChangeAssignee('手填', true, '')).toEqual({ value: '', auto: true });
  });
});

describe('产物编辑（旧 tcBeginEditArtifact / tcSaveArtifactEdit）', () => {
  it('GitLab 配置归一化', () => {
    const c = tcGitlabConfigFrom({
      issue_repos: [{ project: 'p/a', name: 'A', default_assignee: '张三' }],
      default_gitlab: { project: 'p/a', labels: ['bug'] },
    });
    expect(c).toEqual({
      repos: [{ project: 'p/a', name: 'A', defaultAssignee: '张三' }],
      defaultProject: 'p/a',
      defaultLabels: ['bug'],
    });
  });
  it('GitLab 配置缺字段时安全回退', () => {
    expect(tcGitlabConfigFrom(null)).toEqual({ repos: [], defaultProject: '', defaultLabels: [] });
  });
  it('issue 草稿编辑初值：默认标签提示、仓库匹配、默认指派人', () => {
    const f = tcArtifactEditInitial(artIssue({
      payload: {
        title: 'T', body_md: 'B', labels: ['a', 'b'],
        repo: { project: '52253/dfx-issues' },
      },
    }), gitlab);
    expect(f.isIssue).toBe(true);
    expect(f.title).toBe('T');
    expect(f.bodyMd).toBe('B');
    expect(f.labelsText).toBe('a, b');
    expect(f.labelsPlaceholder).toBe('用逗号分隔，例如：testclaw, auto');
    expect(f.repo).toBe('https://gitlab.example.com/52253/dfx-issues');
    expect(f.defaultRepo).toBe('https://gitlab.example.com/52253/dfx-issues');
    expect(f.defaultRepoAssignee).toBe('肖延峰27952');
    expect(f.defaultAssignee).toBe('肖延峰27952');
    expect(f.assigneePlaceholder).toBe('搜索姓名或工号；留空用仓库默认：肖延峰27952');
    expect(f.assigneeHint).toBe('默认指派人：肖延峰27952（留空时使用）');
    expect(f.options[0].value).toBe('');
    expect(f.options[0].label).toBe('默认仓库（https://gitlab.example.com/52253/dfx-issues）');
    expect(f.options[0].assignee).toBe('肖延峰27952');
  });
  it('草稿 repo 为短名 group/name 也能匹配配置里的完整 URL', () => {
    const f = tcArtifactEditInitial(artIssue({ payload: { repo: 'https://git.example.com/52253/dfx-issues' } }), gitlab);
    expect(f.repo).toBe('https://gitlab.example.com/52253/dfx-issues');
    expect(f.defaultAssignee).toBe('肖延峰27952');
  });
  it('草稿 repo 不在白名单时保留并标注', () => {
    const f = tcArtifactEditInitial(artIssue({ payload: { repo: '52253/unknown' } }), gitlab);
    expect(f.repo).toBe('52253/unknown');
    expect(f.options.map(o => o.value)).toContain('52253/unknown');
    expect(f.options.find(o => o.value === '52253/unknown')?.label)
      .toBe('52253/unknown（不在白名单，提交会被拒）');
  });
  it('草稿没写 repo 时按默认仓库算预选与指派人', () => {
    const f = tcArtifactEditInitial(artIssue({ payload: { repo: '' } }), gitlab);
    expect(f.repo).toBe('https://gitlab.example.com/52253/dfx-issues');
    expect(f.defaultAssignee).toBe('肖延峰27952');
    expect(f.assigneePlaceholder).toContain('留空用仓库默认：肖延峰27952');
  });
  it('无默认仓库且无默认指派人时的文案', () => {
    const f = tcArtifactEditInitial(artIssue(), { repos: [], defaultProject: '', defaultLabels: [] });
    expect(f.labelsPlaceholder).toBe('用逗号分隔');
    expect(f.assigneePlaceholder).toBe('搜索姓名或工号；留空不指派');
    expect(f.assigneeHint).toBe('这个仓库没有默认指派人（留空则不指派）');
    expect(f.options[0].label).toBe('默认仓库');
  });
  it('经验草稿表单不带 issue 字段', () => {
    const f = tcArtifactEditInitial(artExp(), gitlab);
    expect(f.isIssue).toBe(false);
    expect(f.options).toEqual([]);
    expect(f.labelsText).toBe('');
  });
  it('编辑值沿用 assignee_override', () => {
    const f = tcArtifactEditInitial(artIssue({ payload: { assignee_override: '王五' } }), gitlab);
    expect(f.assignee).toBe('王五');
  });
  it('PATCH 载荷：标题去空白、正文原样、标签解析逗号中文逗号', () => {
    const form = tcArtifactEditInitial(artIssue({ payload: {} }), gitlab);
    form.title = '  T  ';
    form.bodyMd = 'B\n';
    form.labelsText = 'bug, p0，测试';
    form.repo = 'p/a';
    form.assignee = ' 张三 ';
    const r = tcArtifactEditPatch(form);
    expect(r.ok).toBe(true);
    expect(r.patch).toEqual({
      title: 'T', body_md: 'B\n', labels: ['bug', 'p0', '测试'], repo: 'p/a', assignee_override: '张三',
    });
  });
  it('经验草稿 PATCH 只带标题和正文', () => {
    const form = tcArtifactEditInitial(artExp({ payload: {} }), gitlab);
    form.title = 'T';
    form.bodyMd = 'B';
    const r = tcArtifactEditPatch(form);
    expect(r.patch).toEqual({ title: 'T', body_md: 'B' });
  });
  it('标题与正文都空时拒绝保存', () => {
    const form = tcArtifactEditInitial(artIssue({ payload: { title: '  ', body_md: '  \n' } }), gitlab);
    const r = tcArtifactEditPatch(form);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('标题和正文不能都为空');
  });
  it('只有标题或只有正文可以保存', () => {
    const form = tcArtifactEditInitial(artIssue({ payload: { title: '', body_md: 'x' } }), gitlab);
    expect(tcArtifactEditPatch(form).ok).toBe(true);
  });
  it('标签解析过滤空白', () => {
    expect(tcParseLabels(' a , ,b，c ')).toEqual(['a', 'b', 'c']);
    expect(tcParseLabels('')).toEqual([]);
  });
  it('指派人搜索仓库：下拉值优先，空值回退默认仓库', () => {
    expect(tcAssigneeRepo('p/a', 'p/default')).toBe('p/a');
    expect(tcAssigneeRepo('  ', 'p/default')).toBe('p/default');
    expect(tcAssigneeRepo('', '')).toBe('');
  });
});

describe('撤回、草稿列表与会话视图', () => {
  it('过滤已撤销动作', () => {
    const item = itemWith({
      item: { actions: [{ action: 'diagnose', state: 'queued' }, { action: 'close_ignore', state: 'cancelled' }] },
    });
    expect(tcActiveActions(item).length).toBe(1);
  });
  it('running 优先于 queued 显示等回执', () => {
    const item = itemWith({
      item: {
        actions: [
          { action: 'diagnose', state: 'running' },
          { action: 'submit_issue', state: 'queued', group_id: 'g1' },
        ],
      },
    });
    const r = tcRescindInfo(item, catalog);
    expect(r.kind).toBe('running');
    expect(r.runningLabels).toEqual(['让AI重新诊断']);
  });
  it('queued 给出组 id 与动作名', () => {
    const item = itemWith({
      item: {
        actions: [
          { action: 'submit_issue', state: 'queued', group_id: 'g1' },
          { action: 'submit_exp', state: 'queued', group_id: 'g1' },
        ],
      },
    });
    const r = tcRescindInfo(item, catalog);
    expect(r.kind).toBe('queued');
    expect(r.queuedLabels).toEqual(['直接提交 issue', '直接提交经验']);
    expect(r.groupId).toBe('g1');
    expect(tcQueuedGroupId(item)).toBe('g1');
  });
  it('queued 多组时 groupId 为 null（撤回全部待执行）', () => {
    const item = itemWith({
      item: {
        actions: [
          { action: 'submit_issue', state: 'queued', group_id: 'g1' },
          { action: 'diagnose', state: 'queued', group_id: 'g2' },
        ],
      },
    });
    expect(tcRescindInfo(item, catalog).groupId).toBeNull();
    expect(tcQueuedGroupId(item)).toBeNull();
  });
  it('无 queued/running 时 kind=none', () => {
    expect(tcRescindInfo(itemWith({}), catalog)).toEqual({
      kind: 'none', runningLabels: [], queuedLabels: [], groups: [], groupId: null,
    });
  });
  it('动作 chips 映射中文名与状态', () => {
    const item = itemWith({
      item: { actions: [{ action: 'diagnose', state: 'failed' }] },
    });
    expect(tcActionChips(item, catalog)).toEqual([
      { key: 'diagnose', label: '让AI重新诊断', state: 'failed' },
    ]);
  });
  it('待提交草稿按 id 倒序，失败草稿单独取且倒序', () => {
    const item = itemWith({
      artifacts: [
        artIssue({ id: 1 }), artIssue({ id: 3 }),
        artIssue({ id: 2, status: 'failed' }), artIssue({ id: 4, status: 'published' }),
      ],
    });
    expect(tcQueuedDrafts(item).map(a => a.id)).toEqual([3, 1]);
    expect(tcFailedDrafts(item).map(a => a.id)).toEqual([2]);
  });
  it('会话复用视图带 threadId', () => {
    expect(tcSessionView({ reused: true, threadId: 't-1' })).toEqual({ kind: 'reused', threadId: 't-1' });
  });
  it('没有原会话时复用视图为 none', () => {
    expect(tcSessionView({ reused: false })).toEqual({ kind: 'none' });
    expect(tcSessionView(null)).toEqual({ kind: 'none' });
  });
  it('状态标签兜底原值', () => {
    expect(tcActionStateLabel('failed', { failed: '执行失败' })).toBe('执行失败');
    expect(tcActionStateLabel('weird', { failed: '执行失败' })).toBe('weird');
  });
  it('动作回执 evidence 文本：字符串原样，对象 JSON', () => {
    expect(tcEvidenceText('证据')).toBe('证据');
    expect(tcEvidenceText({ a: 1 })).toBe('{"a":1}');
  });
});

describe('审核/纠正记录归并与经验 ID', () => {
  it('审核行跳过 superseded，同异常取最后一条有效记录', () => {
    const map = tcMergeReviewRows([
      { id: 1, anomaly_id: 7, status: 'approved' },
      { id: 2, anomaly_id: 7, status: 'superseded' },
      { id: 3, anomaly_id: 7, status: 'pending' },
      { id: 4, anomaly_id: 8, status: 'superseded' },
    ]);
    expect(Object.keys(map)).toEqual(['7']);
    expect(map['7'].id).toBe(3);
  });
  it('纠正行按 anomaly_id 取最新（先到先得）', () => {
    const map = tcMergeCorrectionRows([
      { id: 9, anomaly_id: 7, status: 'resolved' },
      { id: 8, anomaly_id: 7, status: 'dismissed' },
      { id: 7, anomaly_id: 8, status: 'pending' },
    ]);
    expect(map['7'].id).toBe(9);
    expect(map['8'].id).toBe(7);
  });
  it('查询单条有效审核与纠正记录', () => {
    expect(tcActiveReviewOf(7, { 7: { id: 1, status: 'superseded' } })).toBeNull();
    expect(tcActiveReviewOf(7, { 7: [{ id: 1, status: 'approved' }] })?.id).toBe(1);
    expect(tcCorrectionRecord(7, { 7: { id: 2 } })?.id).toBe(2);
    expect(tcCorrectionRecord(9, {})).toBeNull();
  });
  it('经验 ID 识别只认 8 位 hex', () => {
    expect(tcIsExpId('ABCDEF12')).toBe(true);
    expect(tcIsExpId('abcdef1')).toBe(false);
    expect(tcIsExpId('zzzz1234')).toBe(false);
  });
  it('异常自带经验 ID 去重并兼容 match_result', () => {
    expect(tcItemExperienceIds({
      experience_id: 'abcd1234',
      match_result: { experience_id: 'ABCD1234' },
    })).toEqual(['abcd1234']);
    expect(tcItemExperienceIds({
      experience_id: 'bad', match_result: { experience_id: 'ffff0000' },
    })).toEqual(['ffff0000']);
    expect(tcItemExperienceIds(null)).toEqual([]);
  });
  it('文本抓经验 ID 只命中白名单并按出现顺序', () => {
    const known = new Set(['abcd1234', 'ffff0000']);
    expect(tcTextExpIds('见 abcd1234 与 zzzz1234，再看 FFFF0000', known)).toEqual(['abcd1234', 'ffff0000']);
  });
  it('经验跳转 URL 校验 ID', () => {
    expect(tcExperienceUrl('http://x/app.html#testclaw-detail?id=1', 'ABCD1234'))
      .toBe('http://x/app.html#experience-library?expId=abcd1234');
    expect(tcExperienceUrl('http://x/app.html', 'bad')).toBe('');
  });
  it('继续追问 URL 带 thread/prompt/anomaly', () => {
    const url = tcContinueChatUrl('http://o', '/app.html', 't1', 'P', 7);
    expect(url).toBe('http://o/app.html#ai-assistant?tab=runtime&thread=t1&prompt=P&anomaly=7');
    const noThread = tcContinueChatUrl('http://o', '/app.html', null, null, 8);
    expect(noThread).toBe('http://o/app.html#ai-assistant?tab=runtime&anomaly=8');
  });
});
