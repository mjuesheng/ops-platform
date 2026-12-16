/**
 * 专项检查库（只读）— 页面展示用。
 *
 * 数据源是 wiki-ops-special-checks 内容仓库的 `references/check-items.json`，
 * 由 ops-special-check-manage 技能维护；平台只做只读克隆 + 解析，绝不写回，
 * 避免和技能/AI 的提交打架。执行机侧的运行时同步见
 * ops-all-check/scripts/common/sync_check_items.py（同样指向这个内容仓库）。
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../../config');

let log = { warn: () => {} };
const state = { loading: null, lastSyncAt: 0, lastError: null, revision: '', commitTime: '' };

function cfg() {
    return config.loadSpecialCheckGitConfig().special_check_git;
}

function resolveToken() {
    const c = cfg();
    const env = (c.auth_token_env && process.env[c.auth_token_env])
        || process.env.OPS_WIKI_TOKEN || '';
    if (env) return env;
    if (c.auth_token) return c.auth_token;
    const exp = config.loadExperienceGitConfig().experience_git || {};
    return exp.auth_token || '';
}

function authUrl(url, token) {
    if (!token) return url;
    return String(url).replace('https://',
        `https://oauth2:${encodeURIComponent(token)}@`);
}

function redact(text) {
    return String(text || '').replace(/oauth2:[^@/\s]+@/g, 'oauth2:***@');
}

function git(args, cwd) {
    return new Promise(resolve => {
        execFile('git', args, { cwd, timeout: cfg().timeout_ms, maxBuffer: 16 * 1024 * 1024 },
            (err, stdout, stderr) => resolve({
                ok: !err,
                stdout: String(stdout || ''),
                stderr: String(stderr || (err && err.message) || ''),
            }));
    });
}

/**
 * 同步只读副本。TTL 内直接复用；出错时返回上一次成功的副本（stale=true），
 * 页面照常展示，只在外层提示"可能不是最新"。
 */
async function ensureRepo(force) {
    const c = cfg();
    const dir = c.work_dir;
    if (!force && state.lastSyncAt
        && Date.now() - state.lastSyncAt < c.sync_ttl_seconds * 1000) {
        return { ok: true, cached: true, revision: state.revision,
            commitTime: state.commitTime };
    }
    if (state.loading) return state.loading;

    state.loading = (async () => {
        try {
            const url = authUrl(c.repo_url, resolveToken());
            fs.mkdirSync(path.dirname(dir), { recursive: true });
            if (!fs.existsSync(path.join(dir, '.git'))) {
                if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
                const r = await git(['clone', '--branch', c.branch, '--depth', '1', url, dir]);
                if (!r.ok) throw new Error('clone 失败: ' + redact(r.stderr));
            } else {
                await git(['remote', 'set-url', c.remote || 'origin', url], dir);
                const f = await git(['fetch', '--depth', '1', c.remote || 'origin', c.branch], dir);
                if (!f.ok) throw new Error('fetch 失败: ' + redact(f.stderr));
                await git(['reset', '--hard', `${c.remote || 'origin'}/${c.branch}`], dir);
                await git(['clean', '-fd'], dir);
            }
            const rev = await git(['rev-parse', 'HEAD'], dir);
            const ct = await git(['show', '-s', '--format=%cI', 'HEAD'], dir);
            state.revision = rev.stdout.trim();
            state.commitTime = ct.stdout.trim();
            state.lastSyncAt = Date.now();
            state.lastError = null;
            return { ok: true, cached: false, revision: state.revision,
                commitTime: state.commitTime };
        } catch (e) {
            state.lastError = e.message;
            log.warn && log.warn('[专项检查] 同步仓库失败: ' + e.message);
            if (state.revision) {
                return { ok: true, cached: true, stale: true, error: e.message,
                    revision: state.revision, commitTime: state.commitTime };
            }
            return { ok: false, error: e.message };
        } finally {
            state.loading = null;
        }
    })();
    return state.loading;
}

function toList(v) {
    if (v == null || v === '') return [];
    if (Array.isArray(v)) return v.map(String);
    return String(v).split(/[,，/、]/).map(s => s.trim()).filter(Boolean);
}

function boolVal(v) {
    return v === true || v === '是' || v === 'true' || v === 1 || v === '1';
}

function expectText(v) {
    if (v == null || v === '') return '';
    if (typeof v !== 'object') return String(v);
    if (Array.isArray(v)) {
        return v.map(x => (x && typeof x === 'object' ? JSON.stringify(x) : String(x)))
            .join('\n');
    }
    return Object.entries(v).map(([k, val]) => {
        let text;
        if (Array.isArray(val)) text = val.join('、');
        else if (val && typeof val === 'object') {
            text = Object.entries(val).map(([k2, v2]) => `${k2}: ${v2}`).join('; ');
        } else text = String(val);
        return `${k}: ${text}`;
    }).join('\n');
}

