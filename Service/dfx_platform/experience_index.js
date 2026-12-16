/**
 * experience_index.js — 经验库索引的**确定性**计算与改写（经验共享方案 · 阶段 3）
 *
 * 为什么单独一个模块：`经验维护.md` 九步里最易错的是「三处索引数字必须一致」。
 * 人工 / AI 维护时这些数字经常对不上（实测：主索引写 3，文件里实际 4 条）。
 * 所以规则是——**数字一律由本模块扫描文件算出，任何调用方不得自己传数字**。
 *
 * 负责：
 *  - 扫描经验库 → 每条经验的分类、运维项、结论类型、运维项覆盖
 *  - 计算六处计数：01-04 简单经验、99 复杂经验、98 临时经验
 *  - 改写三处索引中的数字：主索引 00_经验库索引.md、经验查询.md、
 *    99/00_复杂经验索引.md、98/00_临时经验库索引.md
 *  - 校验：改完后重新扫描，确认所有数字与真实条目数一致
 *
 * 只做"数字与条目的对齐"，**不判断该不该新增经验**（那是合入判定，属于调用方/人）。
 */
const fs = require('fs');
const path = require('path');

// 简单经验文件 → 运维项
const SIMPLE_FILES = [
    { file: '01_测试日志检查经验库.md', check: 'log_check' },
    { file: '02_前台日志检查经验库.md', check: 'oplog_check' },
    { file: '03_告警检查经验库.md', check: 'alert_check' },
    { file: '04_专项检查经验库.md', check: 'special_check' },
];

const EXP_DIR = '00_ops_exp';
const COMPLEX_DIR = `${EXP_DIR}/99_复杂经验库`;
const TEMP_DIR = `${EXP_DIR}/98_临时经验库`;
const MAIN_INDEX = `${EXP_DIR}/00_经验库索引.md`;
const COMPLEX_INDEX = `${COMPLEX_DIR}/00_复杂经验索引.md`;
const TEMP_INDEX = `${TEMP_DIR}/00_临时经验库索引.md`;
const QUERY_FILE = '经验查询.md';

const CONCLUSION_TYPES = ['not_bug', 'known_bug', 'bug', 'pending', 'manual_processing'];

// ---------- 解析 ----------

