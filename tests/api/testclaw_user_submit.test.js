'use strict';

/**
 * 「按我说的提交」：人在不同意结论时直接给 issue / 经验内容，跳过
 * 重新诊断 → 草稿生成 → 审核。
 *
 * 前端只做表单与 note 拼装；真正的创建/提交仍走原有下发通道
 * （decide → next_actions → 执行机）。
 *
 * P4 迁移后：表单模型/校验/note 拼装/裁决载荷在 testclawReviewModel.ts，
 * 入口按钮在 TestclawReviewSide.vue，弹窗在 TestclawUserSubmitModal.vue。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripTypeScriptTypes } = require('module');

const ROOT = path.join(__dirname, '../..');
const MODEL_DIR = path.join(ROOT, 'frontend/src/modules/testclaw-detail');
const READ = (file) => fs.readFileSync(path.join(MODEL_DIR, file), 'utf8');
const side = READ('TestclawReviewSide.vue');
const modal = READ('TestclawUserSubmitModal.vue');
const backend = fs.readFileSync(
    path.join(ROOT, 'Service/dfx_platform/item_action.js'), 'utf8');

function loadModel(files, expr) {
    const strip = (file) => stripTypeScriptTypes(READ(file), { mode: 'transform' })
        .replace(/^import[\s\S]*?;\s*$/gm, '')
        .replace(/^export\s+/gm, '');
    const js = files.map(strip).join('\n');
    const sandbox = { console };
    vm.createContext(sandbox);
    return vm.runInContext(`${js}\n;(${expr});`, sandbox);
}

const model = loadModel(
    ['tcTypes.ts', 'testclawDetailModel.ts', 'testclawReviewModel.ts'],
    `{
        TC_USER_SUBMIT_KEYS, TC_EXP_WEEK_OPTIONS, TC_EXP_DEFAULT_WEEKS, TC_USER_SUBMIT_HEADER,
        tcActionGroupsForStage, tcPanelPlan, tcUserSubmitDefault,
        tcValidateUserSubmit, tcBuildUserSubmitNote, tcUserSubmitDecide, tcUserSubmitOutcome
    }`);

const SUBMIT_CATALOG = {
    stageActions: {
        reject_fixing: ['submit_user_issue', 'submit_user_exp', 'resolve_direct', 'diagnose'],
    },
    actions: [
        { key: 'submit_user_issue', group: 'issue' },
        { key: 'submit_user_exp', group: 'experience' },
        { key: 'resolve_direct', group: 'other' },
        { key: 'diagnose', group: 'diagnose' },
    ],
};

describe('入口位置与顺序', () => {
    test('下方操作组是「按我说的提交 → 直接关闭 → 重新诊断」', () => {
        expect(side).toContain('按我说的提交');
        // 模板中「按我说的提交」位于下方操作组最前，先于 lowerButtons 与「修改该专项检查」
        const lowerStart = side.indexOf('tc-na-group-lower');
        expect(lowerStart).toBeGreaterThan(0);
        const lowerEnd = side.indexOf('</template>', lowerStart);
        const lowerSeg = side.slice(lowerStart, lowerEnd);
        const iSubmit = lowerSeg.indexOf('按我说的提交');
        const iLower = lowerSeg.indexOf('v-for="b in lowerButtons"');
        const iSpecial = lowerSeg.indexOf('plan.specialModify');
        expect(iSubmit).toBeGreaterThan(0);
        expect(iLower).toBeGreaterThan(iSubmit);
        expect(iSpecial).toBeGreaterThan(iLower);
        // 模型层：userSubmit 独立分组；lowerKeys 顺序 = other（直接关闭）+ diagnose（重新诊断）
        const plan = model.tcPanelPlan(
            { id: 1, item: { stage: 'reject_fixing' } },
            SUBMIT_CATALOG);
        expect(plan.groups.userSubmit).toEqual(['submit_user_issue', 'submit_user_exp']);
        expect(plan.groups.other).toEqual(['resolve_direct']);
        expect(plan.groups.diagnose).toEqual(['diagnose']);
        expect(plan.lowerKeys).toEqual(['resolve_direct', 'diagnose']);
    });

    test('按钮只在后台允许这些动作时出现', () => {
        expect(model.TC_USER_SUBMIT_KEYS).toEqual(['submit_user_issue', 'submit_user_exp']);
        expect(side).toContain('v-if="plan.userSubmit"');
        expect(side).toContain('@click="openUserSubmit"');
        const plan = model.tcPanelPlan(
            { id: 1, item: { stage: 'reject_fixing' } },
            SUBMIT_CATALOG);
        expect(plan.userSubmit).toBe(true);
        const noSubmit = model.tcPanelPlan(
            { id: 1, item: { stage: 'reject_fixing' } },
            { stageActions: { reject_fixing: ['diagnose'] }, actions: [{ key: 'diagnose', group: 'diagnose' }] });
        expect(noSubmit.userSubmit).toBe(false);
        expect(noSubmit.groups.userSubmit).toEqual([]);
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
        expect(modal).toContain('提交经验');
        expect(modal).toContain('提交 issue');
        expect(modal).toContain('class="tc-us-cards"');
        expect(modal).toContain('.tc-us-cards {');
        expect(modal).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    });

    test('issue 字段：仓库下拉 + 指派人 + 说明', () => {
        expect(modal).toContain('仓库');
        expect(modal).toContain('state.issueRepo');
        expect(modal).toContain('指派人');
        expect(modal).toContain('留空则用仓库默认指派人');
        expect(modal).toContain('state.issueDesc');
        expect(modal).toContain("tcRequest('GET', '/api/ops/gitlab/config')");
        // 模型层：默认选中第一个仓库并带入默认指派人
        const s = model.tcUserSubmitDefault([{ project: 'g/p', defaultAssignee: '张三' }]);
        expect(s.issueRepo).toBe('g/p');
        expect(s.issueAssignee).toBe('张三');
    });

    test('经验字段：临时经验默认否；临时后滑出周数与环境范围', () => {
        expect(modal).toContain('是否临时经验');
        expect(modal).toContain('<option value="no">否</option>');
        expect(modal).toContain('<option value="yes">是</option>');
        expect(modal).toContain('v-if="showTempFields"');
        expect(modal).toContain('有效时长');
        expect(modal).toContain('v-for="w in TC_EXP_WEEK_OPTIONS"');
        expect(modal).toContain('仅适用当前相关环境');
        // 默认 2 周、默认仅当前环境、临时经验默认关闭
        expect(model.TC_EXP_WEEK_OPTIONS).toEqual([1, 2, 3, 4, 6, 8, 12]);
        expect(model.TC_EXP_DEFAULT_WEEKS).toBe('2');
        const s = model.tcUserSubmitDefault();
        expect(s.expTemp).toBe(false);
        expect(s.weeks).toBe('2');
        expect(s.expEnv).toBe(true);
    });

    test('勾选后才显示对应字段', () => {
        expect(modal).toContain('v-if="state.expOn"');
        expect(modal).toContain('v-if="state.issueOn"');
        expect(modal).toContain('const showTempFields = computed<boolean>(() => state.value.expOn && state.value.expTemp);');
    });
});

describe('提交：拼 note 后走原有 decide 下发', () => {
    const base = model.tcUserSubmitDefault([
        { project: 'g/p', defaultAssignee: '张三' },
    ]);

    test('至少选一类，且各自说明必填', () => {
        expect(model.tcValidateUserSubmit(base))
            .toEqual({ ok: false, error: '至少选择"提交经验"或"提交 issue"其中之一' });
        expect(model.tcValidateUserSubmit({ ...base, expOn: true, expDesc: '  ' }))
            .toEqual({ ok: false, error: '请填写经验说明' });
        expect(model.tcValidateUserSubmit({ ...base, issueOn: true, issueDesc: '' }))
            .toEqual({ ok: false, error: '请填写 issue 说明' });
        expect(model.tcValidateUserSubmit({ ...base, issueOn: true, issueRepo: '', issueDesc: '说明' }))
            .toEqual({ ok: false, error: '请选择 issue 仓库' });
        expect(model.tcValidateUserSubmit({ ...base, expOn: true, expDesc: '经验说明' }))
            .toEqual({ ok: true });
    });

    test('note 明确告诉执行机不要重新诊断、不复用旧草稿', () => {
        expect(model.TC_USER_SUBMIT_HEADER)
            .toContain('【审核人指定内容·直接提交】不要重新诊断、不要复用旧草稿');
        const note = model.tcBuildUserSubmitNote({
            ...base, expOn: true, issueOn: true,
            expTemp: true, weeks: '2', expEnv: true,
            expDesc: '经验说明', issueRepo: 'g/p', issueAssignee: '张三', issueDesc: 'issue说明',
        });
        expect(note).toContain(model.TC_USER_SUBMIT_HEADER);
        expect(note).toContain('[issue]');
        expect(note).toContain('仓库：g/p');
        expect(note).toContain('指派人：张三');
        expect(note).toContain('[经验]');
        expect(note).toContain('临时经验：是（有效期 2 周）');
        expect(note).toContain('适用范围：仅当前相关环境');
        // 非临时 + 不限环境
        const note2 = model.tcBuildUserSubmitNote({
            ...base, expOn: true, expTemp: false, expEnv: false, expDesc: '经验说明',
        });
        expect(note2).toContain('临时经验：否');
        expect(note2).toContain('适用范围：不限环境');
    });

    test('提交动作类型按勾选组合，一次裁决下发', () => {
        const both = model.tcUserSubmitDecide({
            ...base, expOn: true, issueOn: true, expDesc: '经验说明', issueDesc: 'issue说明',
            issueRepo: 'g/p', issueAssignee: '张三',
        }, 'reject_fixing');
        expect(both.actions).toEqual(['submit_user_issue', 'submit_user_exp']);
        expect(both.payload.status).toBe('approved');
        expect(both.payload.stage).toBe('reject_fixing');
        expect(both.payload.note).toBe(both.note);
        expect(both.payload.action).toEqual({
            action: ['submit_user_issue', 'submit_user_exp'],
            note: both.note,
            review_before_submit: false,
        });
        const onlyExp = model.tcUserSubmitDecide({
            ...base, expOn: true, expDesc: '经验说明',
        }, 'reject_fixing');
        expect(onlyExp.actions).toEqual(['submit_user_exp']);
        // 弹窗提交走原有 decide 接口
        expect(modal).toContain('/api/testclaw/reviews/${encodeURIComponent(String(props.reviewId))}/decide');
        expect(modal).toContain('const built = tcUserSubmitDecide(state.value, props.stage);');
        expect(modal).toContain('tcRequest(\n      \'POST\',');
    });

    test('成功后关闭弹窗，失败恢复按钮', () => {
        expect(model.tcUserSubmitOutcome(true)).toBe('close');
        expect(model.tcUserSubmitOutcome(false)).toBe('restore');
        expect(modal).toContain("emit('submitted');");
        expect(modal).toContain("emit('close');");
        expect(modal).toContain("toast('已记录，等整批下发给执行机', 'success');");
        // 失败给出可读提示，finally 里恢复 submitting=false（按钮文案回退到「确认提交」）
        expect(modal).toContain('`提交失败（${res.status}）`');
        expect(modal).toContain('finally {\n    submitting.value = false;\n  }');
        expect(modal).toContain("{{ submitting ? '提交中…' : '确认提交' }}");
        // 右栏监听 submitted 触发刷新
        expect(side).toContain('@submitted="onSubmitted"');
        expect(side).toContain('function onSubmitted(): void {\n  emit(\'refresh\');\n}');
    });
});
