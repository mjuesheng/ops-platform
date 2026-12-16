/**
 * 报告模块入口
 * 按报告类型划分的子路由集合
 * 子模块路由以 /api/report/ 开头
 */

const express = require('express');
const router = express.Router();
const weekly = require('./weekly');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    weekly.init(pool);
    // 直接挂载 weekly 路由（weekly.js 内部已定义完整路径）
    router.use('/', weekly.getRouter());
    return router;
}

module.exports = { init };