/** 拆出 `### 经验名称` 条目块（到下一个同级或更高级标题为止）。 */
function splitEntries(markdown) {
    const lines = String(markdown).split('\n');
    const entries = [];
    let cur = null;
    for (const line of lines) {
        if (/^###\s+(?!#)/.test(line)) {
            if (cur) entries.push(cur);
            cur = { name: line.replace(/^###\s+/, '').trim(), lines: [] };
        } else if (/^#{1,2}\s+/.test(line)) {
            if (cur) { entries.push(cur); cur = null; }
        } else if (cur) {
            cur.lines.push(line);
        }
    }
    if (cur) entries.push(cur);
    return entries.map(e => ({ name: e.name, body: e.lines.join('\n') }));
}

/** 从条目正文取 `| **字段** | 值 |` 形式的属性。 */
function attrOf(body, field) {
    const re = new RegExp(`\\|\\s*\\*\\*${field}\\*\\*\\s*\\|\\s*([^|]*?)\\s*\\|`);
    const m = String(body).match(re);
    return m ? m[1].trim() : null;
}

/**
 * 从条目正文取结论类型：解析结论表「结论类型」**列**的取值。
 *
 * 只认表格单元格，不对整行做子串匹配——否则结论描述里的"未恢复"会被当成
 * not_bug（`已恢复` 经验的条件描述），`pending` 又被重复计入。
 */
function conclusionTypesOf(body) {
    const out = [];
    const lines = String(body).split('\n');
    let inConclusion = false;
    let colIdx = -1; // 「结论类型」在表格中的列号
    for (const raw of lines) {
        const line = raw.trim();
        if (/^\*\*结论[:：]?\*\*/.test(line)) { inConclusion = true; continue; }
        if (!inConclusion) continue;
        if (!line.startsWith('|')) {
            if (line && !line.startsWith('>')) inConclusion = false;
            continue;
        }
        const cells = line.split('|').slice(1, -1).map(c => c.trim());
        if (colIdx < 0) {
            colIdx = cells.findIndex(c => c.includes('结论类型'));
            if (colIdx < 0) continue;
            continue;
        }
        if (/^[-:\s]+$/.test(cells.join(''))) continue; // 表头分隔行
        const val = cells[colIdx] || '';
        for (const t of CONCLUSION_TYPES) {
            if (new RegExp(`^${t}$`).test(val)) { out.push(t); break; }
        }
    }
    return out;
}

/** 运维项归一：一条经验可能覆盖多个。 */
function checksOf(body) {
    const raw = attrOf(body, '运维项');
    if (!raw) return [];
    return raw.split(/[,，/、\s]+/).map(s => s.trim()).filter(Boolean);
}

// ---------- 扫描 ----------

/**
 * 扫描经验库目录，返回真实条目与计数。
 * @param {string} expRoot 经验库根（等于 experience_rel_path 指向的目录）
 */
function scan(expRoot) {
    const simple = {};
    const entries = [];
    for (const { file, check } of SIMPLE_FILES) {
        const full = path.join(expRoot, EXP_DIR, file);
        const md = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
        const items = splitEntries(md);
        simple[check] = { file: `${EXP_DIR}/${file}`, count: items.length };
        for (const it of items) {
            entries.push({
                kind: 'simple', file: `${EXP_DIR}/${file}`,
                name: it.name, checks: checksOf(it.body) || [check],
                conclusions: conclusionTypesOf(it.body),
            });
        }
    }

    const complex = scanDir(expRoot, COMPLEX_DIR);
    const temp = scanDir(expRoot, TEMP_DIR);

    for (const it of complex.items) {
        entries.push({ kind: 'complex', file: it.file, name: it.name,
                       checks: checksOf(it.body), conclusions: conclusionTypesOf(it.body) });
    }
    for (const it of temp.items) {
        entries.push({ kind: 'temp', file: it.file, name: it.name,
                       checks: checksOf(it.body), conclusions: conclusionTypesOf(it.body),
                       expireTime: it.expireTime });
    }

    const conclusionDist = {};
    for (const t of CONCLUSION_TYPES) conclusionDist[t] = 0;
    for (const e of entries) {
        for (const t of new Set(e.conclusions)) conclusionDist[t] += 1;
    }

    return {
        simple,
        complex: { count: complex.items.length, items: complex.items },
        temp: { count: temp.items.length, items: temp.items },
        conclusionDist,
        entries,
    };
}

/**
 * 扫描 99/98 目录：一个 .md 一条经验（排除 00_*索引.md）。
 * 临时经验额外解析头部 `expire_time:`。
 */
function scanDir(expRoot, relDir) {
    const dir = path.join(expRoot, relDir);
    const items = [];
    if (!fs.existsSync(dir)) return { items };
    for (const name of fs.readdirSync(dir).sort()) {
        if (!name.endsWith('.md')) continue;
        if (name.startsWith('00_')) continue; // 索引文件
        const full = path.join(dir, name);
        const md = fs.readFileSync(full, 'utf8');
        const expire = md.match(/^---[\s\S]*?expire_time:\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/m);
        const firstH3 = md.match(/^###\s+(.+)$/m);
        items.push({
            file: `${relDir}/${name}`,
            name: (firstH3 ? firstH3[1] : name.replace(/\.md$/, '')).trim(),
            body: md,
            expireTime: expire ? expire[1] : null,
        });
    }
    return { items };
}

// ---------- 索引改写 ----------

/**
 * 改写主索引 `00_经验库索引.md`：四行简单经验计数 + 复杂经验计数 + 结论分布。
 * 做法是按"行内已知标识"定位后替换数字，不改表格结构与其他说明文字。
 */
function rewriteMainIndex(expRoot, stats) {
    const full = path.join(expRoot, MAIN_INDEX);
    if (!fs.existsSync(full)) return null;
    let md = fs.readFileSync(full, 'utf8');

    for (const { file, check } of SIMPLE_FILES) {
        const n = stats.simple[check].count;
        // 形如：| [01_log_check经验库.md](01_测试日志检查经验库.md) | log_check (日志检查) | 3 |
        md = replaceCountInRow(md, file, n);
    }
    md = replaceCountInRow(md, '99_复杂经验库/00_复杂经验索引.md', stats.complex.count);
    for (const t of CONCLUSION_TYPES) {
        md = replaceConclusionRow(md, t, stats.conclusionDist[t]);
    }
    fs.writeFileSync(full, md, 'utf8');
    return full;
}

/**
 * 改写 `经验查询.md` 的「完整经验清单」与「结论类型分布」。
 * 只动这两个表里的数字，场景化查找指南由人的判断决定，脚本不臆改。
 */
function rewriteQueryFile(expRoot, stats) {
    const full = path.join(expRoot, QUERY_FILE);
    if (!fs.existsSync(full)) return null;
    let md = fs.readFileSync(full, 'utf8');

    for (const { check } of SIMPLE_FILES) {
        md = replaceQueryCountRow(md, check, `${stats.simple[check].count} 条`);
    }
    md = replaceQueryCountRow(md, 'complex', `${stats.complex.count} 条`);
    md = replaceQueryCountRow(md, 'temp', '动态');

    // 结论类型分布表：| not_bug | 33 | 说明 |
    const lines = md.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^\|\s*(not_bug|known_bug|bug|pending|manual_processing)\s*\|/);
        if (!m) continue;
        const n = String(stats.conclusionDist[m[1]]);
        lines[i] = lines[i].replace(
            /^(\|\s*(?:not_bug|known_bug|bug|pending|manual_processing)\s*\|\s*)([^|]*?)(\s*\|)/,
            (_all, pre, cell, post) => {
                if (cell.trim() === n) return `${pre}${cell}${post}`;
                const pad = Math.max(0, cell.length - n.length);
                return `${pre}${n}${' '.repeat(pad)}${post}`;
            });
    }
    fs.writeFileSync(full, lines.join('\n'), 'utf8');
    return full;
}

/** 改写复杂经验索引：文档列表（新增/删除的 .md 行）、运维项覆盖计数。 */
function rewriteComplexIndex(expRoot, stats) {
    const full = path.join(expRoot, COMPLEX_INDEX);
    if (!fs.existsSync(full)) return null;
    let md = fs.readFileSync(full, 'utf8');

    md = syncDocTable(md, stats.complex.items);
    // 运维项覆盖要用已解析出 checks 的条目（stats.complex.items 只有原始文件信息）
    md = syncCheckCoverage(md, stats.entries.filter(e => e.kind === 'complex'));
    fs.writeFileSync(full, md, 'utf8');
    return full;
}

/** 改写临时经验索引：文档列表（含过期时间）。 */
function rewriteTempIndex(expRoot, stats) {
    const full = path.join(expRoot, TEMP_INDEX);
    if (!fs.existsSync(full)) return null;
    let md = fs.readFileSync(full, 'utf8');
    md = syncTempDocTable(md, stats.temp.items);
    fs.writeFileSync(full, md, 'utf8');
    return full;
}

// ---------- 表格行操作 ----------

/** 在表格中找"包含这个文件链接"的行，把最后一个单元格的数字换成 n。 */
function replaceCountInRow(md, fileHint, n) {
    const lines = md.split('\n');
    // 简化处理：链接目标或显示名里含文件名主干的行（取第一段能唯一识别的）
    const stem = fileHint.split('/').pop();
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith('|')) continue;
        if (!lines[i].includes(stem) && !lines[i].includes(stem.replace(/\.md$/, ''))) {
            // 主索引里显示名可能是 01_log_check经验库.md，而链接目标是 01_测试日志检查经验库.md
            const simple = SIMPLE_FILES.find(s => s.file === stem);
            if (!(simple && lines[i].includes(simple.check) && lines[i].includes('经验库'))) continue;
        }
        const cells = lines[i].split('|');
        // cells[0] 和最后一项是空串（行首尾的 |）
        if (cells.length < 4) continue;
        cells[cells.length - 2] = ` ${n} `;
        lines[i] = cells.join('|');
        return lines.join('\n');
    }
    return md;
}

