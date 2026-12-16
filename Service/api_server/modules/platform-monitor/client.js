'use strict';

/**
 * 监控模块统一的错误类型（带 HTTP 状态）。
 *
 * 2026-12-05 起监控中心改为平台自建（本机 Prometheus + 本平台安装采集器），
 * 不再调用外部监控平台的 openapi，原 createClient 已删除；错误类型保留。
 */
class MonitorError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

module.exports = { MonitorError };