function normalize(item, idx) {
    return {
        id: item['序号'] != null ? String(item['序号']) : String(idx + 1),
        name: item['检查项名称'] || item['名称'] || '',
        description: item['描述'] || '',
        envs: toList(item['环境类型']),
        types: toList(item['测试类型']),
        deps: toList(item['工具依赖']),
        versions: item['适用版本'] || '',
        scope: item['执行范围'] || '',
        commands: item['检查命令'] || item['执行指令'] || '',
        expect: expectText(item['通过条件']),
        fetch: expectText(item['获取方式']),
        download: expectText(item['下载方式'] || item.download),
        precheck: boolVal(item['前置检测']),
        skipReliability: boolVal(item['可靠性测试期间跳过']),
        longRun: boolVal(item['长时运行']),
        timeout: item['超时'] != null ? String(item['超时'])
            : (item['超时秒数'] != null ? String(item['超时秒数']) : ''),
        raw: item,
    };
}

function loadItems() {
    const c = cfg();
    const file = path.join(c.work_dir, c.items_rel_path);
    const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(arr)) throw new Error('check-items.json 不是数组');
    return arr.map(normalize);
}

function init(pool, logger) {
    if (logger) log = logger;
    const router = express.Router();

    /**
     * GET /api/testclaw/special-checks/meta
     * revision、同步时间、条目数，供页面顶部展示。
     */
    router.get('/api/testclaw/special-checks/meta', async (req, res) => {
        try {
            const s = await ensureRepo(false);
            if (!s.ok) {
                return res.status(502).json({ success: false, error: 'REPO_UNAVAILABLE',
                    message: s.error });
            }
            let count = 0;
            try { count = loadItems().length; } catch (e) { /* 数据文件缺失时留 0 */ }
            res.json({
                success: true, revision: s.revision, commitTime: s.commitTime,
                stale: !!s.stale, message: s.error || null, count,
                syncedAt: state.lastSyncAt || null,
            });
        } catch (e) {
            res.status(500).json({ success: false, error: e.message });
        }
    });

    /**
     * POST /api/testclaw/special-checks/sync
     * 强制拉一次远端（页面「刷新」按钮）。
     */
    router.post('/api/testclaw/special-checks/sync', async (req, res) => {
        try {
            const s = await ensureRepo(true);
            if (!s.ok) {
                return res.status(502).json({ success: false, error: 'REPO_UNAVAILABLE',
                    message: s.error });
            }
            res.json({ success: true, revision: s.revision, commitTime: s.commitTime,
                stale: !!s.stale, message: s.error || null, count: loadItems().length });
        } catch (e) {
            res.status(500).json({ success: false, error: e.message });
        }
    });

    /**
     * GET /api/testclaw/special-checks?q=&env=&type=&dep=&skipReliability=
     * 列表。只返回摘要，命令等大字段放详情。
     */
    router.get('/api/testclaw/special-checks', async (req, res) => {
        try {
            const s = await ensureRepo(false);
            if (!s.ok) {
                return res.status(502).json({ success: false, error: 'REPO_UNAVAILABLE',
                    message: s.error });
            }
            let items;
            try {
                items = loadItems();
            } catch (e) {
                return res.status(502).json({ success: false, error: 'ITEMS_UNAVAILABLE',
                    message: e.message });
            }
            const q = String(req.query.q || '').trim().toLowerCase();
            const env = String(req.query.env || '').trim();
            const type = String(req.query.type || '').trim();
            const dep = String(req.query.dep || '').trim();
            const skip = String(req.query.skipReliability || '').trim();

            const list = items.filter(it => {
                if (q && !(`${it.id} ${it.name} ${it.description}`.toLowerCase().includes(q))) return false;
                if (env && !it.envs.includes(env)) return false;
                if (type && !it.types.includes(type)) return false;
                if (dep && !it.deps.includes(dep)) return false;
                if (skip === '1' && !it.skipReliability) return false;
                if (skip === '0' && it.skipReliability) return false;
                return true;
            }).map(it => ({
                id: it.id, name: it.name, description: it.description,
                envs: it.envs, types: it.types, deps: it.deps,
                versions: it.versions, scope: it.scope,
                skipReliability: it.skipReliability,
            }));

            const facets = {
                envs: [...new Set(items.flatMap(it => it.envs))].sort(),
                types: [...new Set(items.flatMap(it => it.types))].sort(),
                deps: [...new Set(items.flatMap(it => it.deps))].sort(),
            };
            res.json({ success: true, items: list, total: items.length, facets,
                revision: s.revision, commitTime: s.commitTime, stale: !!s.stale,
                message: s.error || null, syncedAt: state.lastSyncAt || null });
        } catch (e) {
            res.status(500).json({ success: false, error: e.message });
        }
    });

    /**
     * GET /api/testclaw/special-checks/:id
     * id 是「序号」；找不到时按名称精确匹配。
     */
    router.get('/api/testclaw/special-checks/:id', async (req, res) => {
        try {
            const s = await ensureRepo(false);
            if (!s.ok) {
                return res.status(502).json({ success: false, error: 'REPO_UNAVAILABLE',
                    message: s.error });
            }
            const id = String(req.params.id);
            const items = loadItems();
            const item = items.find(it => it.id === id)
                || items.find(it => it.name === id);
            if (!item) {
                return res.status(404).json({ success: false, error: 'NOT_FOUND',
                    message: `没有序号/名称匹配 ${id} 的专项检查` });
            }
            res.json({ success: true, item, revision: s.revision,
                commitTime: s.commitTime, stale: !!s.stale, message: s.error || null });
        } catch (e) {
            res.status(500).json({ success: false, error: e.message });
        }
    });

    return router;
}

module.exports = { init, ensureRepo, loadItems, normalize, expectText, _state: state };
