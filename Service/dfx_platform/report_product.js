'use strict';

const path = require('path');
const fs = require('fs');

function reportUrl(url, product) {
    return product ? url + '?platform_product=' + encodeURIComponent(product) : url;
}

function templateDirectory(base, product) {
    return product ? path.join(base, 'products', encodeURIComponent(product)) : base;
}

function weeklyTemplates(config, product) {
    const base = config.template_dir || '/var/dfx-ops-console/weekly-templates';
    const dir = templateDirectory(base, product);
    const standard = config.default_template || '周报模版.docx';
    const names = new Set(fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.docx')) : []);
    if (product && fs.existsSync(path.join(base, standard))) names.add(standard);
    return { success: true, default: standard, templates: [...names].map(filename => ({
        filename, name: filename.replace(/\.docx$/i, ''), isDefault: filename === standard
    })) };
}

const tdDefaults = { hci: [10290, 10292], scp: [10291] };

function normalizedIds(value) {
    return [...new Set([].concat(value || []).map(Number))];
}

function tdProductScope(product, session) {
    if (!product) return null;
    const ids = { ...tdDefaults, ...(session.platform_product_ids || {}) };
    const selected = normalizedIds(ids[product]);
    if (!selected.length || selected.some(id => !Number.isSafeInteger(id) || id <= 0)) {
        throw Object.assign(new Error('请在周报 TD 配置中填写当前产品的 TD 产品 ID'), { status: 422 });
    }
    const versionMap = session.platform_product_versions || {};
    const versions = versionMap[product] || [];
    const peers = Object.keys(ids).filter(code => code !== product && normalizedIds(ids[code]).some(id => selected.includes(id)));
    if (peers.length && (!versions.length || peers.some(code => (versionMap[code] || []).some(v => versions.includes(v))))) {
        throw Object.assign(new Error('共享 TD 产品 ID 需要为当前产品配置独立的 TD 版本列表'), { status: 422 });
    }
    return { ids: selected, versions };
}

function tdRows(rows, scope) {
    return scope?.versions.length ? rows.filter(row => scope.versions.includes(row.version)) : rows;
}

async function searchScopedDefects(scope, params, client = require('../export_service/qianliu/td')) {
    const rows = [];
    const seen = new Set();
    for (const productId of scope.ids) {
        let pageNo = 1;
        const pageSize = params.pageSize || 50;
        while (true) {
            const result = await client.searchDefects({ ...params, productId, pageNo, pageSize });
            if (!result.success) throw new Error(result.error || 'TD 查询失败');
            for (const row of tdRows(result.data, scope)) {
                if (row.key && seen.has(row.key)) continue;
                rows.push(row);
                if (row.key) seen.add(row.key);
            }
            if (!Number.isFinite(result.sourceTotal) || pageNo * pageSize >= result.sourceTotal) break;
            pageNo++;
        }
    }
    return rows;
}

async function captureProductTrend({ pool, product, session, version, startDate, directory }) {
    const scope = tdProductScope(product, session);
    const { chromium } = require('playwright');
    const crypto = require('crypto');
    const { escapeHtml } = require('../utils/format');
    const rows = await searchScopedDefects(scope, { version, startDate });
    const body = rows.map(row => '<tr>' + [row.create_time, row.key, row.severity, row.status, row.summary]
        .map(v => '<td>' + escapeHtml(String(v || '')) + '</td>').join('') + '</tr>').join('');
    const html = '<meta charset="utf-8"><style>body{font:16px system-ui;padding:20px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccd5dd;padding:6px;text-align:left}</style><h2>' +
        escapeHtml(product + ' · ' + version + ' · ' + startDate) +
        '</h2><table><tr><th>日期</th><th>TD</th><th>严重性</th><th>状态</th><th>问题</th></tr>' +
        (body || '<tr><td colspan="5">无匹配记录</td></tr>') + '</table>';
    const browser = await chromium.launch({ headless: true });
    let bytes;
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        await page.setContent(html);
        bytes = await page.screenshot({ type: 'png', fullPage: true });
    } finally { await browser.close(); }
    const id = Date.now() + '_' + crypto.randomBytes(6).toString('hex');
    const filename = 'td_trend_' + id + '.png';
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, filename);
    fs.writeFileSync(file, bytes);
    try {
        await pool.query("INSERT INTO report_info (report_id, filename, name, source, file_size, content_type, product_code) VALUES (?, ?, ?, 'weekly_screenshot', ?, 'image/png', ?)",
            [id, filename, version, bytes.length, product]);
    } catch (error) { fs.unlinkSync(file); throw error; }
    return { url: reportUrl('/reports/' + filename, product), filename };
}

async function assertEnvironments(pool, envs, product) {
    if (!product || !envs.length) return;
    const ips = [...new Set(envs)];
    const [rows] = await pool.query(
        'SELECT DISTINCT cluster_ip FROM env_info WHERE platform_product_code = ? AND cluster_ip IN (' +
        ips.map(() => '?').join(',') + ')', [product, ...ips]
    );
    if (rows.length !== ips.length) {
        throw Object.assign(new Error('所选环境中包含不属于当前产品的环境'), { status: 400 });
    }
}

module.exports = { reportUrl, templateDirectory, weeklyTemplates, tdProductScope, tdRows, searchScopedDefects, captureProductTrend, tdDefaults, assertEnvironments };
