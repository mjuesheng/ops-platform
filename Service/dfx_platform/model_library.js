'use strict';

/**
 * model_library.js — 「模型库」只读目录（展示 spec 定义）
 *
 * 数据来自 test-models 生成器从 test_models/models 下各 spec 运行时抽取的
 * `_generated.json`：模型 / typed spec / 接口 / Input、Output 字段。
 * 平台直接消费这份结构化定义，不渲染 docs 下的 Markdown，也不把
 * `_scenarios_meta`（00-scenarios 的业务编排）当作「使用场景」。
 *
 * 平台只读，不提供任何写接口。
 * 目录优先级：MODEL_LIBRARY_DIR > debug 工作区 > 生产克隆目录。
 */

const fs = require('fs');
const { canonicalProduct } = require('../api_server/modules/product-codes');
const path = require('path');

const DEFAULT_DIRS = [
    process.env.MODEL_LIBRARY_DIR,
    '/config/workspace_ops/test-models/docs/模型接口文档',
    '/root/workspace/test-models/docs/模型接口文档',
].filter(Boolean);

const MODEL_TITLES = {
    deploy: '部署模型',
    config: '配置模型',
    ops: '业务模型',
    business: '负载模型',
    fault: '故障模型',
    check: '检查模型',
    network: '组网模型',
};

// _generated.json 里的 typed spec 数组
const SPEC_KEYS = [
    'typed_subclasses',
    'typed_configs',
    'typed_ops',
    'typed_business',
    'typed_faults',
    'typed_inspects',
    'typed_monitors',
];

const SUMMARY_LIMIT = 220;
let cache = null;

function httpError(code, message, status) {
    const e = new Error(message);
    e.code = code;
    e.status = status || 500;
    return e;
}

/** 找到真正可用的模型数据目录（必须带 _generated.json）。 */
function dataDir() {
    for (const dir of DEFAULT_DIRS) {
        try {
            if (fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, '_generated.json'))) {
                return dir;
            }
        } catch (e) {
            // 继续找下一个候选
        }
    }
    return null;
}

function text(value) {
    return value == null ? '' : String(value);
}

function firstLine(value) {
    return text(value).split('\n').map(s => s.trim()).find(Boolean) || '';
}

function specList(m) {
    const out = [];
    for (const key of SPEC_KEYS) {
        const list = Array.isArray(m[key]) ? m[key] : [];
        for (const item of list) {
            if (item && item.name) out.push(item);
        }
    }
    return out;
}

function normField(f) {
    return {
        name: text(f && f.name),
        type: text(f && f.type),
        description: text(f && f.description),
        unit: text(f && f.unit),
        range: text(f && f.range),
        required: !!(f && f.required),
        default: f ? f.default : null,
        example: f ? f.example : null,
    };
}

function normIo(io) {
    if (!io) return null;
    return {
        name: text(io.name),
        docstring: text(io.docstring),
        fields: (Array.isArray(io.fields) ? io.fields : []).map(normField),
    };
}

function normInterfaces(interfaces) {
    if (!interfaces || typeof interfaces !== 'object') return [];
    return Object.entries(interfaces).map(([name, io]) => ({
        name,
        input: normIo(io && io.Input),
        output: normIo(io && io.Output),
    }));
}

function buildSpecSummary(model, spec) {
    const interfaces = normInterfaces(spec.interfaces);
    const fields = [];
    for (const it of interfaces) {
        for (const side of [it.input, it.output]) {
            if (side) side.fields.forEach(f => fields.push(f.name));
        }
    }
    const products = Array.isArray(spec.products) ? spec.products.map(String) : [];
    const category = text(spec.category);
    const layer = text(spec.layer);
    const group = category || layer || '未分类';
    const terms = [
        model.name, model.title, spec.name, category, layer, ...products, ...fields,
        text(spec.docstring), text(spec.capability),
    ].filter(Boolean);
    return {
        id: `${model.name}/${spec.name}`,
        model: model.name,
        name: text(spec.name),
        category,
        layer,
        group,
        products,
        interface_names: interfaces.map(it => it.name),
        summary: firstLine(spec.docstring).slice(0, SUMMARY_LIMIT),
        search_terms: [...new Set(terms)],
    };
}

