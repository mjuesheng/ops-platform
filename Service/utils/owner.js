/**
 * 解析 DFX 测试计划卡片 owner 字段（"@姓名+工号"，如 "@梁锦荣49275"）
 * 取尾部工号作为 person_code 用于与 personal_plan_row / weekly_plan_row 关联
 * @param {string} owner
 * @returns {string|null}
 */
function parseOwnerCode(owner) {
    if (!owner || typeof owner !== 'string') return null;
    const trimmed = owner.trim().replace(/^@+/, '');
    if (!trimmed) return null;
    const m = trimmed.match(/([0-9a-zA-Z]+)$/);
    return m ? m[1] : null;
}

module.exports = { parseOwnerCode };
