#!/usr/bin/env node
'use strict';
/**
 * qianliu-td 统一 CLI 入口
 *
 * 所有 API 函数均可通过此文件直接从命令行调用：
 *   node cli.js <action> [positional_args...] [flags...]
 *
 * 长文本参数（desc/comment/fields）通过 --xxx-file/--xxx-stdin 传入，
 * 避免 shell 转义问题。
 *
 * 字段定义与判定表详见 references/defect-fields.md
 */

const path = require('path');
const os   = require('os');
const fs   = require('fs');
const { createApi } = require(path.join(os.homedir(), '.claude/skills/qianliu-td/scripts/td_api'));
const tdCache = require(path.join(os.homedir(), '.claude/skills/qianliu-td/scripts/td-cache'));

const TEMPLATES_DIR = path.join(os.homedir(), '.claude/skills/qianliu-td/templates');

// ── 产品访问 memory 维护 ─────────────────────────────────────
// 见 research/td-403-gateway-findings.md 第 208-225 行"产品访问 memory 维护"段。
// skill 在任何用 product-id 的 action 后主动维护这份清单，
// 下次主人提单时跑 list-accessed-products 看已访问产品选 ID。
// 只存 product_id + 产品名，不存选项快照/日期/标记，访问过的都记录不主动淘汰。
//
// 存 ~/.qianliu/ 用户配置目录（跟 token 一起），跨项目共享——主人原话"更多的
// 还是要跨项目共享这个记忆"。skill 自己读自己写，维护职责不变。JSON 格式跟
// 同目录 config.json 一致，易解析，无需 frontmatter。
const ACCESSED_PRODUCTS_FILE = path.join(os.homedir(), '.qianliu/accessed-products.json');

// 读 JSON 清单，返回 [{ product_id, name }, ...]。文件不存在或解析失败 → null。
function readAccessedProducts() {
  try {
    const data = JSON.parse(fs.readFileSync(ACCESSED_PRODUCTS_FILE, 'utf8'));
    if (!Array.isArray(data)) return null;
    return data.filter(x => x && Number.isFinite(Number(x.product_id)));
  } catch { return null; }
}

// fire-and-forget：失败时静默 stderr warning，绝不阻塞主 action。
// 已存在 product_id 跳过（不重复追加）；旧 name 为空且新 name 非空则更新 name。
// 文件不存在 → 初始化 JSON 数组再追加。
function rememberProduct(productId, productName) {
  try {
    if (productId == null) return;
    const pid = Number(productId);
    if (!Number.isFinite(pid)) return;
    const name = productName == null ? '' : String(productName);

    let list = readAccessedProducts() || [];
    const existing = list.find(x => Number(x.product_id) === pid);
    if (existing) {
      if (name !== '' && (existing.name || '') === '') {
        existing.name = name;
        fs.writeFileSync(ACCESSED_PRODUCTS_FILE, JSON.stringify(list, null, 2) + '\n', 'utf8');
      }
      return;
    }
    list.push({ product_id: pid, name });
    fs.writeFileSync(ACCESSED_PRODUCTS_FILE, JSON.stringify(list, null, 2) + '\n', 'utf8');
  } catch (e) {
    console.error(`[warn] rememberProduct: 维护 memory 失败（不阻塞主流程）: ${e.message}`);
  }
}

// ── 模板加载与解析 ────────────────────────────────────────────
// 模板 MD 文件含 frontmatter（YAML）+ 用户填写区（markdown）
// 简单 YAML 解析：只支持本 skill 模板用到的格式（key: value / key: [list] / key: {nested}）

function parseTemplateFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return { fields: {}, trigger_keywords: [] };
  const yaml = m[1];
  const result = { fields: {}, trigger_keywords: [] };
  let currentKey = null;
  let inFields = false;
  for (const line of yaml.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    // top-level key: value
    const topMatch = line.match(/^([a-z_]+):\s*(.*)$/);
    if (topMatch && !line.startsWith(' ')) {
      const key = topMatch[1];
      const val = topMatch[2].trim();
      currentKey = key;
      inFields = false;
      if (key === 'fields') {
        inFields = true;
        continue;
      }
      if (val === '' || val === '[]') {
        result[key] = [];
      } else if (val.startsWith('[') && val.endsWith(']')) {
        result[key] = val.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      } else if (val.startsWith('{') || val.includes('{')) {
        // 内联 JSON 对象，用 eval 简单解析（模板受信）
        try { result[key] = eval('(' + val + ')'); } catch { result[key] = val; }
      } else {
        result[key] = val.replace(/^["']|["']$/g, '');
      }
    } else if (line.startsWith('  - ') && currentKey === 'trigger_keywords') {
      result.trigger_keywords.push(line.slice(4).trim().replace(/^["']|["']$/g, ''));
    } else if (inFields && line.startsWith('  ')) {
      // fields 下的子字段，格式：  key: { id: ..., name: ... }
      const fMatch = line.match(/^\s+([a-z_0-9]+):\s*(.*)$/);
      if (fMatch) {
        const fk = fMatch[1];
        const fv = fMatch[2].trim();
        try { result.fields[fk] = eval('(' + fv + ')'); } catch { result.fields[fk] = fv.replace(/^["']|["']$/g, ''); }
      }
    }
  }
  return result;
}

function loadTemplate(name) {
  const file = path.join(TEMPLATES_DIR, `${name}.md`);
  if (!fs.existsSync(file)) {
    throw new Error(`模板不存在: ${name}（可用 cli.js list-templates 查询）`);
  }
  const text = fs.readFileSync(file, 'utf8');
  const meta = parseTemplateFrontmatter(text);
  return { name, ...meta, file };
}

function listTemplatesMeta() {
  if (!fs.existsSync(TEMPLATES_DIR)) return [];
  return fs.readdirSync(TEMPLATES_DIR)
    .filter(f => f.endsWith('.md') && f !== 'README.md')
    .map(f => {
      const text = fs.readFileSync(path.join(TEMPLATES_DIR, f), 'utf8');
      const meta = parseTemplateFrontmatter(text);
      return {
        name: meta.template || f.replace(/\.md$/, ''),
        display_name: meta.display_name || meta.template || f,
        trigger_keywords: meta.trigger_keywords || [],
        description: meta.description || '',
        file: f,
      };
    });
}

// ── save-template / delete-template 支持 ──────────────────────

// 内置模板白名单，禁止删除
const PROTECTED_TEMPLATES = ['standard', 'online_issue', 'qianliu_0730'];

// 模板可保留字段白名单——只把 TD 系统认的可复用字段写进模板，单次性字段（key/id/summary/desc/status/reporter/created_at 等）一律剥离。
// 实测参照 qianliu_0730.md 的 fields 段 + references/defect-fields.md 字段定义。
const TEMPLATE_FIELD_WHITELIST = [
  'product',                    // 产品 ID（int）
  'defect_type',                // 缺陷质量属性（string 裸值如 defect_type1）
  'severity',                   // 严重性（string 裸值如 severity3）
  'priority',                   // 优先级（string 如 High）
  'discovery_way',              // 发现方式（int）
  'discoverer_role',            // 发现人角色（int）
  'custom_field_10002',         // 漏测类型（int）
  'custom_field_10292',         // 问题提出人（input 字段，工号+姓名直传）
  'custom_field_10371',         // 缺陷类型-新（int）
  'custom_field_10768',         // 是否一键故障采集（CP 必填，int）
  'is_reappear',                // 可重现（string 如 "1"）
  'case_analysis',              // 用例关联类型（int）
  'ipd_project',                // IPD 项目 ID（int）
  'td_v2_version',               // TD 版本（int）
  'version',                    // 团队（int）
  'discover_stage',             // 团队迭代（int）
  'func_module',                 // 功能模块（int 或 cascader 路径）
  'project_discovery_stage',    // 项目发现阶段（int）
  'workflow',                   // 工作流 ID（int）
  'assigner',                   // 指派给（int user id）
  'requirementRelated',         // 是否关联需求（string 如 notshow）
  'caseRelated',                // 是否关联用例（string 如 notshow）
  'icare_defect_id',            // iCare 缺陷 ID（string）
  'icare_defect_no',            // iCare 缺陷编号（string）
];

function pickTemplateFields(rawFields) {
  const out = {};
  for (const k of TEMPLATE_FIELD_WHITELIST) {
    const v = rawFields[k];
    if (v === undefined || v === null || v === '') continue;
    // TD 网关返回 fields 是嵌套 dict（{id, name, key, ...}），但 create-defect 要求裸值
    // （详见 SKILL.md Gotchas "字段值必须用 int/string 裸值，dict 包裹触发误导性 403"）。
    // 抽模板时统一剥成裸值：dict 取 id（int）或 key（string）；string/number/int 直传。
    if (typeof v === 'object') {
      // input 字段（如 custom_field_10292）在原始 TD 里就是 string，不走此分支
      if (v.id !== undefined && v.id !== null) {
        out[k] = v.id;
      } else if (v.key !== undefined && v.key !== null) {
        out[k] = v.key;
      } else if (v.value !== undefined && v.value !== null) {
        out[k] = v.value;
      }
      // 其他 dict（无 id/key/value）跳过，避免写空对象进模板
    } else {
      out[k] = v;
    }
  }
  return out;
}

function renderTemplateMd({ name, displayName, trigger, description, sourceTd, fields }) {
  const triggerList = (trigger || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => `  - ${s}`)
    .join('\n');
  const desc = description || `自动从 TD${sourceTd} 抽取生成的模板`;
  const dm = displayName || name;

  // 字段表
  const fieldRows = Object.entries(fields)
    .map(([k, v]) => `| ${k} | ${typeof v === 'string' ? `"${v}"` : v} |`)
    .join('\n');

  // frontmatter fields 段
  const fieldsYaml = Object.entries(fields)
    .map(([k, v]) => {
      if (typeof v === 'string') return `  ${k}: "${v}"`;
      if (typeof v === 'boolean' || typeof v === 'number') return `  ${k}: ${v}`;
      return `  ${k}: ${JSON.stringify(v)}`;
    })
    .join('\n');

  return `---
template: ${name}
display_name: ${dm}
trigger_keywords:
${triggerList || '  - ' + name}
description: ${desc}
source_td: ${sourceTd}
fields:
${fieldsYaml}
---

# ${dm}

**适用场景**：${desc}

**模板来源**：自动从 TD${sourceTd} 抽取生成（cli.js save-template 于 ${new Date().toISOString().slice(0, 10)}）。如需手动调整字段，直接编辑本文件 frontmatter 的 fields 段。

**Agent 弹窗问这些字段**（模板未预填）：

- \`summary\` —— 缺陷标题（必填，规范要求 30 字内客户化场景化语言）
- \`desc\` —— 详细描述（必填，HTML 格式：行内换行 \`<br/>\`，缩进 \`&nbsp;\`，段落间空一行）

**模板预填字段**（不弹窗问，直接用）：

| 字段 | 预填值 |
|------|--------|
${fieldRows || '| (空) |'}

**使用方式**：

\`\`\`bash
# 用本模板提单（只传 summary + desc + confirm）
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \\
  --template ${name} \\
  --product-id ${fields.product || '<产品ID>'} \\
  --summary "缺陷标题" --desc-file /tmp/desc.html \\
  --confirm yes

# 覆盖指定字段（如改指派人/功能模块）—— fields-file 优先级最高
echo '{"assigner": <新user_id>}' > /tmp/override.json
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \\
  --template ${name} \\
  --product-id ${fields.product || '<产品ID>'} \\
  --summary "缺陷标题" --desc-file /tmp/desc.html \\
  --fields-file /tmp/override.json \\
  --confirm yes
\`\`\`

**字段优先级**（高→低）：

1. 用户 \`--fields-file\` 显式传的字段（覆盖一切）
2. cli.js 便捷模式 flag（\`--severity\`、\`--assigner-id\` 等）
3. 模板预填字段（本模板预填 ${Object.keys(fields).length} 个字段）
4. cli.js DEFAULTS 兜底
`;
}

// ── 参数解析 ──────────────────────────────────────────────────

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      // 布尔特例：--xxx-stdin
      if (arg.endsWith('-stdin')) {
        flags[key] = true;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
    i++;
  }

  return { positional, flags };
}

// ── 读取长文本（文件或 stdin） ────────────────────────────────

async function readText(source, stdinFlag) {
  if (source) {
    return fs.readFileSync(source, 'utf8');
  }
  if (stdinFlag) {
    return new Promise((resolve) => {
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', chunk => data += chunk);
      process.stdin.on('end', () => resolve(data));
      process.stdin.resume();
    });
  }
  return '';
}

function readJsonFile(source, stdinFlag) {
  if (source) {
    return JSON.parse(fs.readFileSync(source, 'utf8'));
  }
  if (stdinFlag) {
    return new Promise((resolve, reject) => {
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', chunk => data += chunk);
      process.stdin.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error(`stdin JSON 解析失败: ${e.message}`)); }
      });
      process.stdin.resume();
    });
  }
  return null;
}

// ── 静态默认值（提单便捷模式用） ──────────────────────────────
// 字段定义和判定表详见 references/defect-fields.md
// 实测 2026-07-23：字段值必须用 int/string 裸值（option_key 直传），
// 不能用 dict {id,name} 包裹——dict 包裹会触发误导性 403 "无权限"。
// 见 research/td-403-gateway-findings.md 实测 1+2。

const DEFAULTS = {
  is_reappear:         '1',              // 可重现=是（string 裸值）
  custom_field_10002:  10931,            // 漏测类型=非漏测（int 裸值）
  discovery_way:       10007,            // 发现方式=测试执行-非自动化（int 裸值，网关 2026-07-23 实测：10007=测试执行-非自动化，10032=外部转入-中台发布上车前）
  discoverer_role:     10002,            // 发现人角色=开发（int 裸值）
  defect_type:         'defect_type1',   // 缺陷质量属性=功能（string 裸值）
  severity:            'severity3',      // 严重性=P3（string 裸值）
  case_analysis:       10002,            // 用例关联类型=无用例（int 裸值，实测可用）
  // 以下字段不写死默认值（不同产品选项 id 可能不同，需查或用户传）：
  // - custom_field_10768（是否一键故障采集）：TestDemo 非必填、CP 必填，按产品动态探测
  // - defect_category（缺陷类型）：非必填，用户按需传
  // - workflow：不同产品 id 不同，cli.js create-defect 时按 product_id 调 listWorkflows 找"标准流程"
  // status 不填，系统默认 new，流程自动变迁
};

// ── 系统级必填字段补丁清单 ────────────────────────────────────
// ponytail: workaround，root cause 在网关侧（/product/{id}/defect_create_screen 漏返回
// 系统级字段），本仓不能改网关。退役路径：网关若修复 create_screen 漏返回，此清单可删除
// ——以字段差集自检触发（list-required-fields 输出含网关返回字段，差集非空即网关仍漏返回）。
//
// 实测 TestDemo 10000 + CP 10034 两产品表单都必填但网关 create_screen 接口漏返回的
// 字段——这些是 TD 系统级字段（非产品 custom_fields），网关 create_screen 只返回产品
// custom_fields。两产品漏返回的 11 个字段完全一致，跨产品通用，按主人"对比 testdemo
// 和 cp，相同的可以记录"原则记入此清单。Agent 提单时除 list-required-fields 拉到的产品
// custom_fields，还要补问这 11 个系统级字段。不同产品如果未来发现系统级字段差异
// （如某些产品某些字段非必填），按产品 ID 例外配置。
const SYSTEM_REQUIRED_FIELDS = [
  { field_key: 'version',                 name: '团队',            field_type: 'select' },
  { field_key: 'discover_stage',          name: '团队迭代',         field_type: 'select' },
  { field_key: 'workflow',                name: '工作流',          field_type: 'select' },
  { field_key: 'caseRelated',             name: '是否关联用例',     field_type: 'select' },
  { field_key: 'requirementRelated',      name: '是否关联需求',     field_type: 'select' },
  { field_key: 'assigner',                name: '指派给',          field_type: 'select' },
  { field_key: 'severity',                name: '严重性',          field_type: 'select' },
  { field_key: 'project_discovery_stage', name: '项目发现阶段',    field_type: 'select' },
  { field_key: 'func_module',             name: '功能模块',        field_type: 'cascader' },
  { field_key: 'custom_field_10002',      name: '漏测类型',        field_type: 'select' },
  { field_key: 'is_reappear',             name: '可重现',          field_type: 'select' },
];

// ── 联动字段映射（实测页面真实请求 body 得出，2026-07-23） ──────
// ponytail: 联动 key 名跟 field_key 不一致（td_v2_version 字段对应联动 body key 是 td_version_v2_id
// 不是 td_v2_version_id），是网关历史命名遗留。退役路径：网关若统一字段命名后此映射需更新。
//
// 实测：选了 td_v2_version 后 version（团队）选项变空——td_version_v2_id=8084 下 version=0
// 个选项，提不了单。func_module 联动 version_id 但选项太多（97个团队）不预扫，等用户选后再探。
const LINKAGE_PARENT_TO_CHILD = [
  { parent: 'td_v2_version', parent_body_key: 'td_version_v2_id', child: 'version' },
  // func_module 联动 version_id 不预扫：version 选项数大（97）× 每次 API = 97 次调用，不划算
  // 等用户选定 version 后由 validateRequiredFields 在 create-defect 时校验 func_module 是否空
];

// 预扫联动：对每个父字段选项探子字段，子空则剔父选项（避免展示提不了单的选项）
// 仅对必填字段预扫（联动父字段在 required 列表里才扫）
// ponytail: 父选项超过 10 个不预扫——避免 N 次 API 触发 429 rate limit。
// 调用方需要先传 ipd_project_id 缩小父选项范围（如 td_v2_version 应在选定 ipd_project 后预扫）
// 黑名单：子空验证过的父选项写入 linkage-blacklist.json，下次 list-required-fields
// 直接按黑名单剔除，不再探测（避免重复 N 次 API 触发 429）。
async function preScanLinkage(api, productId, withOpts, linkageCtx = {}) {
  for (const link of LINKAGE_PARENT_TO_CHILD) {
    const parentField = withOpts.find(f => f.field_key === link.parent);
    if (!parentField || !parentField.options || parentField.options.length === 0) continue;
    if (parentField.options.length > 10) {
      parentField.options_skipped_linkage = `父选项 ${parentField.options.length} 个超 10 上限不预扫（避免 429），先选定其他字段缩小父选项范围`;
      continue;
    }
    const childField = withOpts.find(f => f.field_key === link.child);
    if (!childField) continue; // 子字段非必填则不预扫

    const kept = [];
    let removedCount = 0;
    const removedIds = [];
    for (const opt of parentField.options) {
      try {
        const ctx = { ...linkageCtx, [link.parent_body_key]: opt.id };
        const r = await api.getFieldOptions(productId, [link.child], ctx);
        const childOpts = (r[0] && r[0].options) || [];
        if (childOpts.length > 0) {
          kept.push(opt); // 子有选项 → 保留父选项
        } else {
          removedCount++;
          removedIds.push(opt.id); // 子空 → 验证不可达，写黑名单
        }
        await new Promise(r => setTimeout(r, 200)); // 退避避免 429
      } catch (e) {
        kept.push(opt); // 探测失败保留（不误删，不写黑名单——429 退避中网关抖动可能误判空）
      }
    }
    parentField.options = kept;
    parentField.options_removed_by_linkage = removedCount;
    parentField.options_linkage_child = link.child;
    // 写入黑名单（永久缓存，--refresh 清空）
    if (removedIds.length > 0) {
      try {
        tdCache.appendLinkageBlacklist(productId, link.parent, removedIds);
      } catch (e) { /* 黑名单写失败不阻塞主流程 */ }
    }
  }
  return withOpts;
}

// 合并产品 custom_fields 必填 + 系统级补丁清单（去重，产品优先，补丁兜底）。
// 提取共用避免 validateRequiredFields 和 list-required-fields action 两处重复（Q-002 DRY）。
function mergeRequiredFields(productRequired) {
  const requiredMap = new Map();
  for (const f of productRequired) {
    requiredMap.set(f.field_key, { field_key: f.field_key, name: f.name, field_type: f.field_type, id: f.id });
  }
  for (const f of SYSTEM_REQUIRED_FIELDS) {
    if (!requiredMap.has(f.field_key)) {
      requiredMap.set(f.field_key, { ...f });
    }
  }
  return Array.from(requiredMap.values());
}

// ── 模板占位字段处理 ──────────────────────────────────────────
// 模板里产品相关字段用 <PLACEHOLDER:提示语> 标记，cli.js 解析后是字符串
// 调网关前剥离占位字段（不传给网关），让网关返回 400 报错告诉 Agent 哪些字段必填
// Agent 看到 400 + 占位提示后用 AskUserQuestion 让用户提供
function isPlaceholder(v) {
  return typeof v === 'string' && v.startsWith('<PLACEHOLDER');
}

function stripPlaceholders(fields) {
  const placeholders = {};
  const cleaned = {};
  for (const [k, v] of Object.entries(fields)) {
    if (isPlaceholder(v)) {
      placeholders[k] = v;
    } else {
      cleaned[k] = v;
    }
  }
  return { cleaned, placeholders };
}

// ── 缺陷 ID 解析：TD-key → 内部 ID ────────────────────────────
// 网关 comment/update/change_status 接口要求传内部数字 ID，
// 用户输入可能是 TD-key（形如 2026070300155）或内部 ID（形如 1149029）。
// 两者都是纯数字，难直接区分，所以先尝试 by_key 查询：
//   - by_key 命中 → 返回其 id（内部 ID）
//   - by_key 失败（key 不存在）→ 视输入为内部 ID，原样返回
async function resolveDefectId(api, input) {
  try {
    const raw = await api.getByKey(String(input).replace(/^TD/i, ''));
    if (raw && raw.id) return { id: raw.id, productId: raw.fields?.product?.id };
  } catch { /* key 查不到，按内部 ID 处理 */ }
  return { id: Number(input), productId: undefined };
}

// ── flag 覆盖 fields（便捷 + fields-file 共用） ───────────────
// 11 个核心 flag 覆盖到 fields 对应 key。所有 id 类 flag 必须传数字 id（int），
// 传名字（如"开发"）网关会 400——td_api.js 已删 getFieldOptions，cli.js 无法查 id。
// reporter 不在此列：cli.js create-defect 强制 delete fields.reporter（实测传了触发 403），
// 系统从 token 自动推导，所以无 --reporter-id flag。
function applyFlagOverrides(fields, flags) {
  if (flags.summary)        fields.summary             = flags.summary;
  if (flags.assignerId)      fields.assigner            = Number(flags.assignerId);
  if (flags.severity)        fields.severity            = flags.severity;
  if (flags.defectType)      fields.defect_type         = flags.defectType;
  if (flags.workflowId)      fields.workflow            = Number(flags.workflowId);
  if (flags.discovererRole)  fields.discoverer_role     = Number(flags.discovererRole);
  if (flags.discoveryWay)    fields.discovery_way       = Number(flags.discoveryWay);
  if (flags.isReappear)      fields.is_reappear         = flags.isReappear === '是' ? '1' : '0';
  if (flags.missTestType)    fields.custom_field_10002  = Number(flags.missTestType);
  if (flags.defectCategory)  fields.defect_category     = flags.defectCategory;
  if (flags.testFeaturesId)  fields.test_features       = Number(flags.testFeaturesId);
  return fields;
}

// ── 写操作确认机制 ────────────────────────────────────────────
// 修改类操作（update/change-status/create-defect）必须显式带 --confirm yes
// 才执行，防止误改/反复改。不带则打印预览后报错退出。
function requireConfirm(actionName, flags, previewBuilder) {
  if (flags.confirm !== 'yes') {
    const preview = previewBuilder ? previewBuilder() : '';
    throw new Error(
      `${actionName} 是写操作，必须带 --confirm yes 才执行（防止误改/反复改）。\n` +
      (preview ? `\n预览：\n${preview}\n` : '') +
      `确认无误后请追加 --confirm yes 重新调用。`
    );
  }
}

// 动态必填字段校验——create-defect 提交前调 getCreateScreen 拿当前产品必填字段清单，
// 对照用户 fields 检查缺哪个必填字段。缺则报错列出字段名 + 选项（让 Agent 拿着去问用户）。
// 不写死任何字段清单——产品 custom_fields 由 /product/{id}/defect_create_screen 动态返回，
// 系统级字段由 SYSTEM_REQUIRED_FIELDS 补丁清单提供（网关 create_screen 漏返回，实测跨产品通用）。
async function validateRequiredFields(api, productId, cleanedFields) {
  let productRequired = [];
  try {
    const allFields = await api.getCreateScreen(productId);
    productRequired = allFields.filter(f => f.is_required);
  } catch (e) {
    // getCreateScreen 失败不阻塞（网络波动 / 接口故障时让网关自己校验）
    console.error(`[warn] getCreateScreen 失败（不阻塞，让网关自校验）: ${e.message}`);
  }
  // 合并产品 custom_fields 必填 + 系统级必填补丁清单（去重）
  const required = mergeRequiredFields(productRequired);
  // cleanedFields 已含值字段集合（含模板/DEFAULTS/用户传的）
  const provided = new Set(Object.keys(cleanedFields));
  // 检查必填字段是否都提供
  const missing = required.filter(f => !provided.has(f.field_key));
  if (missing.length === 0) return;
  // 构造联动上下文：把已传的父字段值（ipd_project / ipd_project_id / test_features 等）传给 getFieldOptions
  // 让联动子字段（如 team 依赖 ipd_project_id）能拉到选项
  // 排除空值父字段（空父值等于没父值，子字段会拉不到选项误判为"父值下无选项"）
  // 排除 icare_defect_id / icare_defect_no（iCare 关联字段，不是通用联动父字段）
  const linkageCtx = {};
  for (const [k, v] of Object.entries(cleanedFields)) {
    if (v === '' || v == null) continue;
    if (k === 'icare_defect_id' || k === 'icare_defect_no') continue;
    if (/_id$/.test(k) || /ipd_project|test_features|td_v2_version/.test(k)) {
      linkageCtx[k] = v;
    }
  }
  // 拉缺失字段的选项清单（让 Agent 拿着去问用户）
  // 主人新要求（2026-07-23 实测）：任何必填字段选项空 = 硬阻断，不跳过不绕过
  // 原话："团队没有选项，页面是提不了单的" + "但是你会绕过，所以不行"
  // cli.js 是公共组件不能预知哪些字段硬阻断——但"必填字段选项空"本身就是硬阻断信号
  // 网关返回 is_required=true 说明此字段必填，选项空说明此父值下提不了单
  // 应该硬报错让 AI/主人换父值或换产品，不该静默跳过让提单走（会绕过页面层硬阻断）
  const missingWithOpts = [];
  const emptyOptions = []; // 必填字段选项空（硬阻断）
  for (const f of missing) {
    let options = [];
    let optError = null;
    try {
      const opts = await api.getFieldOptions(productId, f.field_key, linkageCtx);
      options = Array.isArray(opts) ? (opts[0]?.options || opts) : [];
    } catch (e) { optError = e.message; }
    if (options.length === 0) {
      // 必填字段选项空 = 硬阻断（含网络错误拉不到选项也当硬阻断处理，避免误提单）
      emptyOptions.push({
        field_key: f.field_key,
        name: f.name,
        field_type: f.field_type,
        reason: optError || `父值 ${JSON.stringify(linkageCtx)} 下无可用选项`,
      });
      continue;
    }
    missingWithOpts.push({
      field_key: f.field_key,
      name: f.name,
      field_type: f.field_type,
      options: options.slice(0, 20).map(o => ({ id: o.id || o.option_key, value: o.value })),
    });
  }
  // 必填字段选项空（硬阻断）→ 硬报错不绕过
  if (emptyOptions.length > 0) {
    const lines = [
      `create-defect: ${emptyOptions.length} 个必填字段选项空，无法提单（产品 ${productId}）：`,
      ...emptyOptions.map(e => `  - ${e.field_key} / ${e.name} (type=${e.field_type}) — ${e.reason}`),
      '',
      '处理建议：',
      '1. 回到上一层换父字段值（如 ipd_project 换一个有团队的项目）',
      '2. 用 --fields-file 显式传所有字段值（绕过联动校验，仅当你确认值有效时）',
      '3. 联系网关确认此产品此字段是否真无选项',
    ];
    if (missingWithOpts.length > 0) {
      lines.push('', `另有 ${missingWithOpts.length} 个必填字段缺值（详见上文）需用户补齐。`);
    }
    throw new Error(lines.join('\n'));
  }
  const lines = [
    `create-defect: 缺必填字段 ${missingWithOpts.length} 个（产品 ${productId} 动态探测，详见 list-required-fields --productId ${productId} --withOptions）：`,
    ...missingWithOpts.map(m => {
      const optList = m.options.length
        ? m.options.slice(0, 5).map(o => `    ${o.id}: ${o.value}`).join('\n') + (m.options.length > 5 ? `\n    ...(共 ${m.options.length} 个，详见 list-required-fields --withOptions)` : '')
        : '    (无选项 / 联动字段需先选父字段，详见 td-403 调研实测 3)';
      return `  - ${m.field_key} / ${m.name} (type=${m.field_type})\n${optList}`;
    }),
    `请用 AskUserQuestion 问用户补齐这些字段，或通过 --fields-file 传完整 fields。`,
  ];
  throw new Error(lines.join('\n'));
}

// ── Actions 定义 ─────────────────────────────────────────────

const ACTIONS = {
  // ── 查询 ────────────────────────────────────────────────
  'get': {
    minArgs: 1,
    allowedFlags: ['id', 'platform'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      let raw;
      if (flags.id) {
        raw = await api.getById(pos[0] || flags.id);
      } else {
        const key = (pos[0] || '').replace(/^TD/i, '');
        raw = await api.getByKey(key);
      }
      // 产品访问 memory 维护：fire-and-forget，从缺陷的 fields.product 取产品名+id
      const pid = raw?.fields?.product?.id;
      const pName = raw?.fields?.product?.name;
      if (pid != null) rememberProduct(pid, pName || null);
      return api.formatDefectDisplay(raw);
    },
  },

  'search': {
    minArgs: 1,
    allowedFlags: ['productId', 'pageSize', 'platform'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      const opts = {};
      if (flags.productId) opts.productId = Number(flags.productId);
      if (flags.pageSize)  opts.pageSize  = Number(flags.pageSize);
      const result = await api.search(pos[0], opts);
      const list = result.rows || [];
      // 产品访问 memory 维护：fire-and-forget，从搜索结果首条 fields.product 取产品名
      if (list.length > 0) {
        const first = list[0];
        const pid = first?.fields?.product?.id || opts.productId;
        const pName = first?.fields?.product?.name;
        if (pid != null) rememberProduct(pid, pName || null);
      }
      return { total: result.total || list.length, items: list.map(api.formatDefect) };
    },
  },

  'my-pending': {
    minArgs: 0,
    allowedFlags: ['pageSize', 'pageNo', 'platform'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      const opts = {};
      if (flags.pageSize) opts.pageSize = Number(flags.pageSize);
      if (flags.pageNo)   opts.pageNo   = Number(flags.pageNo);
      const result = await api.listMyPending(opts);
      const list = result.rows || [];
      return {
        total: result.total || list.length,
        page_no:   opts.pageNo   || 1,
        page_size: opts.pageSize || 10,
        items:     list.map(api.formatDefect),
      };
    },
  },

  // ── 创建缺陷（提单） ────────────────────────────────────
  'create-defect': {
    minArgs: 0,
    allowedFlags: [
      'platform', 'productId', 'productName', 'summary',
      'descFile', 'descStdin',
      'fieldsFile', 'fieldsStdin',
      'assignerId',
      'severity', 'defectType',
      'workflowId', 'discovererRole', 'discoveryWay',
      'isReappear',
      'missTestType',
      'requirementRelated', 'defectCategory',
      'testFeaturesId',
      'confirm',
      'template',
    ],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');

      // 完整模式：--fields-file 一次性传全部字段
      if (flags.fieldsFile || flags.fieldsStdin) {
        const fullFields = await readJsonFile(flags.fieldsFile, flags.fieldsStdin);
        if (!fullFields || typeof fullFields !== 'object') {
          throw new Error('--fields-file 内容必须是 JSON 对象');
        }
        // 兼容两种结构：{product_id, fields} 或纯 fields
        let productId, fieldsFromFile;
        if (fullFields.product_id && fullFields.fields) {
          productId = fullFields.product_id;
          fieldsFromFile = fullFields.fields;
        } else {
          fieldsFromFile = fullFields;
          productId = flags.productId ? Number(flags.productId) : null;
        }
        if (!productId) throw new Error('create-defect: --product-id 必填（或在 fields-file 中含 product_id）');
        // 加载模板预填字段（fields-file 字段优先 > 模板 > DEFAULTS）
        const tplName = flags.template || 'standard';
        const tpl = loadTemplate(tplName);
        const fields = { ...tpl.fields, ...fieldsFromFile };
        // 便捷 flag 覆盖（裸值，详见 research/td-403-gateway-findings.md 实测 1）
        applyFlagOverrides(fields, flags);
        // desc 仍可由 --desc-file 覆盖
        if (flags.descFile || flags.descStdin) {
          fields.desc = await readText(flags.descFile, flags.descStdin);
        }
        // DEFAULTS 补齐缺失字段（模板已填的字段不会被 DEFAULTS 覆盖）
        for (const [k, v] of Object.entries(DEFAULTS)) {
          if (!(k in fields)) fields[k] = v;
        }
        // reporter（问题提出人）实测不传——调研产物 td-403-gateway-findings.md 实测 1 body
        // 含 assigner 但不含 reporter，传 reporter 触发 403 无权限。系统自动从 token 推导。
        // workflow 自动推导：未在 fields 中显式传时按 product_id 查"标准流程"
        if (!fields.workflow) {
          const wfs = await api.listWorkflows(productId);
          const std = wfs.find(w => w.name === '标准流程' && w.product?.id === productId)
                   || wfs.find(w => w.name === '标准流程');
          if (!std) throw new Error(`create-defect: 产品 ${productId} 无"标准流程"工作流，请在 fields-file 中显式传 workflow`);
          fields.workflow = std.id;
        }
        // 补 4 个 fields 内补充字段（实测 body 必含，见 research/td-403-gateway-findings.md 实测 1）
        if (!fields.requirementRelated) fields.requirementRelated = 'notshow';
        if (!fields.caseRelated)         fields.caseRelated         = 'notshow';
        if (!fields.icare_defect_id)     fields.icare_defect_id     = '';
        if (!fields.icare_defect_no)     fields.icare_defect_no     = '';
        // reporter 实测不能传——调研产物 td-403-gateway-findings.md 实测 1 body 不含 reporter，
        // 传 reporter 触发 403 无权限。系统自动从 token 推导。用户 fields-file 含 reporter 也剥掉。
        delete fields.reporter;
        // 剥离模板占位字段（不传给网关），让网关返回 400 告诉 Agent 哪些字段必填
        const { cleaned, placeholders } = stripPlaceholders(fields);
        const placeholderKeys = Object.keys(placeholders);
        const placeholderNote = placeholderKeys.length
          ? `\n⚠️ 占位字段（必须由 Agent 用 AskUserQuestion 问用户后补充）：\n${placeholderKeys.map(k => `  - ${k}: ${placeholders[k]}`).join('\n')}\n`
          : '';
        // 动态必填字段校验（提交前）——不写死字段清单，按产品探测缺哪些必填字段
        await validateRequiredFields(api, productId, cleaned);
        requireConfirm('create-defect', flags, () =>
          `产品 ID: ${productId}\n标题: ${cleaned.summary || '(未填)'}\n字段: ${JSON.stringify(cleaned, null, 2)}${placeholderNote}`
        );
        const result = await api.createDefect(cleaned, productId);
        // 历史成功记录 + 产品访问清单维护：fire-and-forget（完整模式同便捷模式）
        (async () => { tdCache.appendSuccessRecord(productId, { defect_key: result?.key || result?.defect_key, fields: cleaned }); })();
        (async () => {
          try {
            let pName = flags.productName || null;
            if (!pName) {
              try {
                const list = await api.listProducts();
                const hit = Array.isArray(list) ? list.find(p => p.id === productId) : null;
                if (hit?.name) pName = hit.name;
              } catch { /* listProducts 失败则用 null 占位 */ }
            }
            rememberProduct(productId, pName);
          } catch { /* rememberProduct 已自带 try/catch 兜底 */ }
        })();
        return api.formatDefect(result);
      }

      // 便捷模式：核心字段 flag + 默认值填充
      const productId = flags.productId ? Number(flags.productId) : null;
      if (!productId) {
        throw new Error('create-defect: --product-id 必填（详见 references/defect-fields.md）');
      }
      if (!flags.summary) {
        throw new Error('create-defect: --summary 必填');
      }
      const desc = await readText(flags.descFile, flags.descStdin);

      // 加载模板预填字段（模板优先级：用户 flag > 模板 > DEFAULTS）
      // 不指定 --template 时默认 standard
      const tplName = flags.template || 'standard';
      const tpl = loadTemplate(tplName);
      const fields = { summary: flags.summary, ...tpl.fields };

      // 长文本 desc 包 HTML 段落
      if (desc) fields.desc = `<p>${desc.replace(/\n/g, '</p><p>')}</p>`;

      // 核心 flag 覆盖模板预填值和默认值（裸值，详见 research/td-403-gateway-findings.md 实测 1）
      applyFlagOverrides(fields, flags);

      // 静态默认值补齐缺失字段
      for (const [k, v] of Object.entries(DEFAULTS)) {
        if (!(k in fields)) fields[k] = v;
      }

      // reporter（问题提出人）实测不传——调研产物 td-403-gateway-findings.md 实测 1 body
      // 含 assigner 但不含 reporter，传 reporter 触发 403 无权限。系统自动从 token 推导。

      // workflow 自动推导：未传 --workflow-id 时按 product_id 查"标准流程"
      if (!fields.workflow) {
        const wfs = await api.listWorkflows(productId);
        const std = wfs.find(w => w.name === '标准流程' && w.product?.id === productId)
                 || wfs.find(w => w.name === '标准流程');
        if (!std) throw new Error(`create-defect: 产品 ${productId} 无"标准流程"工作流，请用 --workflow-id 显式指定`);
        fields.workflow = std.id;
      }

      // 补 4 个 fields 内补充字段（实测 body 必含，见 research/td-403-gateway-findings.md 实测 1）
      if (!fields.requirementRelated) fields.requirementRelated = 'notshow';
      if (!fields.caseRelated)         fields.caseRelated         = 'notshow';
      if (!fields.icare_defect_id)    fields.icare_defect_id    = '';
      if (!fields.icare_defect_no)    fields.icare_defect_no    = '';
      // reporter 实测不能传——调研产物 td-403-gateway-findings.md 实测 1 body 不含 reporter，
      // 传 reporter 触发 403 无权限。系统自动从 token 推导。用户 fields-file 含 reporter 也剥掉。
      delete fields.reporter;

      // 剥离模板占位字段（不传给网关），让网关返回 400 告诉 Agent 哪些字段必填
      const { cleaned: cleanedFields, placeholders: placeholderFields } = stripPlaceholders(fields);
      const phKeys = Object.keys(placeholderFields);
      const phNote = phKeys.length
        ? `\n⚠️ 占位字段（必须由 Agent 用 AskUserQuestion 问用户后补充）：\n${phKeys.map(k => `  - ${k}: ${placeholderFields[k]}`).join('\n')}\n`
        : '';
      // 动态必填字段校验（提交前）——不写死字段清单，按产品探测缺哪些必填字段
      await validateRequiredFields(api, productId, cleanedFields);
      requireConfirm('create-defect', flags, () =>
        `产品 ID: ${productId}\n标题: ${cleanedFields.summary || '(未填)'}\n字段: ${JSON.stringify(cleanedFields, null, 2)}${phNote}`
      );
      const result = await api.createDefect(cleanedFields, productId);
      // 缓存实测成功记录——fire-and-forget，绝不阻塞主 action 返回
      // 推荐值来源：success-records 取最近一次成功值（比凭印象标 Recommended 透明——能告诉用户"上次 2026-07-23 这个组合成功提过单"）
      (async () => {
        try {
          tdCache.appendSuccessRecord(productId, {
            defect_key: result?.key || result?.defect_key || null,
            fields: cleanedFields,
          });
        } catch { /* 缓存写失败不阻塞 */ }
      })();
      // 产品访问 memory 维护：fire-and-forget，绝不阻塞主 action 返回
      // 产品名优先从 listProducts 查，失败时 fallback 到 --product-name flag
      (async () => {
        try {
          let pName = flags.productName || null;
          if (!pName) {
            try {
              const list = await api.listProducts();
              const hit = Array.isArray(list) ? list.find(p => p.id === productId) : null;
              if (hit?.name) pName = hit.name;
            } catch { /* listProducts 失败则用 null 占位 */ }
          }
          rememberProduct(productId, pName);
        } catch { /* rememberProduct 已自带 try/catch 兜底 */ }
      })();
      return api.formatDefect(result);
    },
  },

  // ── 评论 / 更新 / 状态变更 ──────────────────────────────
  'comment': {
    minArgs: 1,
    allowedFlags: ['contentFile', 'contentStdin', 'platform'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      const content = await readText(flags.contentFile, flags.contentStdin);
      if (!content) throw new Error('comment: --content-file 或 --content-stdin 必填');
      const { id } = await resolveDefectId(api, pos[0]);
      return api.addComment(String(id), content);
    },
  },

  'update': {
    minArgs: 1,
    allowedFlags: ['fieldsFile', 'fieldsStdin', 'productId', 'platform', 'confirm'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      const fields = await readJsonFile(flags.fieldsFile, flags.fieldsStdin);
      if (!fields || typeof fields !== 'object') {
        throw new Error('update: --fields-file 或 --fields-stdin 必填且为 JSON 对象');
      }
      const { id, productId: pidFromKey } = await resolveDefectId(api, pos[0]);
      let productId = flags.productId ? Number(flags.productId) : pidFromKey;
      if (!productId) {
        throw new Error(`update: 无法从缺陷 ${pos[0]} 推导 product_id，请显式传 --product-id <N>`);
      }
      // 拉旧字段做 diff 预览
      let oldFields = {};
      try {
        const raw = await api.getByKey(String(pos[0]).replace(/^TD/i, ''));
        if (raw?.fields) oldFields = raw.fields;
      } catch { /* 旧字段拉不到不影响写入 */ }
      requireConfirm('update', flags, () => {
        const lines = [`缺陷: ${pos[0]} (内部 ID ${id})`, `产品 ID: ${productId}`, '字段变更:'];
        for (const [k, v] of Object.entries(fields)) {
          const old = oldFields[k];
          const oldStr = old ? (old.name || old.id || JSON.stringify(old)) : '(空)';
          const newStr = v ? (v.name || v.id || JSON.stringify(v)) : '(空)';
          lines.push(`  ${k}: ${oldStr} → ${newStr}`);
        }
        return lines.join('\n');
      });
      const result = await api.updateDefect(String(id), fields, productId);
      return api.formatDefect(result);
    },
  },

  'change-status': {
    minArgs: 1,
    allowedFlags: ['statusId', 'statusTagId', 'platform', 'confirm'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      if (!flags.statusId) throw new Error('change-status: --status-id 必填');
      const { id } = await resolveDefectId(api, pos[0]);
      // 拉旧状态做预览
      let oldStatus = '(未知)';
      try {
        const raw = await api.getByKey(String(pos[0]).replace(/^TD/i, ''));
        if (raw?.fields?.status) oldStatus = raw.fields.status.name || raw.fields.status.id;
      } catch { /* 旧状态拉不到不影响变更 */ }
      requireConfirm('change-status', flags, () =>
        `缺陷: ${pos[0]} (内部 ID ${id})\n状态变更: ${oldStatus} → status_id=${flags.statusId}` +
        (flags.statusTagId ? ` (tag_id=${flags.statusTagId})` : '')
      );
      const statusTagId = flags.statusTagId ? Number(flags.statusTagId) : undefined;
      const result = await api.changeStatus(String(id), Number(flags.statusId), statusTagId);
      return api.formatDefect(result);
    },
  },

  // ── 查枚举值 ────────────────────────────────────────────
  'list-workflows': {
    minArgs: 0,
    allowedFlags: ['productId', 'platform'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      const productId = flags.productId ? Number(flags.productId) : null;
      const list = await api.listWorkflows(productId);
      // 产品访问 memory 维护：fire-and-forget，从首个 workflow.product 取产品名
      if (productId != null && Array.isArray(list) && list.length > 0) {
        const pName = list[0]?.product?.name || null;
        rememberProduct(productId, pName);
      }
      return Array.isArray(list) ? list.slice(0, 50).map(w => ({
        id: w.id, name: w.name,
        product: w.product ? { id: w.product.id, name: w.product.name } : null,
      })) : list;
    },
  },

  'list-products': {
    minArgs: 0,
    allowedFlags: ['platform'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      const list = await api.listProducts();
      return Array.isArray(list) ? list.map(p => ({
        id: p.id, key: p.key, name: p.name,
      })) : list;
    },
  },

  'lookup-user': {
    minArgs: 0,
    allowedFlags: ['productId', 'platform'],
    async run(pos, flags) {
      const api = createApi(flags.platform || 'td');
      const productId = flags.productId ? Number(flags.productId) : null;
      if (!productId) throw new Error('lookup-user: --product-id N 必填');
      // 允许 username 作为 positional 或 --username 传入
      const username = pos[0] || flags.username;
      if (!username) throw new Error('lookup-user: username 必填（positional 或 --username X）');
      const users = await api.getUserByUsername(productId, username);
      return Array.isArray(users) ? users.map(u => ({
        id: u.id,
        username: u.username,
        display_name: u.display_name,
        email: u.email,
        is_admin: u.is_admin,
        valid: u.valid,
      })) : users;
    },
  },

  'list-accessed-products': {
    minArgs: 0,
    allowedFlags: ['bootstrap', 'platform'],
    async run(pos, flags) {
      let list = readAccessedProducts();
      // 清单空或显式 --bootstrap → 从最近 TD 自动 bootstrap
      if ((!list || list.length === 0) || flags.bootstrap) {
        try {
          const api = createApi(flags.platform || 'td');
          // 优先 listMyRecent（含已结束，近 90 天）→ 兜底 listMyPending（最近一条未结束）
          let res;
          try {
            res = await api.listMyRecent({ pageSize: 50, days: 90 });
          } catch {
            res = await api.listMyPending({ pageSize: 50 });
          }
          const rows = res.rows || [];
          const seen = new Set((list || []).map(x => Number(x.product_id)));
          let added = 0;
          for (const row of rows) {
            const p = row.product || row.fields?.product;
            if (!p || !Number.isFinite(Number(p.id))) continue;
            const pid = Number(p.id);
            if (seen.has(pid)) continue;
            seen.add(pid);
            rememberProduct(pid, p.name || p.key || '');
            added++;
          }
          if (added > 0) {
            list = readAccessedProducts();
          }
        } catch (e) {
          // bootstrap 失败不影响主流程，返回原清单 + warning
          console.error(`[warn] bootstrap 失败（不阻塞）: ${e.message}`);
        }
      }
      if (!list || list.length === 0) {
        return { count: 0, items: [], note: '暂无访问记录且 bootstrap 未拉到产品（检查 token / 网络）' };
      }
      return { count: list.length, items: list };
    },
  },

  'list-required-fields': {
    minArgs: 0,
    allowedFlags: ['productId', 'withOptions', 'platform', 'preScanLinkage', 'linkageCtx', 'refresh'],
    async run(pos, flags) {
      const productId = Number(flags.productId);
      if (!Number.isFinite(productId)) {
        throw new Error('list-required-fields: --productId <N> 必填（按产品探测必填字段，绝不写死字段清单）');
      }
      // 解析联动上下文 JSON（如 --linkage-ctx '{"ipd_project_id":102405}'）
      let baseLinkageCtx = {};
      if (flags.linkageCtx) {
        try {
          baseLinkageCtx = JSON.parse(flags.linkageCtx);
        } catch (e) {
          throw new Error(`--linkage-ctx JSON 解析失败: ${e.message}`);
        }
      }
      // 查缓存（仅当无 linkageCtx 时——有 linkageCtx 表示用户在联动查询，不命中缓存）
      // --refresh flag 强制跳过缓存 + 清空黑名单
      if (flags.refresh && Object.keys(baseLinkageCtx).length === 0) {
        try { tdCache.clearLinkageBlacklist(productId); } catch (e) { /* 清空失败不阻塞 */ }
      }
      if (!flags.refresh && Object.keys(baseLinkageCtx).length === 0) {
        const cached = tdCache.getRequiredFields(productId);
        if (cached && Array.isArray(cached.fields)) {
          // 按黑名单剔父选项（验证过的不可达选项不再展示，下次不再探测）
          let blacklist = {};
          try { blacklist = tdCache.getLinkageBlacklist(productId); } catch (e) { /* 黑名单读失败按空处理 */ }
          const fields = cached.fields.map(f => {
            const removed = blacklist[f.field_key];
            if (!removed || removed.size === 0) return f;
            const opts = (f.options || []).filter(o => !removed.has(String(o.id)));
            return opts.length === f.options.length
              ? f
              : { ...f, options: opts, options_filtered_by_blacklist: f.options.length - opts.length };
          });
          return {
            product_id: cached.product_id,
            required_count: cached.required_count || cached.fields.length,
            fields,
            cached: true,
            cached_at: cached.cached_at,
          };
        }
      }
      const api = createApi(flags.platform || 'td');
      // 动态探测产品 custom_fields 必填字段
      let productRequired = [];
      try {
        const fields = await api.getCreateScreen(productId);
        productRequired = fields.filter(f => f.is_required);
      } catch (e) {
        // getCreateScreen 失败不阻塞——返回系统级补丁清单
      }
      // 合并产品 custom_fields 必填 + 系统级必填补丁清单（去重）
      const required = mergeRequiredFields(productRequired);
      // 不带 --with-options 时只返回字段元数据（轻量）
      if (!flags.withOptions) {
        return {
          product_id: productId,
          required_count: required.length,
          fields: required.map(f => ({
            field_key: f.field_key,
            name: f.name,
            field_type: f.field_type,
            id: f.id,
          })),
        };
      }
      // 带 --with-options 时同时拉每个必填字段的选项清单（Agent 弹窗用）
      // 传 baseLinkageCtx 让联动字段（如 td_v2_version 依赖 ipd_project_id）能拉到选项
      const withOpts = [];
      for (const f of required) {
        try {
          const opts = await api.getFieldOptions(productId, f.field_key, baseLinkageCtx);
          withOpts.push({
            field_key: f.field_key,
            name: f.name,
            field_type: f.field_type,
            id: f.id,
            options: Array.isArray(opts) ? (opts[0]?.options || opts) : [],
          });
        } catch (e) {
          // 联动字段（如 td_v2_version 依赖 ipd_project_id）可能拉不到选项——记录 error 不阻塞
          withOpts.push({
            field_key: f.field_key,
            name: f.name,
            field_type: f.field_type,
            id: f.id,
            options: [],
            options_error: e.message,
          });
        }
      }
      // 带 --pre-scan-linkage 时预扫联动：剔除子选项空的父选项
      // 实测 td_v2_version 部分选项下 version=0（提不了单），预扫后剔除避免展示无效选项
      if (flags.preScanLinkage) {
        await preScanLinkage(api, productId, withOpts, baseLinkageCtx);
      }
      const result = {
        product_id: productId,
        required_count: required.length,
        fields: withOpts,
      };
      // 写缓存（仅当无 linkageCtx 时——联动查询结果是子集，不覆盖全量缓存）
      // 剥除预扫副作用字段（options_skipped_linkage / options_removed_by_linkage / options_linkage_child）
      // 这些只在当场返回给 Agent 的响应里有意义，不该长期持久化污染下次查询
      if (Object.keys(baseLinkageCtx).length === 0) {
        try {
          const cacheable = {
            ...result,
            fields: result.fields.map(f => {
              const {
                options_skipped_linkage,
                options_removed_by_linkage,
                options_linkage_child,
                ...rest
              } = f;
              return rest;
            }),
          };
          tdCache.setRequiredFields(productId, cacheable);
        } catch (e) {
          // 写缓存失败不阻塞——返回正常数据
        }
      }
      return result;
    },
  },

  'list-success-records': {
    minArgs: 0,
    allowedFlags: ['productId', 'recommend', 'platform'],
    async run(pos, flags) {
      const productId = Number(flags.productId);
      if (!Number.isFinite(productId)) {
        throw new Error('list-success-records: --productId <N> 必填');
      }
      // --recommend 时只返回推荐值（每字段最近一次成功值）
      if (flags.recommend) {
        return {
          product_id: productId,
          recommendations: tdCache.getRecommendedValues(productId),
        };
      }
      // 默认返回全部成功记录
      return {
        product_id: productId,
        records: tdCache.listSuccessRecords(productId),
      };
    },
  },

  'list-templates': {
    minArgs: 0,
    allowedFlags: [],
    async run(pos, flags) {
      return listTemplatesMeta();
    },
  },

  'save-template': {
    minArgs: 1, // TD-key
    allowedFlags: ['platform', 'name', 'displayName', 'trigger', 'description', 'force'],
    async run(pos, flags) {
      const tdKey = pos[0];
      const name = flags.name;
      if (!name) throw new Error('save-template: --name 必填（模板名，如 qianliu_0730_v2，仅允许小写字母/数字/下划线且以字母开头）');
      if (!/^[a-z][a-z0-9_]*$/.test(name)) {
        throw new Error(`--name 仅允许小写字母/数字/下划线且以字母开头，实际: ${name}`);
      }
      const api = createApi(flags.platform || 'td');
      const raw = await api.getByKey(tdKey);
      const rawFields = raw.fields || raw;
      const templateFields = pickTemplateFields(rawFields);
      const fieldCount = Object.keys(templateFields).length;
      if (fieldCount === 0) {
        throw new Error(`从 TD${tdKey} 抽取的可复用字段为空，可能 TD 不存在或字段名异常，请用 cli.js get ${tdKey} 检查`);
      }
      const file = path.join(TEMPLATES_DIR, `${name}.md`);
      if (fs.existsSync(file) && !flags.force) {
        throw new Error(`模板已存在: ${name}（${file}），追加 --force 覆盖`);
      }
      const md = renderTemplateMd({
        name,
        displayName: flags.displayName,
        trigger: flags.trigger,
        description: flags.description,
        sourceTd: tdKey,
        fields: templateFields,
      });
      fs.writeFileSync(file, md, 'utf8');
      return {
        template: name,
        source_td: tdKey,
        file,
        field_count: fieldCount,
        fields: templateFields,
        overwritten: !!flags.force,
      };
    },
  },

  'delete-template': {
    minArgs: 1,
    allowedFlags: ['platform', 'confirm'],
    async run(pos, flags) {
      const name = pos[0];
      if (PROTECTED_TEMPLATES.includes(name)) {
        throw new Error(`内置模板 ${name} 受保护，不允许删除（白名单: ${PROTECTED_TEMPLATES.join(', ')}）`);
      }
      const file = path.join(TEMPLATES_DIR, `${name}.md`);
      if (!fs.existsSync(file)) {
        throw new Error(`模板不存在: ${name}（可用 cli.js list-templates 查询）`);
      }
      requireConfirm('delete-template', flags, () => `即将删除模板: ${name}\n文件: ${file}`);
      fs.unlinkSync(file);
      return { deleted: name, file };
    },
  },
};

// ── 帮助文本 ─────────────────────────────────────────────────

const ACTION_HELP = {
  '查询': {
    'get <TD-key>':           '查缺陷详情（输出格式化展示）',
    'get --id <内部ID>':      '按内部 ID 查缺陷',
    'search <keyword>':       '搜缺陷 <product-id N> [--page-size N]（product-id 必填）',
    'my-pending':             '我的待处理缺陷 [--page-size N --page-no N]',
  },
  '提单': {
    'create-defect':          '创建缺陷。便捷模式：--product-id N --summary "..." --desc-file f.md --assigner-id N --severity severity3 --test-features-id N。完整模式：--fields-file f.json。模板模式：--template <name> 预填字段，--fields-file 覆盖指定字段（如改 assigner/func_module）',
    'save-template <TD-key>': '从已有 TD 抽字段生成模板到 ~/.claude/skills/qianliu-td/templates/。--name <name> --display-name "..." --trigger "kw1,kw2" --description "..." [--force 覆盖同名]',
    'delete-template <name>': '删除用户自建模板（内置模板 standard/online_issue/qianliu_0730 受保护） --confirm yes',
  },
  '评论 / 更新 / 状态': {
    'comment <defectId>':     '发评论 --content-file f.md / --content-stdin',
    'update <defectId>':      '改字段 --fields-file f.json / --fields-stdin（网关已放通，token 鉴权，desc 需 HTML 格式 <br/> 软换行 + &nbsp; 缩进，不能用 <p>+\\n）',
    'change-status <defectId>': '改状态 --status-id N --status-tag-id N',
  },
  '查枚举值': {
    'list-workflows':         '查工作流 [--product-id N]',
    'list-products':          '查产品列表',
    'list-accessed-products': '查已访问产品清单（skill 维护的产品访问清单 ~/.qianliu/）',
    'list-required-fields':   '查产品必填字段 [--product-id N --with-options --pre-scan-linkage --linkage-ctx JSON --refresh]（动态探测+缓存，--refresh 强制重拉）',
    'list-success-records':   '查历史成功提单记录 [--product-id N --recommend]（--recommend 只返回每字段最近成功值作推荐）',
    'lookup-user':            '查用户 ID [--product-id N] <username>（assigner / reporter 等字段需 int ID，支持中文名/工号/中文+工号模糊匹配）',
  },
};

function showHelp() {
  console.error('用法: node cli.js <action> [args] [flags]');
  console.error('');
  for (const [group, acts] of Object.entries(ACTION_HELP)) {
    console.error(`── ${group} ──`);
    for (const [cmd, desc] of Object.entries(acts)) {
      console.error(`  ${cmd.padEnd(28)} ${desc}`);
    }
    console.error('');
  }
  console.error('通用 flags: --platform td|cstd');
  console.error('字段定义详见 references/defect-fields.md');
}

// ── 主入口 ───────────────────────────────────────────────────

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    showHelp();
    process.exit(0);
  }

  const actionName = argv[0];
  const action = ACTIONS[actionName];
  if (!action) {
    console.error(`未知 action: ${actionName}`);
    console.error('');
    showHelp();
    process.exit(1);
  }

  const { positional, flags } = parseArgs(argv.slice(1));

  // 未知 flag 拦截
  if (action.allowedFlags) {
    for (const k of Object.keys(flags)) {
      if (!action.allowedFlags.includes(k)) {
        console.error(`未知 flag: --${k.replace(/([A-Z])/g, '-$1').toLowerCase()}`);
        console.error(`action "${actionName}" 允许的 flags: ${action.allowedFlags.join(', ')}`);
        process.exit(1);
      }
    }
  }

  if (positional.length < action.minArgs) {
    console.error(`action "${actionName}" 至少需要 ${action.minArgs} 个位置参数，实际 ${positional.length} 个`);
    console.error('');
    showHelp();
    process.exit(1);
  }

  try {
    const result = await action.run(positional, flags);
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error('Error:', e.message);
    process.exit(1);
  }
}

main();