function loadRaw() {
    const root = dataDir();
    if (!root) {
        throw httpError('MODEL_LIBRARY_NOT_FOUND',
            '模型库数据目录未找到，请检查 MODEL_LIBRARY_DIR 或 test-models 克隆', 503);
    }
    const generatedPath = path.join(root, '_generated.json');
    const st = fs.statSync(generatedPath);
    const cacheKey = `${generatedPath}:${st.mtimeMs}`;
    if (cache && cache.key === cacheKey) return { root, st, raw: cache.raw };
    const raw = JSON.parse(fs.readFileSync(generatedPath, 'utf8'));
    cache = { key: cacheKey, raw };
    return { root, st, raw };
}

function matchesProduct(spec, product) {
    if (!product) return true;
    const scope = canonicalProduct(product) || product;
    return Array.isArray(spec.products) && spec.products.some(value => canonicalProduct(value) === scope);
}

function buildCatalog(product) {
    const { root, st, raw } = loadRaw();
    const models = [];
    for (const m of raw) {
        if (!m || m._scenarios_meta || !m.name) continue;
        const title = MODEL_TITLES[m.name] || m.name;
        const model = { name: m.name, title };
        const specs = specList(m).filter(spec => matchesProduct(spec, product)).map(spec => buildSpecSummary(model, spec));
        if (product && !specs.length) continue;
        const categories = new Set();
        const products = new Set();
        specs.forEach(s => {
            if (s.group) categories.add(s.group);
            s.products.forEach(p => products.add(p));
        });
        const interfaceDefs = Array.isArray(m.interfaces) ? m.interfaces : [];
        models.push({
            key: m.name,
            name: m.name,
            title,
            module: text(m.module),
            description: firstLine(m.module_docstring),
            interface_defs: interfaceDefs.map(it => ({
                name: text(it && it.name),
                params: Array.isArray(it && it.params) ? it.params : [],
                return_type: text(it && it.return_type),
                docstring: text(it && it.docstring),
            })),
            spec_count: specs.length,
            interface_count: interfaceDefs.length,
            category_count: categories.size,
            categories: [...categories].sort((a, b) => a.localeCompare(b)),
            products: [...products].sort((a, b) => a.localeCompare(b)),
            specs,
        });
    }

    const categorySet = new Set();
    const productSet = new Set();
    models.forEach(m => {
        m.categories.forEach(c => categorySet.add(c));
        m.products.forEach(p => productSet.add(p));
    });
    return {
        summary: {
            models: models.length,
            specs: models.reduce((n, m) => n + m.spec_count, 0),
            interfaces: models.reduce((n, m) => n + m.interface_defs.length, 0),
            categories: categorySet.size,
            products: productSet.size,
        },
        models,
        usage_scenarios: {
            status: 'planned',
            note: '使用场景说明整理中，后续补充。',
        },
        source: {
            dir: root,
            generated_at: st.mtime.toISOString(),
        },
    };
}

/** 读取单个 spec 的完整定义（含 Input / Output 字段）。 */
function getSpec(id, product) {
    const specId = text(id).trim();
    if (!specId) throw httpError('BAD_SPEC_ID', '缺少 spec id', 400);
    const { raw } = loadRaw();
    const [modelName, specName] = specId.split('/');
    const m = raw.find(x => x && !x._scenarios_meta && x.name === modelName);
    if (!m) throw httpError('SPEC_NOT_FOUND', `模型不存在：${modelName}`, 404);
    const spec = specList(m).find(s => s.name === specName);
    if (!spec || !matchesProduct(spec, product)) throw httpError('SPEC_NOT_FOUND', `spec 不存在：${specId}`, 404);

    const interfaces = normInterfaces(spec.interfaces);
    return {
        id: specId,
        model: m.name,
        model_title: MODEL_TITLES[m.name] || m.name,
        name: text(spec.name),
        category: text(spec.category),
        layer: text(spec.layer),
        group: text(spec.category) || text(spec.layer) || '未分类',
        products: Array.isArray(spec.products) ? spec.products.map(String) : [],
        script: text(spec.script),
        handler: text(spec.handler),
        docstring: text(spec.docstring),
        capability: text(spec.capability),
        interfaces,
        model_interfaces: (Array.isArray(m.interfaces) ? m.interfaces : []).map(it => ({
            name: text(it && it.name),
            params: Array.isArray(it && it.params) ? it.params : [],
            return_type: text(it && it.return_type),
            docstring: text(it && it.docstring),
        })),
    };
}

module.exports = { buildCatalog, getSpec, dataDir, MODEL_TITLES };
