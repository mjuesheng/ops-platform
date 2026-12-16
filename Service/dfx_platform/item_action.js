/**
 * 异常动作契约 + 阶段推导。
 *
 * 设计依据 docs/design/anomaly-state-machine-v2.md
 *
 * 这里是**唯一**的语义来源：
 *   - 哪些动作存在、谁能选、下发后变成什么状态；
 *   - 哪些动作有顺序约束、哪些互斥；
 *   - 问题项处于什么阶段 → deriveStage()，纯函数，不碰数据库。
 *
 * 调用方只许读这里导出的常量与函数，不许自己再写一份枚举。
 */

const crypto = require('crypto');

/**
 * 派生稳定 uuid：同一 (result_id, 标识) 每次得到同一个值。
 *
 * 老报告不带 uuid（实测 debug 库 255 行里 206 行 source_uuid 为空），
 * 但回执、提示词、动作三者都要能指认同一条异常。不能随机生成——
 * 重推同一份报告会派生出新值，同一条异常就变成两条。
 *
 * 与迁移 20261102_100000 里的 SQL 规则**必须一致**（md5(result_id|key)），
 * 否则回填出来的值和这里算出来的对不上。改一处必须改另一处。
 */
function deriveUuid(resultId, key) {
    const h = crypto.createHash('md5')
        .update(`${resultId == null ? '' : resultId}|${key}`)
        .digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

'use strict';

/** 动作（人选的那个） */
const ACTION = {
    DIAGNOSE: 'diagnose',
    GEN_ISSUE_DRAFT: 'gen_issue_draft',
    GEN_EXP_DRAFT: 'gen_exp_draft',
    SUBMIT_ISSUE: 'submit_issue',
    SUBMIT_EXP: 'submit_exp',
    // 「修改后提交」是一个动作，带一个可选参数 `review_before_submit`：
    //   勾上 → 改完先交回人复核（落 draft_ready，等人再点提交）
    //   不勾 → 改完直接提交（落提交终态）
    // 曾经拆成 revise_issue / submit_issue 两个动作并列，界面上同一区出现
    // 三个按钮，用户明确否掉了：只要「直接提交」「修改后提交」两个。
    REVISE_THEN_SUBMIT_ISSUE: 'revise_then_submit_issue',
    REVISE_THEN_SUBMIT_EXP: 'revise_then_submit_exp',
    // 「按我说的提交」：审核人直接给 issue / 经验的正文与目标，跳过重新诊断和
    // 草稿生成，一步下发到执行机。两条动作可以同时选（一次提交两类产物）。
    SUBMIT_USER_ISSUE: 'submit_user_issue',
    SUBMIT_USER_EXP: 'submit_user_exp',
    // 诊断时人给的定性方向（可选）跟着 DIAGNOSE 一起走，不再单列一个动作。
    // 曾经有 diagnose / diagnose_with_target 两个按钮，目标态、执行技能、
    // 所属分组全都一样，唯一区别只是后者强制带 target_disposition——
    // 页面上等于同一个入口画了两次，人看不出第二个多买了什么。
    // 现在方向是 DIAGNOSE 的可选参数：给了就往那个方向查，不给就自由排查。
    CHANGE_DISPOSITION: 'change_disposition',
    CLOSE_IGNORE: 'close_ignore',
};
const ACTIONS = Object.values(ACTION);

/** 动作状态 */
const STATE = {
    QUEUED: 'queued',
    RUNNING: 'running',
    DIAGNOSED: 'diagnosed',
    ISSUE_DRAFT_READY: 'issue_draft_ready',
    EXP_DRAFT_READY: 'exp_draft_ready',
    DISPOSITION_CHANGED: 'disposition_changed',
    ISSUE_VALID: 'issue_valid',
    ISSUE_INVALID: 'issue_invalid',
    EXP_SUBMITTED: 'exp_submitted',
    IGNORED: 'ignored',
    FAILED: 'failed',
    DIVERGED: 'diverged',
    CANCELLED: 'cancelled',
};
const STATES = Object.values(STATE);

/**
 * 动作的最终态只有四个。只有**所有**动作都到最终态，问题项才算闭环——
 * 这是"一个问题可以同时提 issue + 提经验"的落点（§1.3）。
 */
const FINAL_STATES = [STATE.ISSUE_VALID, STATE.ISSUE_INVALID, STATE.EXP_SUBMITTED, STATE.IGNORED];

/** 问题项处理阶段 */
const STAGE = {
    REVIEW_PENDING_UNDIAGNOSED: 'review_pending_undiagnosed',
    REVIEW_PENDING_DIAGNOSED: 'review_pending_diagnosed',
    SUPPLEMENT: 'supplement',
    /** 无需处理组（已知问题/已知非问题）：结论已有，人不同意才纠正 → 只能重查 */
    NO_REVIEW: 'no_review',
    QUEUED: 'queued',
    AI_PROCESSING: 'ai_processing',
    APPROVE_PENDING: 'approve_pending',
    REJECT_FIXING: 'reject_fixing',
    CLOSED: 'closed',
};
const STAGES = Object.values(STAGE);

/**
 * 入口分组：只看这一刻的 verdict，是派生值（§1.1）。
 *
 * **这是"要不要人裁决"的唯一开关，不只是一个标签。**
 * 以前 deriveStage 从不读它，于是 known_bug / known_non_bug 入库后跟待审核
 * 长得一模一样、还得人裁决一遍，纠正完又漂回待审核——整条"不用审核"的路
 * 是死的。现在：
 *   review  → 未诊断/诊断后待审核，人点通过/驳回
 *   correct → 直接进补充处理，人自己选动作（纠正入口）
 */
const ENTRY_GROUP = { REVIEW: 'review', CORRECT: 'correct' };
// 「待人工处理」和已知 bug / 已知非问题同类：AI 已经给了结论（只不过结论是
// "得人来办"），通知即可，不占待处理清单、不建待审记录。人点开只核对结论
// 合不合理，觉得不合理才重新诊断；平台不追踪"人已处理"。
const REVIEW_VERDICTS = ['pending', 'suspected_bug'];
const CORRECT_VERDICTS = ['known_bug', 'known_non_bug', 'manual_processing'];

/**
 * 两个维度分开存、分开表达（用户明确要求）：
 *
 *   维度一 process_state —— 要不要人处理
 *     pending  待处理：待确认 / 疑是问题 / 待人工处理
 *     none_needed 无需处理：已知问题 / 已知非问题
 *   维度二 diagnose_state —— 诊断到什么程度
 *     none 未诊断 / inconclusive 诊断无结论 / conclusive 诊断有结论
 *
 * 页面显示是这两个的组合（如「待处理 · 诊断有结论」），不是查询某一个
 * 拼好的字符串——拼好的字符串组合数爆炸，且每加一个维度都要改一遍。
 */
const PROCESS_STATE = { PENDING: 'pending', NONE_NEEDED: 'none_needed' };
const PROCESS_STATES = Object.values(PROCESS_STATE);
const PROCESS_STATE_TEXT = {
    [PROCESS_STATE.PENDING]: '待处理',
    [PROCESS_STATE.NONE_NEEDED]: '无需处理',
};

/**
 * 诊断程度。库里的 diagnose_state 沿用三值 none/undetermined/settled
 * （迁移成本为零），对外用这三个名字：undetermined 就是"诊断无结论"。
 */
const DIAGNOSE_STATE = { NONE: 'none', INCONCLUSIVE: 'undetermined', CONCLUSIVE: 'settled' };
const DIAGNOSE_STATES = Object.values(DIAGNOSE_STATE);
const DIAGNOSE_STATE_TEXT = {
    [DIAGNOSE_STATE.NONE]: '未诊断',
    [DIAGNOSE_STATE.INCONCLUSIVE]: '诊断无结论',
    [DIAGNOSE_STATE.CONCLUSIVE]: '诊断有结论',
};

/** 过程状态 → 入口分组（两者一一对应，但语义不同，不混用一个字段） */
function processStateOf(verdict) {
    return CORRECT_VERDICTS.includes(verdict)
        ? PROCESS_STATE.NONE_NEEDED : PROCESS_STATE.PENDING;
}

/** 每个动作下发后能落到的状态（回执校验用） */
const ACTION_TARGET_STATES = {
    // 诊断按定性必带草稿（product_issue→issue、non_product_issue→经验），
    // 所以诊断可以直接落到草稿就绪态，不必再走一次"生成草稿"。
    [ACTION.DIAGNOSE]: [
        STATE.DIAGNOSED, STATE.ISSUE_DRAFT_READY, STATE.EXP_DRAFT_READY,
        STATE.FAILED, STATE.DIVERGED,
    ],
    [ACTION.GEN_ISSUE_DRAFT]: [STATE.ISSUE_DRAFT_READY, STATE.FAILED, STATE.DIVERGED],
    [ACTION.GEN_EXP_DRAFT]: [STATE.EXP_DRAFT_READY, STATE.FAILED, STATE.DIVERGED],
    [ACTION.SUBMIT_ISSUE]: [STATE.ISSUE_VALID, STATE.ISSUE_INVALID, STATE.FAILED, STATE.DIVERGED],
    [ACTION.SUBMIT_EXP]: [STATE.EXP_SUBMITTED, STATE.FAILED, STATE.DIVERGED],
    // 人工直接提交：一次到位，不再落草稿
    [ACTION.SUBMIT_USER_ISSUE]: [
        STATE.ISSUE_VALID, STATE.ISSUE_INVALID, STATE.FAILED, STATE.DIVERGED,
    ],
    [ACTION.SUBMIT_USER_EXP]: [STATE.EXP_SUBMITTED, STATE.FAILED, STATE.DIVERGED],
    // 修改后提交：两种落点都合法，取决于 `review_before_submit`
    //   不勾 → 直接提交终态
    //   勾上 → 先回草稿，等人复核后再提交
    [ACTION.REVISE_THEN_SUBMIT_ISSUE]: [
        STATE.ISSUE_VALID, STATE.ISSUE_INVALID, STATE.ISSUE_DRAFT_READY,
        STATE.FAILED, STATE.DIVERGED,
    ],
    [ACTION.REVISE_THEN_SUBMIT_EXP]: [
        STATE.EXP_SUBMITTED, STATE.EXP_DRAFT_READY, STATE.FAILED, STATE.DIVERGED,
    ],
    [ACTION.CHANGE_DISPOSITION]: [STATE.DISPOSITION_CHANGED, STATE.FAILED, STATE.DIVERGED],
    [ACTION.CLOSE_IGNORE]: [STATE.IGNORED],
};

/** 哪些动作不过执行机（直接终态） */
const NON_DISPATCHABLE = [ACTION.CLOSE_IGNORE];
function isDispatchable(action) {
    return !NON_DISPATCHABLE.includes(action);
}

/**
 * 顺序约束：key 必须先于 value 完成（§1.4）。
 *
 * 这条不能只写在提示词里靠执行机自觉——选动作时就合并成有序组存库，
 * 回执按 seq 对账。
 */
const ORDER_BEFORE = {
    [ACTION.CHANGE_DISPOSITION]: ACTION.DIAGNOSE,
};

/** 互斥：选中 close_ignore 就不能选别的（§1.4 第 3 条） */
const EXCLUSIVE = { [ACTION.CLOSE_IGNORE]: true };

/**
 * 每个阶段**人可选**的动作集。这是"点完按钮之后能选什么"的唯一来源。
 *
 * 规格（每个区最多两个按钮，用户明确要求）：
 *   issue 处理   → 直接提交 issue、修改后提交 issue
 *   经验处理     → 直接提交经验、修改后提交经验
 *   驳回 / 纠正  → 重新诊断（可选方向）
 *   未诊断       → 只有重新诊断
 *   其它         → 直接关闭
 *
 * 按**阶段**给集合，不按"通过/驳回"给：通过只是人按按钮那一刻的意图，
 * 落库后统一变成一组动作，阶段由 deriveStage 重新算。把"通过"本身做成
 * 一个动作会让状态机多一条没人读的分支。
 *
 * `approve_pending`（草稿已出）和"诊断后待审核·通过"给的按钮本来就该一样——
 * 一个刚诊断完、一个刚拿到草稿，人要做的事是同一件：提交、再改、或关掉。
 */
const STAGE_ACTIONS = {
    // **没诊断过就只能补诊断**（用户明确要求）。
    // 拿不到结论时提 issue / 提经验都是瞎猜——错判成产品问题会白开单，
    // 错判成非产品问题会把真 bug 埋掉。所以这里一项产出动作都不给。
    [STAGE.REVIEW_PENDING_UNDIAGNOSED]: [
        ACTION.DIAGNOSE,
    ],
    // 可补充处理：还没有产物，所以给"生成草稿"；诊断仍可重来。
    [STAGE.SUPPLEMENT]: [
        ACTION.DIAGNOSE,
        ACTION.GEN_ISSUE_DRAFT, ACTION.GEN_EXP_DRAFT,
    ],
    // 已诊断 / 草稿已出：每个区**只有两个按钮**（用户定了，不要再加第三个）。
    // 「修改后提交」上的 `review_before_submit` 勾选覆盖了原来第三个按钮
    // 「修改草稿（改完交回看）」的语义。
    // 诊断区必须留在这两个阶段里：结论不成立时人的出口就是"重查一遍"。
    // 第 18 节删 revise_* 时把诊断一起删掉了，导致待审核页面上
    // "我不同意这个结论"没有入口——用户报的就是这个。
    [STAGE.REVIEW_PENDING_DIAGNOSED]: [
        ACTION.SUBMIT_ISSUE, ACTION.REVISE_THEN_SUBMIT_ISSUE,
        ACTION.SUBMIT_EXP, ACTION.REVISE_THEN_SUBMIT_EXP,
        ACTION.SUBMIT_USER_ISSUE, ACTION.SUBMIT_USER_EXP,
        ACTION.DIAGNOSE,
        ACTION.CLOSE_IGNORE,
    ],
    [STAGE.APPROVE_PENDING]: [
        ACTION.SUBMIT_ISSUE, ACTION.REVISE_THEN_SUBMIT_ISSUE,
        ACTION.SUBMIT_EXP, ACTION.REVISE_THEN_SUBMIT_EXP,
        ACTION.SUBMIT_USER_ISSUE, ACTION.SUBMIT_USER_EXP,
        ACTION.DIAGNOSE,
        ACTION.CLOSE_IGNORE,
    ],
    // 驳回拆平后：重新诊断（方向选填）就是全部。不再要求人先选一次改定性、
    // 再选一次诊断——那是同一个动作的两个参数。
    // 但人如果已经知道该怎么处理，可以「按我说的提交」直接交 issue/经验，
    // 不必再绕一次重新诊断。
    [STAGE.REJECT_FIXING]: [ACTION.SUBMIT_USER_ISSUE, ACTION.SUBMIT_USER_EXP, ACTION.DIAGNOSE],
    // 「无需处理」组（已知问题/已知非问题）：不同意时可以重查，也可以按人给的
    // 内容直接提交——但不再提供"按现状生成草稿"，那对已知结论没有意义。
    [STAGE.NO_REVIEW]: [ACTION.SUBMIT_USER_ISSUE, ACTION.SUBMIT_USER_EXP, ACTION.DIAGNOSE],
    // 在队 / 在处理 / 已闭环时不能再选新动作
    [STAGE.QUEUED]: [],
    [STAGE.AI_PROCESSING]: [],
    [STAGE.CLOSED]: [],
};

/**
 * 动作在人话里叫什么、要不要人补东西。页面据此渲染按钮和必填项。
 * `need` 为空 = 点了就能走；否则要人先填对应内容。
 * `optionalTarget` = 选填一个定性方向，不填也能走（目前只有 diagnose）。
 */
const ACTION_META = {
    // 方向是可选参数（不是必填）。以前拆成两个按钮，一个不带方向一个强制带，
    // 但人点「重新诊断」时想指定方向的诉求是同一个——合并成一个入口，
    // 填不填方向在面板里决定，不必先分辨该点哪个按钮。
    [ACTION.DIAGNOSE]: { label: '让AI重新诊断', need: null, optionalTarget: true,
        hint: '调 ops-unmatched-diagnose 重新排查，按定性带回 issue / 经验草稿；可填一个方向让 AI 往这个方向查' },
    [ACTION.GEN_ISSUE_DRAFT]: { label: '按现状生成 issue 草稿', need: null,
        hint: '按当前报告内容起草 issue，不重新排查' },
    [ACTION.GEN_EXP_DRAFT]: { label: '手动输入生成经验草稿', need: 'note',
        hint: '你给排查方法，AI 整理成经验草稿' },
    [ACTION.SUBMIT_ISSUE]: { label: '让AI直接提交 issue', need: null,
        hint: '把这条作为有效 issue 提到开发侧' },
    [ACTION.SUBMIT_EXP]: { label: '让AI直接提交经验', need: null,
        hint: '把这条沉淀进经验库' },
    [ACTION.REVISE_THEN_SUBMIT_ISSUE]: { label: '让AI修改后提交 issue', need: 'note',
        hint: '给出修改方向' },
    [ACTION.REVISE_THEN_SUBMIT_EXP]: { label: '让AI修改后提交经验', need: 'note',
        hint: '给出修改方向' },
    // 审核人已经把内容写清楚了，执行机只负责按这个内容创建并提交；
    // note 是必填的，里面就是人要提交的正文/目标。
    [ACTION.SUBMIT_USER_ISSUE]: { label: '按我说的提交 issue', need: 'note',
        hint: '按你给的仓库 / 指派人 / 说明直接提交 issue，不再重新诊断、不复用旧草稿' },
    [ACTION.SUBMIT_USER_EXP]: { label: '按我说的提交经验', need: 'note',
        hint: '按你给的说明直接提交经验（可设临时经验、有效周数、是否只适用当前环境）' },
    [ACTION.CHANGE_DISPOSITION]: { label: '改定性趋向', need: 'disposition',
        hint: '你直接给出新的定性趋向' },
    [ACTION.CLOSE_IGNORE]: { label: '直接关闭', need: null,
        hint: '不经 AI，直接标记为已忽略' },
};

/**
 * 每个动作属于哪个 UI 分组，以及按钮怎么画。**弹窗按这个渲染，不再一列复选框。**
 *
 * 用户明确要求扁平化：点开操作后不该再"先点通过、再选动作、再排顺序"三层。
 * 所以按钮直接是最终动作，分组只用来分栏：
 *   issue 处理区：直接提交 issue / 修改后提交 issue
 *   经验处理区：直接提交经验 / 修改后提交经验
 *   诊断区：    重新诊断（方向选填）
 *   其它：      直接关闭
 *
 * 每区**只有两个按钮**，用户明确要求；不要再往同一区塞第三个。
 */
const ACTION_GROUP = {
    [ACTION.SUBMIT_ISSUE]: 'issue',
    [ACTION.REVISE_THEN_SUBMIT_ISSUE]: 'issue',
    [ACTION.GEN_ISSUE_DRAFT]: 'issue',
    [ACTION.SUBMIT_EXP]: 'experience',
    [ACTION.REVISE_THEN_SUBMIT_EXP]: 'experience',
    [ACTION.GEN_EXP_DRAFT]: 'experience',
    [ACTION.DIAGNOSE]: 'diagnose',
    [ACTION.CHANGE_DISPOSITION]: 'diagnose',
    // 「按我说的提交」不是按现状生成草稿，不占 issue / 经验两栏的草稿位置；
    // 前端把它合成一个按钮放在下方操作组，所以归到 other。
    [ACTION.SUBMIT_USER_ISSUE]: 'other',
    [ACTION.SUBMIT_USER_EXP]: 'other',
    [ACTION.CLOSE_IGNORE]: 'other',
};
const ACTION_GROUP_META = {
    issue: { label: 'issue 处理', hint: '提 issue 到开发侧' },
    experience: { label: '经验处理', hint: '沉淀到经验库' },
    diagnose: { label: '诊断', hint: '让 AI 重新排查' },
    other: { label: '其它', hint: '' },
};

/**
 * 某阶段人可选的动作，已按顺序约束排好。
 * 页面和接口都读它，不许各自再写一份。
 * @returns {string[]}
 */
function allowedActions(stage) {
    const list = STAGE_ACTIONS[stage];
    return list ? sortByOrder(list.slice()) : [];
}

/** 统一成数组：接受单个字符串、数组、空值 */
function toList(action) {
    if (Array.isArray(action)) return action;
    if (typeof action === 'string' && action) return [action];
    return [];
}

/**
 * 动作 → 给执行机看的一句话（祈使句 + 具体落点）。
 *
 * 批处理无人值守，执行机拿到就得能干，所以每句都写清"调什么技能、做到哪一步停"。
 */
function describeOne(action, ctx) {
    const c = ctx || {};
    switch (action) {
    case ACTION.DIAGNOSE:
        return '调 ops-unmatched-diagnose 重新排查这条，按现场证据更新定性趋向。';
    case ACTION.GEN_ISSUE_DRAFT:
        return '按当前报告内容起草 issue（dfx-submit-product-issue 的草稿阶段），不要直接提交。';
    case ACTION.GEN_EXP_DRAFT:
        return `按下述内容整理经验草稿（ops-experience-manage 阶段一），不要直接提交仓库${c.note ? `：${c.note}` : '。'}`;
    case ACTION.REVISE_THEN_SUBMIT_ISSUE:
        return `按修改建议改写 issue 草稿${c.note ? `：${c.note}` : ''}，`
            + (c.review_before_submit
                ? '改完**不要提交**，交回平台由人复核后再决定是否提交。'
                : '改完直接提交，回执带 issue_url / project / issue_iid。');
    case ACTION.REVISE_THEN_SUBMIT_EXP:
        return `按修改建议改写经验草稿${c.note ? `：${c.note}` : ''}，`
            + (c.review_before_submit
                ? '改完**不要提交**，交回平台由人复核后再决定是否提交。'
                : '改完直接提交，回执带 experience_id。');
    case ACTION.SUBMIT_ISSUE:
        return '把这条作为有效 issue 提到开发侧，回执带 issue_url / project / issue_iid。';
    case ACTION.SUBMIT_EXP:
        return '把这条沉淀进经验库，回执带 experience_id。';
    // 人工直接提交：内容来自补充说明，不需要也禁止重新诊断、复用旧草稿。
    case ACTION.SUBMIT_USER_ISSUE:
        return '按补充说明里的 issue 内容（仓库 / 指派人 / 说明）直接创建并提交 issue；'
            + '不要重新诊断、不要复用旧草稿；回执带 issue_url。';
    case ACTION.SUBMIT_USER_EXP:
        return '按补充说明里的经验内容直接创建并提交经验；'
            + '临时经验按给定周数设置 expire_time，仅适用当前环境时写明适用范围；'
            + '不要重新诊断、不要复用旧草稿；回执带 experience_id。';
    case ACTION.CHANGE_DISPOSITION:
        return `修正定性趋向为 ${c.target_disposition || '（未给目标值）'}，并给出可核验的证据。`;
    case ACTION.CLOSE_IGNORE:
        return '确认该异常不需要产出，说明依据后关闭。';
    default:
        return '';
    }
}

/**
 * 把动作（单个或一串）转成给执行机看的文字。
 *
 * 单个返回单句；多个返回编号步骤，**顺序保持传入顺序**——顺序是人定的
 * （"先改草稿再提交"跟反过来不是一回事），执行机不能自己重排。
 */
function describeActions(action, ctx) {
    const list = toList(action).filter(a => ACTIONS.includes(a));
    if (!list.length) return '';
    if (list.length === 1) return describeOne(list[0], ctx);
    const steps = list.map((a, i) => `${i + 1}) ${describeOne(a, ctx)}`);
    return `按以下顺序依次完成：\n${steps.map(s => '   ' + s).join('\n')}`;
}

/** 存库：字符串数组 → JSON 文本。未知动作丢弃（那是脏数据，不该再传给执行机） */
function serializeActions(actions) {
    const list = toList(actions).filter(a => ACTIONS.includes(a));
    return list.length ? JSON.stringify(list) : null;
}

/**
 * 读库：JSON 文本 → 字符串数组。
 *
 * 兼容两种历史形态：JSON 数组（新），和迁移前的单值字符串（`recheck`）。
 * 解析失败就整体当单个动作。**不能返回空数组**——那等于把已存的指令
 * 当成没给，执行机重新变成自己猜。
 *
 * 旧词表的动作（recollect_log / submit_experience …）在这里会被丢弃：
 * 库里已确认零条，且执行机不认识它们，留着只会制造无效步骤。
 */
function parseActions(raw) {
    if (raw == null) return [];
    if (Array.isArray(raw)) return raw.filter(a => ACTIONS.includes(a));
    const s = String(raw).trim();
    if (!s) return [];
    if (s.startsWith('[')) {
        try {
            const v = JSON.parse(s);
            return Array.isArray(v) ? v.filter(a => ACTIONS.includes(a)) : [];
        } catch (e) {
            return [];
        }
    }
    return ACTIONS.includes(s) ? [s] : [];
}

/** payload 必填字段（§3.5.3） */
const PAYLOAD_REQUIRED = {
    [ACTION.DIAGNOSE]: ['disposition', 'evidence'],
    [ACTION.GEN_ISSUE_DRAFT]: ['title', 'body_md'],
    [ACTION.GEN_EXP_DRAFT]: ['title', 'body_md'],
    [ACTION.SUBMIT_ISSUE]: ['issue_url', 'project', 'issue_iid'],
    [ACTION.SUBMIT_EXP]: ['experience_id'],
    // 修改后提交：产物是**已交出去**的 issue/经验，所以要求的是提交凭据，
    // 不是草稿正文。少写这一条的话，执行机报 issue_valid 但没给 url，
    // 平台会当成"已提交"却挂不出链接。
    [ACTION.REVISE_THEN_SUBMIT_ISSUE]: ['issue_url', 'project', 'issue_iid'],
    [ACTION.REVISE_THEN_SUBMIT_EXP]: ['experience_id'],
    // 人工直接提交：issue 只要求能挂出链接（仓库/指派/正文来自 note，不必回执），
    // 经验只要求页面上能跳到经验条目。
    [ACTION.SUBMIT_USER_ISSUE]: ['issue_url'],
    [ACTION.SUBMIT_USER_EXP]: ['experience_id'],
    [ACTION.CHANGE_DISPOSITION]: ['disposition', 'evidence'],
    [ACTION.CLOSE_IGNORE]: [],
};

const VALID_DISPOSITION = ['product_issue', 'non_product_issue', 'undetermined'];

/** 会产出「诊断结论」的动作 */
const DIAGNOSE_LIKE = [ACTION.DIAGNOSE];

/**
 * 阶段的人话。**必须和前端 `TC_STAGE_LABELS` 逐字一致**——
 * 两处不同步时，接口返回 `stage_text` 与页面显示会是两个词，
 * 排查问题时没法拿页面上的字去搜代码。
 *
 * 两个 review_pending_* 由页面按 process_state × diagnose_state 重新组合，
 * 这里保留是为了老调用方有值可用。
 */
const STAGE_TEXT = {
    [STAGE.REVIEW_PENDING_UNDIAGNOSED]: '待审核 · 未诊断',
    [STAGE.REVIEW_PENDING_DIAGNOSED]: '待审核 · 诊断后',
    [STAGE.SUPPLEMENT]: '可补充处理',
    [STAGE.QUEUED]: '待下发',
    [STAGE.AI_PROCESSING]: 'AI 处理中',
    [STAGE.APPROVE_PENDING]: '待提交产物',
    [STAGE.REJECT_FIXING]: '需重新指示',
    [STAGE.NO_REVIEW]: '无需处理 · 待纠正',
    [STAGE.CLOSED]: '已闭环',
};

/** 入库时按 verdict 定入口分组（§1.1） */
function entryGroupOf(verdict) {
    // 其余（含未知/空）一律归待审核：宁可多让人看一眼，不要漏审
    return processStateOf(verdict) === PROCESS_STATE.NONE_NEEDED
        ? ENTRY_GROUP.CORRECT : ENTRY_GROUP.REVIEW;
}

/**
 * 选动作时的校验 + 排序。返回 {ok, ordered:[action], code, message}。
 *
 * 三件事在这里一次做完：
 *   1. 词表校验；
 *   2. 互斥（close_ignore 独占）；
 *   3. 按 ORDER_BEFORE 排序——把人勾的无序集合排成可执行的先后顺序。
 *
 * 为什么不交给执行机按提示词自己排序：提示词漏发过一次动作链（P1 之前的教训），
 * 顺序这种事必须由代码落定。
 */
function planActions(rawActions, stage, ctx) {
    const list = Array.isArray(rawActions) ? rawActions.filter(Boolean) : [];
    if (!list.length) {
        return { ok: false, code: 'NO_ACTION', httpStatus: 400, message: '至少要选一个动作' };
    }
    const unknown = list.filter(a => !ACTIONS.includes(a));
    if (unknown.length) {
        return { ok: false, code: 'BAD_ACTION', httpStatus: 400,
            message: `未知动作 ${unknown.join('/')}，只能是 ${ACTIONS.join('/')}` };
    }
    const uniq = [...new Set(list)];

    // 互斥：close_ignore 不能和任何别的动作一起
    const exclusiveHit = uniq.find(a => EXCLUSIVE[a]);
    if (exclusiveHit && uniq.length > 1) {
        return { ok: false, code: 'CLOSE_EXCLUSIVE', httpStatus: 400,
            message: `「直接关闭」不能和其他动作同时选（当前还选了 ${uniq.filter(a => a !== exclusiveHit).join('/')}）` };
    }

    // 阶段闸门：给人看的按钮和这里必须是同一个来源，否则页面能点出来
    // 后端不认的组合，人点到一半才报错。stage 不传则跳过（老调用方兼容）。
    if (stage) {
        const allowed = allowedActions(stage);
        const denied = uniq.filter(a => !allowed.includes(a));
        if (denied.length) {
            return { ok: false, code: 'ACTION_NOT_ALLOWED', httpStatus: 400,
                message: `当前阶段（${STAGE_TEXT[stage] || stage}）不能选 ${denied.join('/')}；`
                    + `可选：${allowed.length ? allowed.join('/') : '（无）'}` };
        }
    }

    // 带定向的动作里，只有 change_disposition 是「我已经知道是什么，直接改结论」，
    // 它的目标值是必填的——没给 AI 不知道改成什么。
    // diagnose 的方向是可选的：给了就往这个方向查，没给就自由排查。
    const hasChange = uniq.includes(ACTION.CHANGE_DISPOSITION);
    const hasDiag = uniq.includes(ACTION.DIAGNOSE);
    if (hasChange && hasDiag) {
        // 直接改结论 + 让 AI 再查一遍，结论会被后者覆盖，人也看不清最后用的哪个。
        return { ok: false, code: 'AMBIGUOUS_TARGET', httpStatus: 400,
            message: '「改定性趋向」和「重新诊断」不能同时选：'
                + '前者是直接改结论，后者是让 AI 去查' };
    }
    const td = ctx && ctx.target_disposition;
    // 给了目标值就必须合法（诊断的方向也按同一套定性枚举）
    if (td && !VALID_DISPOSITION.includes(td)) {
        return { ok: false, code: 'BAD_TARGET_DISPOSITION', httpStatus: 400,
            message: `target_disposition 只能是 ${VALID_DISPOSITION.join('/')}，收到 ${td}` };
    }
    if (hasChange && !td) {
        return { ok: false, code: 'NO_TARGET_DISPOSITION', httpStatus: 400,
            message: '选了「改定性趋向」就必须给 target_disposition（改成什么）' };
    }
    // 能消费目标值的动作只有这两个
    const needsTarget = hasChange || hasDiag;
    // 反向：给了目标值但链里没有能消费它的动作 —— 那个值不会被执行，
    // 等于人以为自己指定了方向，执行机根本没看到
    if (td && !needsTarget) {
        return { ok: false, code: 'ORPHAN_TARGET_DISPOSITION', httpStatus: 400,
            message: '给了 target_disposition 但动作链里没有 change_disposition '
                + '或 diagnose，这个目标值不会被执行' };
    }

    // 「修改后提交」和「直接提交」不能并存：一个是改完再交、
    // 一个是不改就交，同时选中执行机没法判断该不该动内容。
    const PAIRS = [
        [ACTION.REVISE_THEN_SUBMIT_ISSUE, [ACTION.SUBMIT_ISSUE]],
        [ACTION.REVISE_THEN_SUBMIT_EXP, [ACTION.SUBMIT_EXP]],
    ];
    for (const [whole, parts] of PAIRS) {
        if (!uniq.includes(whole)) continue;
        const clash = parts.filter(p => uniq.includes(p));
        if (clash.length) {
            return { ok: false, code: 'OVERLAPPING_PLAN', httpStatus: 400,
                message: `「${ACTION_META[whole].label}」已经包含了 ${clash
                    .map(c => `「${ACTION_META[c].label}」`).join('')}，不要同时选` };
        }
    }
    if (ctx && ctx.target_verdict) {
        return { ok: false, code: 'ORPHAN_TARGET_VERDICT', httpStatus: 400,
            message: '改机器判定已并入「改定性趋向」，不要再单独给 target_verdict' };
    }

    // 排序：把 ORDER_BEFORE 的约束展开成偏序，用稳定拓扑排序落地
    return { ok: true, ordered: sortByOrder(uniq) };
}

/**
 * 按 ORDER_BEFORE 排序。
 *
 * 只处理两两约束，不搞通用 DAG——目前约束就三条，通用拓扑排序是过度设计。
 * 保持输入顺序作为同一层内的次序（稳定），这样人勾选的顺序在无约束时被尊重。
 */
function sortByOrder(actions) {
    const out = [];
    const pending = actions.slice();
    let guard = pending.length * pending.length + 1;
    while (pending.length && guard-- > 0) {
        // 找一个"没有前置未完成"的动作
        const idx = pending.findIndex(a => {
            const predecessor = Object.keys(ORDER_BEFORE).find(k => ORDER_BEFORE[k] === a);
            return !predecessor || !pending.includes(predecessor);
        });
        if (idx < 0) {
            // 约束成环（现在不可能，加约束时防一手）：原样输出，不吞掉动作
            return out.concat(pending);
        }
        out.push(pending.splice(idx, 1)[0]);
    }
    return out.concat(pending);
}

/**
 * 修改点归一化：去掉列表前缀、trim、保序、去重。
 * 非数组/含非字符串返回 null（表示非法），交给调用方判错误。
 */
function normalizeChangePoints(value) {
    if (value == null) return [];
    if (typeof value === 'string') value = value.split(/\r?\n/);
    if (!Array.isArray(value)) return null;
    const out = [];
    const seen = new Set();
    for (const raw of value) {
        if (typeof raw !== 'string') return null;
        const s = raw.replace(/^(?:[-*•]|\d+[.)])\s*/, '').trim();
        if (!s || seen.has(s)) continue;
        seen.add(s);
        out.push(s);
    }
    return out;
}

