/**
 * 访问日志用的请求体脱敏。
 *
 * 为什么单独一个文件：这段逻辑必须能单测。留在 server.js 里的话，
 * require 它会把整个应用启动起来，测试无从下手——而这恰恰是最需要
 * 回归保护的一处（出过一次真泄漏：新增的凭据接口用 `secret` 字段，
 * 老的逐项列举只覆盖了 password/ssh_password/token，明文直接进了日志）。
 *
 * 策略：按**字段名模式**打码，而不是逐个列举字段。逐项列举每次新增接口
 * 都可能再漏一次；宁可多打，不可漏打。
 */

// 名字里带这些词的都当作凭据：
//   password / passwd / pwd（都是独立写法，不能只匹配 pass 开头）、
//   token、secret、credential、
//   api_key / private_key / access_key、以及 Authorization / Cookie / Session
const SENSITIVE_KEY_RE = /pass(word|wd)?$|^pwd$|token|secret|credential|api[-_]?key|private[-_]?key|access[-_]?key|^authorization$|^cookie$|^session$/i;

const MASK = '***';
const MAX_DEPTH = 6;

/**
 * 递归把凭据字段替换成 ***。
 *
 * - 只打码非空值：空串/undefined 保持原样，日志里能看出"没传"这一点；
 * - 递归进嵌套对象和数组（凭据常藏在 { auth: { token } } 里）；
 * - 超过 MAX_DEPTH 层直接原样返回，避免环引用把日志打爆。
 *
 * @param {*} value 请求体
 * @param {number} [depth] 内部递归用
 * @returns {*} 打码后的副本，不修改入参
 */
function redactBody(value, depth = 0) {
    if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(v => redactBody(v, depth + 1));
    if (value instanceof Date) return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (SENSITIVE_KEY_RE.test(k) && v !== null && v !== undefined && v !== '') {
            out[k] = MASK;
        } else {
            out[k] = redactBody(v, depth + 1);
        }
    }
    return out;
}

module.exports = { redactBody, SENSITIVE_KEY_RE };
