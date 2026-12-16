/**
 * CRH 平台 HTTP 请求公共模块
 * 封装认证 headers 构建和 HTTPS 请求（含 SSL 跳过验证）
 */

const https = require('https');
const http = require('http');
const config = require('../../config');
const { classifyNetworkError, ErrorCodes } = require('./error_codes');

/**
 * 获取 CRH 认证 headers
 */
function getCrhHeaders() {
    const crhConfig = config.loadCrhConfig();
    const headers = {
        'Content-Type': 'application/json',
        'Authorization': crhConfig.authorization || process.env.CRH_TOKEN || '',
        'ipd_token': crhConfig.ipd_token || process.env.CRH_IPD_TOKEN || '',
        'Accept': '*/*'
    };
    if (crhConfig.user_id) {
        headers['user-id'] = String(crhConfig.user_id);
    }
    return headers;
}

/**
 * 发送 CRH 平台请求（默认 HTTPS + 跳过 SSL 验证）
 * @param {string} host - CRH 主机名（默认 crh.sangfor.com）
 * @param {Object} options - { path, method, body, headers, timeout }
 * @returns {Promise<{status: number, data: any}>}
 */
async function crhRequest(host, options) {
    const { path, method = 'GET', body, headers, timeout = 30000 } = options;
    return new Promise((resolve, reject) => {
        const isHttps = host.startsWith('https://');
        const hostname = isHttps ? host.replace(/^https:\/\//, '') : host;
        const port = isHttps ? 443 : 80;
        const mod = isHttps ? https : http;

        const reqOptions = {
            hostname,
            port,
            path,
            method,
            headers: headers || getCrhHeaders(),
            rejectUnauthorized: false,
            timeout
        };

        const req = mod.request(reqOptions, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, data: JSON.parse(data) });
                } catch (e) {
                    resolve({ status: res.statusCode, data: data });
                }
            });
        });

        req.on('error', (err) => {
            const classified = classifyNetworkError(err);
            if (classified) {
                reject(new Error(`${err.message}（${classified.message}）`));
            } else {
                reject(err);
            }
        });
        req.on('timeout', () => {
            req.destroy();
            const hint = ErrorCodes.NETWORK_TLS_HANDSHAKE_FAILED.message;
            reject(new Error(`Request timeout（${hint}）`));
        });

        if (body) {
            req.write(JSON.stringify(body));
        }
        req.end();
    });
}

module.exports = { getCrhHeaders, crhRequest };