/**
 * 经验草稿 payload 校验：草稿阶段就要区分新增/修改；
 * 修改必须有目标经验ID和非空修改点，缺了不允许进平台。
 */
function validateExperienceDraftPayload(payload, label) {
    const p = (payload && typeof payload === 'object') ? payload : {};
    const name = label || 'experience_draft';
    const operation = (p.operation == null || p.operation === '')
        ? 'create' : String(p.operation);
    if (operation !== 'create' && operation !== 'update') {
        return { ok: false, code: 'BAD_OPERATION',
            message: `${name}.operation 只能是 create/update，收到 ${operation}` };
    }
    if (operation !== 'update') return { ok: true };
    const target = String(p.target_experience_id || '').trim();
    const eid = String(p.experience_id || '').trim();
    if (target && eid && target !== eid) {
        return { ok: false, code: 'TARGET_MISMATCH',
            message: `${name}.target_experience_id 与 experience_id 不一致` };
    }
    if (!target && !eid) {
        return { ok: false, code: 'INCOMPLETE_PAYLOAD',
            message: `${name} 是修改草稿，必须带 target_experience_id` };
    }
    const points = normalizeChangePoints(p.change_points);
    if (points == null || !points.length) {
        return { ok: false, code: 'INCOMPLETE_PAYLOAD',
            message: `${name} 是修改草稿，change_points 必须是非空字符串数组` };
    }
    return { ok: true };
}