/** 主索引结论分布表：| not_bug | 说明 | 31 | */
function replaceConclusionRow(md, type, n) {
    const lines = md.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(new RegExp(`^\\|\\s*${type}\\s*\\|`));
        if (!m) continue;
        const cells = lines[i].split('|');
        if (cells.length < 4) continue;
        cells[cells.length - 2] = ` ${n} `;
        lines[i] = cells.join('|');
        return lines.join('\n');
    }
    return md;
}

/**
 * 经验查询清单表：| log_check | 3 条 | [[...]] |
 * 只替换数字本身，**保留原有空白对齐**（人工排的表格不该因数字变化整行变形）。
 */
function replaceQueryCountRow(md, key, value) {
    const lines = md.split('\n');
    const re = new RegExp(`^(\\|\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\|\\s*)([^|]*?)(\\s*\\|)`);
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(re);
        if (!m) continue;
        if (m[2].trim() === value) return md;        // 已一致 → 完全不动
        lines[i] = lines[i].replace(re, (_all, pre, cell, post) => {
            const pad = Math.max(0, cell.length -String(value).length);
            return `${pre}${value}${' '.repeat(pad)}${post}`;
        });
        return lines.join('\n');
    }
    return md;
}

/** 复杂经验索引的文档列表：以实际文件为准增删行（保留运维项列）。 */
function syncDocTable(md, items) {
    const lines = md.split('\n');
    const start = findTableHeader(lines, 0, '文档');
    if (start < 0) return md;
    const end = tableEnd(lines, start);

    const existing = new Map();
    for (let i = start + 2; i < end; i++) {
        const m = lines[i].match(/^\|\s*\[([^\]]+)\]\(([^)]+)\)\s*\|([^|]*)\|/);
        if (m) existing.set(m[2], { name: m[1], checks: m[3].trim(), line: lines[i] });
    }

    const rows = [];
    for (const it of items) {
        const name = it.file.split('/').pop();
        const prev = existing.get(name);
        const checks = it.checks && it.checks.length ? it.checks.join(', ') : (prev ? prev.checks : '');
        if (prev && normalizeRow(prev.checks) === normalizeRow(checks)) {
            rows.push(prev.line);          // 内容未变 → 原样保留（含空白对齐）
        } else {
            rows.push(`| [${name}](${name}) | ${checks} | 1 |`);
        }
    }
    lines.splice(start + 2, end - (start + 2), ...rows);
    return lines.join('\n');
}

