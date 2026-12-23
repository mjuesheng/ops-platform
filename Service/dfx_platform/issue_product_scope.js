'use strict';

const { source } = require('./pipeline_product_scope');
const { canonicalProduct, aliasesFor } = require('../api_server/modules/product-codes');

function reposFor(config, code) {
    const repos = config.issue_repos || [];
    if (!code) return repos;
    return repos.filter(repo => {
        if (repo.product_label_prefix) return true;
        const products = Array.isArray(repo.products) ? repo.products : [];
        // 未标注产品范围的历史仓库归 HCI&SCP 可见
        if (!products.length) return code === 'hci';
        return products.some(value => canonicalProduct(value) === code);
    });
}

function canonical(baseUrl, project) {
    const url = new URL(project, String(baseUrl).replace(/\/+$/, '') + '/');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error('GitLab 项目地址无效');
    }
    return url.origin + url.pathname.replace(/\/+$/, '');
}

function requireRepo(config, code, baseUrl, project) {
    if (!code) return;
    let target;
    try {
        const path = /^https?:\/\//i.test(project) ? new URL(project).pathname : project;
        target = canonical(baseUrl, path);
        const repo = reposFor(config, code).find(r => canonical(config.gitlab?.base_url, r.project) === target);
        if (repo && (!/^https?:\/\//i.test(project) || canonical(baseUrl, project) === target)) return repo;
    } catch (_) { /* 地址不匹配 */ }
    throw Object.assign(new Error('目标 GitLab 仓库未关联当前产品'), { status: 409 });
}

function productLabel(repo, code) {
    return code && repo?.product_label_prefix ? repo.product_label_prefix + code : null;
}

function sharedLabels(repo, code) {
    return code && repo?.product_label_prefix ? aliasesFor(code).map(value => repo.product_label_prefix + value) : [];
}

// 老提单通过流水线失败记录或巡检快照中的真实链接归属，不要求补写 GitLab 标签。
function linkedUrlsSql(code) {
    return "SELECT f.issue_url COLLATE utf8mb4_unicode_ci AS issue_url FROM " + source(code, 'case_failure','f') +
        " WHERE f.issue_url IS NOT NULL AND f.issue_url<>'' UNION " +
        "SELECT l.issue_url COLLATE utf8mb4_unicode_ci FROM inspection_log l JOIN inspection_result i ON i.id=l.inspection_id " +
        "WHERE i.platform_product_code=? AND l.issue_url IS NOT NULL AND l.issue_url<>''";
}

async function issueQueries(pool, repo, code, baseUrl, labels) {
    const scopes = sharedLabels(repo, code);
    if (!scopes.length) return [new URLSearchParams(labels ? { labels } : {})];
    const queries = scopes.map(label => new URLSearchParams({ labels: [labels,label].filter(Boolean).join(',') }));
    const prefix = canonical(baseUrl, repo.project) + '/';
    const [rows] = await pool.query(linkedUrlsSql(code), [code]);
    const ids = new Set();
    for (const row of rows) {
        if (!row.issue_url.startsWith(prefix)) continue;
        const match = /^(?:-\/)?issues\/(\d+)\/?$/.exec(row.issue_url.slice(prefix.length));
        if (match) ids.add(match[1]);
    }
    const linked = [...ids];
    for (let offset = 0; offset < linked.length; offset += 50) {
        const query = new URLSearchParams(labels ? { labels } : {});
        linked.slice(offset, offset + 50).forEach(id => query.append('iids[]', id));
        queries.push(query);
    }
    return queries;
}
function labelsFor(labels, repo, code) {
    const required = productLabel(repo, code);
    if (!required) return labels;
    const values = (Array.isArray(labels) ? labels : String(labels || '').split(',')).map(s => s.trim()).filter(Boolean);
    if (values.some(v => v.startsWith(repo.product_label_prefix) && v !== required)) {
        throw Object.assign(new Error('提单标签与当前产品不一致'), { status: 409 });
    }
    return [...new Set([...values, required])].join(',');
}

function publicRepos(repos) {
    return repos.map(({ token, password, ...repo }) => repo);
}

module.exports = { reposFor, requireRepo, productLabel, labelsFor, publicRepos, sharedLabels, linkedUrlsSql, issueQueries };