/** 规范化经验草稿 payload：修改目标回退到 experience_id，修改点去重。 */
function normalizeExperienceDraftPayload(payload) {
    const p = (payload && typeof payload === 'object') ? { ...payload } : {};
    const operation = (p.operation == null || p.operation === '')
        ? 'create' : String(p.operation);
    p.operation = operation === 'update' ? 'update' : 'create';
    const target = String(p.target_experience_id || p.experience_id || '').trim();
    p.target_experience_id = p.operation === 'update' ? (target || null) : null;
    p.change_points = normalizeChangePoints(p.change_points) || [];
    return p;
}

/** 回执校验：动作 → 允许落到的状态 + payload 必填 */
function validateResult(action, state, payload) {
    if (!ACTIONS.includes(action)) {
        return { ok: false, code: 'BAD_ACTION', message: `未知动作 ${action}` };
    }
    const allowed = ACTION_TARGET_STATES[action] || [];
    // cancelled / ignored 是批次终态语义（VI_FINAL 含两者，recomputeV2Batch 已把 cancelled
    // 排除出分母），而提示词明确允许执行机回 outcome=skipped / kind=no_output。
    // 不在这里放行的话，合法回执会被判 BAD_TARGET_STATE 返 400，动作卡在 running 直到超时变 failed。
    if (!allowed.includes(state) && state !== STATE.CANCELLED && state !== STATE.IGNORED) {
        return { ok: false, code: 'BAD_TARGET_STATE',
            message: `动作 ${action} 的结果只能是 ${allowed.join('/')}，收到 ${state}` };
    }
    const p = (payload && typeof payload === 'object') ? payload : {};
    // 失败/发散不要求业务字段：它本来就没产出东西
    if (state === STATE.FAILED || state === STATE.DIVERGED) {
        return { ok: true };
    }
    // 「修改后提交 + 提交前复核」的草稿落点：这一步产出的是待复核的草稿正文，
    // 不是提交凭据。以前这里仍按 revise_then_submit_* 要求 experience_id/issue_url，
    // 执行机交草稿会被判 INCOMPLETE_PAYLOAD，只能硬着头皮直接提交——
    // 「提交前再复核」等于永远走不通。草稿落点只要求草稿正文。
    const draftTarget = state === STATE.ISSUE_DRAFT_READY || state === STATE.EXP_DRAFT_READY;
    const draftRevision = draftTarget
        && (action === ACTION.REVISE_THEN_SUBMIT_ISSUE || action === ACTION.REVISE_THEN_SUBMIT_EXP);
    const required = draftRevision ? ['title', 'body_md'] : (PAYLOAD_REQUIRED[action] || []);
    const missing = required.filter(k => {
        const v = p[k];
        return v == null || v === '' || (Array.isArray(v) && !v.length);
    });
    if (missing.length) {
        return { ok: false, code: 'INCOMPLETE_PAYLOAD',
            message: `动作 ${action} 的回执缺 ${missing.join('/')}` };
    }
    // 经验草稿：新增/修改必须明确；修改缺目标或修改点直接拒绝。
    const drafts = [];
    if (action === ACTION.GEN_EXP_DRAFT) drafts.push([p, 'payload']);
    if (draftRevision && action === ACTION.REVISE_THEN_SUBMIT_EXP) drafts.push([p, 'payload']);
    if (p.experience_draft && typeof p.experience_draft === 'object') {
        drafts.push([p.experience_draft, 'experience_draft']);
    }
    for (const [draft, label] of drafts) {
        const err = validateExperienceDraftPayload(draft, label);
        if (!err.ok) return err;
    }
    if (p.disposition != null && !VALID_DISPOSITION.includes(p.disposition)) {
        return { ok: false, code: 'BAD_DISPOSITION',
            message: `disposition 只能是 ${VALID_DISPOSITION.join('/')}` };
    }
    // 待定必须说清为什么定不了（§1.3 的补充要求）。带方向的诊断同理——
    // 人给了方向还查不出来，更需要说明卡在哪。
    if (DIAGNOSE_LIKE.includes(action) && p.disposition === 'undetermined' && !p.blocked_reason) {
        return { ok: false, code: 'UNDETERMINED_WITHOUT_REASON',
            message: 'disposition=undetermined 时必须给 blocked_reason：推断思路 + 为什么无法确认 + 差哪些信息' };
    }
    return { ok: true };
}