/** 归一化单元格文本，用于判断"内容是否变化"（忽略空白差异）。 */
function normalizeRow(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
}

/** 临时经验索引的文档列表：含过期时间列。 */
function syncTempDocTable(md, items) {
    const lines = md.split('\n');
    const start = findTableHeader(lines, 0, '文档');
    if (start < 0) return md;
    const end = tableEnd(lines, start);

    const existing = new Map();
    for (let i = start + 2; i < end; i++) {
        const m = lines[i].match(/^\|\s*\[([^\]]+)\]\(([^)]+)\)\s*\|([^|]*)\|([^|]*)\|(.*)\|/);
        if (m) existing.set(m[2], { checks: m[3].trim(), expire: m[4].trim(),
                                    desc: m[5].trim(), line: lines[i] });
    }

    const rows = [];
    for (const it of items) {
        const name = it.file.split('/').pop();
        const prev = existing.get(name);
        const checks = prev ? prev.checks : '所有检查项';
        const desc = prev ? prev.desc : '';
        const expire = it.expireTime || '—';
        if (prev && prev.line && prev.expire === expire) {
            rows.push(prev.line);
        } else {
            rows.push(`| [${name}](${name}) | ${checks} | ${expire} | ${desc} |`);
        }
    }
    lines.splice(start + 2, end - (start + 2), ...rows);
    return lines.join('\n');
}

