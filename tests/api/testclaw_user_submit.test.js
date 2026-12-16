'use strict';

/**
 * 「按我说的提交」：人在不同意结论时直接给 issue / 经验内容，跳过
 * 重新诊断 → 草稿生成 → 审核。
 *
 * 前端只做表单与 note 拼装；真正的创建/提交仍走原有下发通道
 * （decide → next_actions → 执行机）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const src = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/testclaw-detail.js'), 'utf8');
const backend = fs.readFileSync(
    path.join(ROOT, 'Service/dfx_platform/item_action.js'), 'utf8');

describe('入口位置与顺序', () => {
    test('下方操作组是「按我说的提交 → 直接关闭 → 重新诊断」', () => {
        expect(src).toContain('按我说的提交');
        expect(src).toContain('const lowerBtns = userSubmitBtn\n        + [...otherKeys, ...diagKeys].map(btnOf).join(\'\') + specialModifyBtn;');
    });

    test('按钮只在后台允许这些动作时出现', () => {
        expect(src).toContain("const USER_SUBMIT_KEYS = ['submit_user_issue', 'submit_user_exp'];");
        expect(src).toContain('const userSubmitKeys = keys.filter(k => USER_SUBMIT_KEYS.includes(k));');
        expect(src).toContain('onclick="tcOpenUserSubmit(${item.id},${rv.id},');
    });

    test('后台把这两条动作配到驳回/无需处理/待审阶段', () => {
        expect(backend).toContain('SUBMIT_USER_ISSUE');
        expect(backend).toContain('SUBMIT_USER_EXP');
        expect(backend).toContain('[STAGE.REJECT_FIXING]: [ACTION.SUBMIT_USER_ISSUE, ACTION.SUBMIT_USER_EXP, ACTION.DIAGNOSE]');
        expect(backend).toContain('[STAGE.NO_REVIEW]: [ACTION.SUBMIT_USER_ISSUE, ACTION.SUBMIT_USER_EXP, ACTION.DIAGNOSE]');
    });
});

describe('弹窗：两类产物左右分布，按需滑出字段', () => {
    test('经验与 issue 两个勾选项并排', () => {
        expect(src).toContain('id="tc-us-exp"');
        expect(src).toContain('id="tc-us-issue"');
        expect(src).toContain('提交经验');
        expect(src).toContain('提交 issue');
        expect(src).toContain('display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap');
    });

    test('issue 字段：仓库下拉 + 指派人 + 说明', () => {
        expect(src).toContain('id="tc-us-issue-repo"');
        expect(src).toContain('id="tc-us-issue-assignee"');
        expect(src).toContain('id="tc-us-issue-desc"');
        expect(src).toContain('const cfg = await tcLoadGitlabIssueRepos();');
    });

    test('经验字段：临时经验默认否；临时后滑出周数与环境范围', () => {
        expect(src).toContain('id="tc-us-exp-temp"');
        expect(src).toContain('<option value="no" selected>否</option>');
        expect(src).toContain('id="tc-us-exp-temp-fields"');
        expect(src).toContain('id="tc-us-exp-weeks"');
        expect(src).toContain('id="tc-us-exp-env"');
        // 默认 2 周、默认仅当前环境
        expect(src).toContain("w === 2 ? ' selected' : ''");
        expect(src).toContain('<option value="yes" selected>是</option>');
    });

    test('勾选后才显示对应字段', () => {
        expect(src).toContain('function tcUserSubmitToggle(kind)');
        expect(src).toContain("document.getElementById('tc-us-exp-fields').style.display");
        expect(src).toContain("document.getElementById('tc-us-issue-fields').style.display");
        expect(src).toContain("document.getElementById('tc-us-exp-temp-fields').style.display");
    });
});

describe('提交：拼 note 后走原有 decide 下发', () => {
    test('至少选一类，且各自说明必填', () => {
        expect(src).toContain('至少选择"提交经验"或"提交 issue"其中之一');
        expect(src).toContain("请填写经验说明");
        expect(src).toContain("请填写 issue 说明");
    });

    test('note 明确告诉执行机不要重新诊断、不复用旧草稿', () => {
        expect(src).toContain('【审核人指定内容·直接提交】不要重新诊断、不要复用旧草稿');
        expect(src).toContain("parts.push('[issue]')");
        expect(src).toContain("parts.push('[经验]')");
        expect(src).toContain('临时经验：${temp ? `是（有效期 ${weeks} 周）` : \'否\'}');
        expect(src).toContain("适用范围：${envScope ? '仅当前相关环境' : '不限环境'}");
    });

    test('提交动作类型按勾选组合，一次裁决下发', () => {
        expect(src).toContain("actions.push('submit_user_issue');");
        expect(src).toContain("actions.push('submit_user_exp');");
        expect(src).toContain("status: 'approved'");
        expect(src).toContain('review_before_submit: false');
        expect(src).toContain('await tcSubmitDecide(anomalyId, reviewId, {');
    });

    test('成功后关闭弹窗，失败恢复按钮', () => {
        expect(src).toContain('if (ok) {\n        tcCloseUserSubmit();');
        expect(src).toContain("btn.textContent = '确认提交';");
    });
});