/**
 * 由动作状态推导问题项阶段。**纯函数，唯一来源**（§3.3）。
 *
 * @param {object} ctx
 * @param {Array}  ctx.actions     该 item 下全部动作 [{action, state, dispatchable}]
 * @param {string} ctx.diagnoseState none / undetermined / settled
 * @param {string} [ctx.processState] pending / none_needed；缺省 pending
 *        （老调用方不传时按"待处理"算，与历史行为一致）
 * @returns {string} STAGE.*
 */
function deriveStage(ctx) {
    const actions = (ctx && Array.isArray(ctx.actions)) ? ctx.actions : [];
    const diagnoseState = (ctx && ctx.diagnoseState) || DIAGNOSE_STATE.NONE;
    // "无需处理"的异常没有裁决这一步，零动作时直接进补充处理让人选动作。
    // 不读这个字段的话，known_bug 会被塞进待审核、纠正完再漂回待审核——
    // 「不用审核」这条入口等于不存在（这次的起因）。
    const noReview = (ctx && ctx.processState) === PROCESS_STATE.NONE_NEEDED;

    // 零动作：还没人做决定
    if (!actions.length) {
        // 无需处理组：结论已有，不给草稿动作，只能重查（见 STAGE_ACTIONS[NO_REVIEW]）
        if (noReview) return STAGE.NO_REVIEW;
        return diagnoseState === DIAGNOSE_STATE.NONE
            ? STAGE.REVIEW_PENDING_UNDIAGNOSED
            : STAGE.REVIEW_PENDING_DIAGNOSED;
    }

    const live = actions.filter(a => a.state !== STATE.CANCELLED);
    if (!live.length) {
        // 全被取消（批取消/超时）：回到选动作之前
        if (noReview) return STAGE.NO_REVIEW;
        return diagnoseState === DIAGNOSE_STATE.NONE
            ? STAGE.REVIEW_PENDING_UNDIAGNOSED
            : STAGE.REVIEW_PENDING_DIAGNOSED;
    }

    // 还有在跑的：AI 处理中。组内部分完成也按最靠前的进度算（§3.3）
    if (live.some(a => a.state === STATE.RUNNING)) return STAGE.AI_PROCESSING;

    // 全部到最终态才算闭环——只要有一个没到，就不是 closed
    if (live.every(a => FINAL_STATES.includes(a.state))) return STAGE.CLOSED;

    // 闭环按**动作发生的先后**判，而不是按状态集合判。
    //
    // 集合视角（"每个动作都是最终态或草稿态"）有两个问题：
    //   1. 动作链保留全部历史：一条异常被打回重查过，链里必然留着上一轮的
    //      `failed` / `diverged`。它们既不在 FINAL_STATES 也不是草稿态，
    //      `every(...)` 永远为假——哪怕后面已重新诊断并成功提交，条目还是
    //      挂着"待处理·诊断有结论"（真实案例：结果 32 的异常 290 / 293，
    //      anomaly 侧 lifecycle 已是 done/issue_filed、issue 已建好，
    //      item 侧却停在 approve_pending）。
    //   2. 并行下发的两条动作谁先谁后没有意义，但"哪个是最后的结果"有。
    //
    // 所以问法是：**这轮活最后落到哪了**。草稿是中间态（等提交/等改），
    // 但只有**诊断类动作顺带产出**的草稿才可忽略——提交一旦成功，那条建议
    // 就没人要了。`gen_issue_draft` / `gen_exp_draft` 是人明确要求"再起草
    // 一份"，没提交就还得等人决定，不能当作中间态（否则"issue 提了、经验
    // 草稿还等人改"会被前一条终态掩盖成闭环）。
    const DRAFT_STATES = [STATE.ISSUE_DRAFT_READY, STATE.EXP_DRAFT_READY];
    const IGNORABLE_DRAFT_ACTIONS = [
        ACTION.DIAGNOSE, ACTION.CHANGE_DISPOSITION,
        ACTION.SUBMIT_ISSUE, ACTION.REVISE_THEN_SUBMIT_ISSUE,
        ACTION.SUBMIT_EXP, ACTION.REVISE_THEN_SUBMIT_EXP,
    ];
    const isIgnorableDraft = a => DRAFT_STATES.includes(a.state)
        && IGNORABLE_DRAFT_ACTIONS.includes(a.action);
    const liveNoDraft = live.filter(a => !isIgnorableDraft(a));
    const lastLive = liveNoDraft.length ? liveNoDraft[liveNoDraft.length - 1] : null;
    if (lastLive && FINAL_STATES.includes(lastLive.state)) return STAGE.CLOSED;

    // 还有在队列里没下发的 → 待下发。
    //
    // 必须排在失败判断之前：人给了新指示后，上一轮那条 failed/diverged
    // 仍留在动作链里（历史事实，不能删）。若先判失败，界面会一直卡在
    // 「需要你给下一步指示」，按钮还是「给指示」，下发预览也不算进新动作——
    // 新指示明明已经排队了（真实案例：结果 32 的异常 290/293）。
    if (live.some(a => a.state === STATE.QUEUED)) return STAGE.QUEUED;

    // 失败/发散要回人指示，但只有当它是**最后发生的事**时才算。
    //
    // 草稿在这条之后产生 → 草稿就是这一轮的结果，失败属于上一轮的历史；
    // 草稿在失败之前产生 → 那份草稿随失败一起作废了，不能拿它掩盖这次失败
    // （人点了「修改后提交」，AI 改到一半报错，页面上却给"直接提交"，
    //  人会以为改成功了）。
    // `live` 已按 created_at 排过序，`lastLive` 是最后一个非草稿动作，
    // 只要再确认草稿全部排在它之前即可。
    const lastIdx = lastLive ? live.indexOf(lastLive) : -1;
    const hasDraftAfterLast = lastIdx >= 0
        && live.slice(lastIdx + 1).some(isIgnorableDraft);
    if (!hasDraftAfterLast
        && live.some(a => a.state === STATE.FAILED || a.state === STATE.DIVERGED)) {
        return STAGE.REJECT_FIXING;
    }

    // 有新草稿就说明 AI 已经回来交东西了 → 等人决定提交还是再改。
    //
    // 必须排在失败判断之前，理由和上面的 QUEUED 相同：上一轮那条
    // failed/diverged 作为历史事实一直留在链里，但这一轮的诊断已经产出
    // 草稿（真实案例：结果 32 的异常 290 / 293，`diagnose:diverged` 或
    // `...:failed` + `diagnose:issue_draft_ready`）。若先判失败，界面会
    // 一直显示"需重新指示"，明明草稿已经摆在面前。
    if (live.some(a => DRAFT_STATES.includes(a.state))) {
        return STAGE.APPROVE_PENDING;
    }

    // 只有诊断类结果（已诊断 / 已改定性）→ 诊断后待审核，等人裁决。
    // 无需处理组重查完也走这里：结论变了就是一条新结论，
    // 该回到正常裁决流程，不能一直卡在 no_review 没人接。
    //
    // 例外：无需处理组**重查完仍是同类结论**（已知 bug 还是已知 bug /
    // 仍判非产品问题）时不回流。这类条目本来就不需要审核，诊断完即可，
    // 硬塞进待审核队列会每天冒出一批"待裁决"，实际没人该裁。
    if (live.some(a => a.state === STATE.DIAGNOSED || a.state === STATE.DISPOSITION_CHANGED)) {
        return noReview ? STAGE.NO_REVIEW : STAGE.REVIEW_PENDING_DIAGNOSED;
    }

    // 兜底：还能选动作
    return STAGE.SUPPLEMENT;
}

module.exports = {
    ACTION, ACTIONS, STATE, STATES, STAGE, STAGES, FINAL_STATES,
    ENTRY_GROUP, REVIEW_VERDICTS, CORRECT_VERDICTS,
    PROCESS_STATE, PROCESS_STATES, PROCESS_STATE_TEXT,
    DIAGNOSE_STATE, DIAGNOSE_STATES, DIAGNOSE_STATE_TEXT,
    ACTION_TARGET_STATES, NON_DISPATCHABLE, ORDER_BEFORE, EXCLUSIVE,
    PAYLOAD_REQUIRED, VALID_DISPOSITION, STAGE_TEXT,
    STAGE_ACTIONS, ACTION_META, ACTION_GROUP, ACTION_GROUP_META,
    deriveUuid,
    entryGroupOf, processStateOf, isDispatchable, planActions, sortByOrder,
    validateResult, deriveStage,
    normalizeChangePoints, validateExperienceDraftPayload, normalizeExperienceDraftPayload,
    allowedActions,
    toList, describeActions, serializeActions, parseActions,
};