/** 复杂经验索引的「运维项覆盖」表。 */
function syncCheckCoverage(md, items) {
    const counts = {};
    for (const it of items) {
        for (const c of new Set(it.checks || [])) counts[c] = (counts[c] || 0) + 1;
    }
    const lines = md.split('\n');
    const head = lines.findIndex(l => /^##\s*运维项覆盖/.test(l));
    if (head < 0) return md;
    const start = findTableHeader(lines, head, '运维项');
    if (start < 0) return md;
    const end = tableEnd(lines, start);

    // 用真实统计重建；已有且数字一致的行原样保留（避免无意义 diff）
    const existing = new Map();
    for (let i = start + 2; i < end; i++) {
        const m = lines[i].match(/^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|/);
        if (m) existing.set(m[1], { count: m[2], line: lines[i] });
    }
    const rows = Object.keys(counts).sort().map(c => {
        const prev = existing.get(c);
        const want = `${counts[c]} 条`;
        if (prev && prev.count === want) return prev.line;
        return `| ${c} | ${want} |`;
    });
    lines.splice(start + 2, end - (start + 2), ...rows);
    return lines.join('\n');
}

/**
 * 在 from 之后找表格起始行：命中 columnName 列，且下一行是 |---|---| 分隔行。
 * 不这样校验的话，会把数据行当成表头（曾导致运维项覆盖表被清空）。
 */
function findTableHeader(lines, from, columnName) {
    for (let i = from; i < lines.length; i++) {
        if (!lines[i].startsWith('|')) continue;
        if (!new RegExp(`\\|\\s*${columnName}\\s*\\|`).test(lines[i])) continue;
        const next = lines[i + 1] || '';
        if (/^\|[\s:|-]+\|$/.test(next.trim()) && next.includes('-')) return i;
    }
    return -1;
}

/** 表格数据区结束位置（第一个非表格行）。 */
function tableEnd(lines, headerIdx) {
    let end = headerIdx + 2;
    while (end < lines.length && lines[end].trim().startsWith('|')) end++;
    return end;
}

// ---------- 过期临时经验 ----------

/**
 * 找出已过期的临时经验（expire_time < today）。
 * 只返回清单，**不删除**——删除由调用方显式执行（可审计）。
 */
function findExpired(stats, today = new Date()) {
    const todayStr = today.toISOString().slice(0, 10);
    return stats.temp.items
        .filter(it => it.expireTime && it.expireTime < todayStr)
        .map(it => ({ file: it.file, name: it.name, expireTime: it.expireTime }));
}

// ---------- 总入口 ----------

/**
 * 把三处索引（及主索引、查询文件）全部对齐到磁盘真实状态。
 * @returns {{stats, changed:string[], expired:Array}}
 */
function syncAllIndexes(expRoot) {
    const stats = scan(expRoot);
    const changed = [];
    for (const fn of [rewriteMainIndex, rewriteQueryFile, rewriteComplexIndex, rewriteTempIndex]) {
        const rel = rewriteIfChanged(fn, expRoot, stats);
        if (rel) changed.push(rel);
    }
    return { stats, changed, expired: findExpired(stats) };
}

/**
 * 只在内容真的变化时落盘：索引里的表格空白对齐是人工排的，
 * 数字没变就不该产生 "仅空白差异" 的无意义 commit。
 */
function rewriteIfChanged(fn, expRoot, stats) {
    const fileOf = {
        [rewriteMainIndex.name]: MAIN_INDEX,
        [rewriteQueryFile.name]: QUERY_FILE,
        [rewriteComplexIndex.name]: COMPLEX_INDEX,
        [rewriteTempIndex.name]: TEMP_INDEX,
    }[fn.name];
    if (!fileOf) return null;
    const full = path.join(expRoot, fileOf);
    if (!fs.existsSync(full)) return null;
    const before = fs.readFileSync(full, 'utf8');
    fn(expRoot, stats);
    const after = fs.readFileSync(full, 'utf8');
    if (before === after) return null;
    return fileOf.split(path.sep).join('/');
}

/**
 * 校验：重新扫描，把索引里记录的数字与真实条目数逐一比对。
 * @returns {{ok:boolean, mismatches:Array<{where,recorded,actual}>}}
 */
function verifyIndexes(expRoot) {
    const stats = scan(expRoot);
    const mismatches = [];
    const check = (where, file, records) => {
        if (!fs.existsSync(file)) return;
        const md = fs.readFileSync(file, 'utf8');
        for (const { key, actual } of records) {
            const recorded = extractCount(md, key);
            if (recorded != null && recorded !== actual) {
                mismatches.push({ where, key, recorded, actual });
            }
        }
    };

    const mainFull = path.join(expRoot, MAIN_INDEX);
    check('main_index', mainFull, [
        ...SIMPLE_FILES.map(s => ({ key: s.check, actual: stats.simple[s.check].count })),
        { key: 'complex', actual: stats.complex.count },
    ]);

    const queryFull = path.join(expRoot, QUERY_FILE);
    const qmd = fs.existsSync(queryFull) ? fs.readFileSync(queryFull, 'utf8') : '';
    for (const s of SIMPLE_FILES) {
        const recorded = extractQueryCount(qmd, s.check);
        if (recorded != null && recorded !== stats.simple[s.check].count) {
            mismatches.push({ where: 'query_file', key: s.check,
                              recorded, actual: stats.simple[s.check].count });
        }
    }
    const qc = extractQueryCount(qmd, 'complex');
    if (qc != null && qc !== stats.complex.count) {
        mismatches.push({ where: 'query_file', key: 'complex', recorded: qc,
                          actual: stats.complex.count });
    }

    const complexItems = stats.complex.items.length;
    const cmd = fs.existsSync(path.join(expRoot, COMPLEX_INDEX))
        ? fs.readFileSync(path.join(expRoot, COMPLEX_INDEX), 'utf8') : '';
    const listed = (cmd.match(/^\|\s*\[[^\]]+\]\([^)]+\)\s*\|/gm) || []).length;
    if (cmd && listed !== complexItems) {
        mismatches.push({ where: 'complex_index', key: 'doc_rows',
                          recorded: listed, actual: complexItems });
    }

    return { ok: mismatches.length === 0, mismatches };
}

