'use strict';

/**
 * 平台可暴露的身份字段（来源：aTrust/IDTrust 统一身份登录态）。
 *
 * 为什么需要
 * ----------
 * 经验库提交要能溯源到人。但 git 的 author 只由 `--user`（默认取环境变量
 * `OPS_USER_NAME`）决定，而技能侧没有任何人名的可靠来源——`OPS_USER_NAME`
 * 不设时，author 直接回落成执行机 git config 里的机器账号（`dfx-ops-console`），
 * 提交里就查不到是谁。
 *
 * 执行机上的 git 凭据是团队机器人 token（`bot-t-xxx`），token 所属人这条路
 * 也推不出真人（实测 `/api/v1/user` 返回 `Bot for team ...`，无姓名无工号）。
 *
 * 唯一可靠的人名来源是 **aTrust 登录态**。aTrust 的用户对象里字段不少
 * （`userid` / `username` / `name` / `group` / `role` / `desc` ...），但**不能
 * 整包暴露**——里面可能混着不该下发到执行机的东西。
 *
 * 所以这里维护一份**字段白名单**：模板只能引用白名单里的字段名（`platform`），
 * 其他一律拒绝。新增可暴露字段就加一条，附取值函数。
 */

/** 邮箱域：与仓库历史里 `郝伟 <59032@sangfor.com>` 保持一致。 */
const EMAIL_DOMAIN = 'sangfor.com';

/**
 * 平台字段白名单：字段名 → 取值函数。
 *
 * 入参是 aTrust 身份对象（`{ userid, username, user_name, name, group, ... }`），
 * 其中：
 *   - `userid`   工号（aTrust `name`）
 *   - `username` 姓名（aTrust `username` / `display_name`）
 *
 * 取值函数只负责"算得出来"；算不出来返回空串，由注入层报 EMPTY_LITERAL。
 */
/**
 * 两种入参形状都要认：
 *   - aTrust 原始对象：`userid`（工号）/ `username`（姓名）/ `group`
 *   - 归一化后的运行时身份：`employeeId` / `employeeName`
 * 前者来自请求上下文，后者来自 ops_workspace_agent_runtime 记录，
 * 两处都会调用到这里，取值函数统一兼容。
 */
const pickId = v => String(v.userid || v.employeeId || v.name || '').trim();
const pickName = v => String(
    v.username || v.user_name || v.employeeName || v.display_name || v.name || pickId(v)
).trim();

const PLATFORM_FIELDS = {
    /** 姓名；缺失时用工号兜底，至少不是机器账号。 */
    employee_name: v => pickName(v),

    /** 工号。 */
    employee_id: v => pickId(v),

    /** 提交邮箱：用工号拼，工号唯一稳定（姓名可能重名或含空格）。 */
    employee_email: (v) => {
        const id = pickId(v);
        return id ? `${id}@${EMAIL_DOMAIN}` : '';
    },

    /** 所属组（多级用 `/` 分隔），例如 `dfx/ops/test`。 */
    employee_group: v => String(v.group || '').trim(),
};

/**
 * 某个字段名是否在白名单内。
 * 模板里写 `platform: 'password'` 这类不在白名单的字段会被拒。
 */
function isExposedField(field) {
    return Object.prototype.hasOwnProperty.call(PLATFORM_FIELDS, field);
}

/** 所有可暴露字段名（给模板编辑页下拉、报错提示用）。 */
function exposedFields() {
    return Object.keys(PLATFORM_FIELDS);
}

/**
 * 取某个平台字段的值。不认识（或空值）返回空串。
 *
 * @param {string} field  白名单里的字段名
 * @param {object} identity  aTrust 身份对象
 */
function valueOf(field, identity) {
    if (!isExposedField(field)) return '';
    try {
        return String(PLATFORM_FIELDS[field](identity || {}) || '').trim();
    } catch (e) {
        return '';
    }
}

/**
 * 按模板声明的变量清单，算出所有 `source=platform` 变量的字面值。
 *
 * 只处理 `source === 'platform'` 且 `platform` 字段在白名单内、且算得出值的条目。
 * 算不出值的**不放进**结果——让注入层的字面值分支报 EMPTY_LITERAL，
 * 而不是在这里静默跳过（那会让"值没了"看起来像"没声明"）。
 *
 * @param {Array<{env_var, source, platform}>} required 模板声明
 * @param {object} identity aTrust 身份
 * @returns {{[envVar: string]: string}}
 */
function literalsFor(required, identity) {
    const out = {};
    (required || []).forEach((r) => {
        if (!r || r.source !== 'platform') return;
        if (!isExposedField(r.platform)) return;
        const val = valueOf(r.platform, identity);
        if (val) out[r.env_var] = val;
    });
    return out;
}

module.exports = {
    EMAIL_DOMAIN,
    PLATFORM_FIELDS,
    isExposedField,
    exposedFields,
    valueOf,
    literalsFor,
};