/** 从主索引的行里取数字：优先精确 check 列，再退回文件名。 */
function extractCount(md, key) {
    const lines = md.split('\n');
    const sample = SIMPLE_FILES.find(s => s.check === key);
    for (const line of lines) {
        if (!line.startsWith('|')) continue;
        if (sample && line.includes(sample.file.split('/').pop())) {
            return lastNumberCell(line);
        }
        if (key === 'complex' && line.includes('99_复杂经验库')) {
            return lastNumberCell(line);
        }
    }
    return null;
}

function extractQueryCount(md, key) {
    const lines = md.split('\n');
    for (const line of lines) {
        if (!new RegExp(`^\\|\\s*${key}\\s*\\|`).test(line)) continue;
        const cells = line.split('|');
        if (cells.length < 4) return null;
        const m = cells[2].match(/(\d+)/);
        return m ? Number(m[1]) : null;
    }
    return null;
}

function lastNumberCell(line) {
    const cells = line.split('|');
    const raw = cells[cells.length - 2] || '';
    const m = raw.match(/(\d+)/);
    return m ? Number(m[1]) : null;
}

module.exports = {
    SIMPLE_FILES, EXP_DIR, COMPLEX_DIR, TEMP_DIR, MAIN_INDEX, COMPLEX_INDEX,
    TEMP_INDEX, QUERY_FILE, CONCLUSION_TYPES,
    scan, scanDir, splitEntries, attrOf, conclusionTypesOf,
    syncAllIndexes, verifyIndexes, findExpired,
};
