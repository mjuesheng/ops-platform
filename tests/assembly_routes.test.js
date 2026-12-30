'use strict';

/**
 * 路由装配检查（阶段 0.2）
 *
 * 解决什么问题：
 *   模块自己声明了 router.get('/api/xxx')，但 server.js 从来没把它 init/use 上去，
 *   于是这些接口在生产上根本不存在，而单元测试因为自己 app.use() 挂了一遍，仍然是绿的。
 *   本仓库已确认存在 5 个这样的文件 / 43 条路由（见 tests/assembly/routes.allowlist.json）。
 *
 * 本测试做静态装配分析：不启服务、不连库，只读源码。
 *
 * 两条断言（双向，保证判定表不会腐烂）：
 *   1. 任何"声明了路由却没被挂载"的文件，必须在 allowlist 里登记 → 防止新增不可达接口。
 *   2. allowlist 里的每一条，必须【仍然】不可达 → 防止有人挂上了却忘记改表，
 *      也防止文件被删后留下幽灵条目。
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SERVICE_DIR = path.join(REPO_ROOT, 'Service');
const ALLOWLIST_PATH = path.join(__dirname, 'assembly', 'routes.allowlist.json');

/** 递归收集 Service 下的 .js/.cjs/.mjs */
function walkJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      walkJs(full, out);
    } else if (/\.(js|cjs|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** 模拟 Node 的 require 解析：原样 > .js/.cjs/.mjs > /index.js */
function resolveSpec(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    base + '.js',
    base + '.cjs',
    base + '.mjs',
    path.join(base, 'index.js'),
    path.join(base, 'index.cjs'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const relPath = (file) => path.relative(REPO_ROOT, file).split(path.sep).join('/');

const ROUTE_DECL_RE = /\brouter\.(get|post|put|delete|patch|all)\s*\(\s*(['"`])((?:[^'"`\\]|\\.)*)\2/g;

/** 收集所有"声明了路由"的文件及其路由 */
function collectRouteDeclarations() {
  const declarations = new Map();
  for (const file of walkJs(SERVICE_DIR)) {
    const text = fs.readFileSync(file, 'utf8');
    const routes = [];
    ROUTE_DECL_RE.lastIndex = 0;
    let match;
    while ((match = ROUTE_DECL_RE.exec(text))) {
      routes.push({
        method: match[1].toUpperCase(),
        path: match[3],
        line: text.slice(0, match.index).split('\n').length,
      });
    }
    if (routes.length) declarations.set(file, routes);
  }
  return declarations;
}

/**
 * 从 server.js 出发，算出"真正被挂载"的文件集合。
 * 覆盖 4 种挂载写法：
 *   A. dfxPlatform.<exportKey>.init(...) / .router      —— 经 dfx_platform/index.js 的 export 反查文件
 *   B. const V = require('...') 之后 V.init/.router/.createRouter/app.use(V)
 *   C. app.use(require('...'))
 *   D. 已挂载文件内部的 app.use(require('...'))          —— 子路由
 */
function collectMountedFiles() {
  const mounted = new Set();

  const indexFile = path.join(REPO_ROOT, 'Service', 'dfx_platform', 'index.js');
  const indexText = fs.readFileSync(indexFile, 'utf8');
  const exportKeyToFile = new Map();
  for (const m of indexText.matchAll(/const\s+(\w+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const file = resolveSpec(indexFile, m[2]);
    if (file) exportKeyToFile.set(m[1], file);
  }

  const serverFile = path.join(REPO_ROOT, 'Service', 'api_server', 'server.js');
  // 路由装配已从 server.js 拆到 module-registry / route-registry，静态分析需合并检查
  const serverText = [serverFile, path.join(path.dirname(serverFile), 'module-registry.js'), path.join(path.dirname(serverFile), 'route-registry.js')]
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n');

  // A
  for (const m of serverText.matchAll(/dfxPlatform\.(\w+)\.(?:init|router)\b/g)) {
    const file = exportKeyToFile.get(m[1]);
    if (file) mounted.add(file);
  }

  // B
  const varToFile = new Map();
  for (const m of serverText.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const file = resolveSpec(serverFile, m[2]);
    if (file) varToFile.set(m[1], file);
  }
  const usedVars = new Set();
  for (const m of serverText.matchAll(/app\.use\(\s*(\w+)/g)) usedVars.add(m[1]);
  for (const m of serverText.matchAll(/\b(\w+)\.(?:init|router|createRouter)\b/g)) usedVars.add(m[1]);
  for (const name of usedVars) {
    const file = varToFile.get(name);
    if (file) mounted.add(file);
  }

  // C
  for (const m of serverText.matchAll(/require\(\s*['"]((?:\.\.?\/)[^'"]+)['"]\s*\)/g)) {
    const file = resolveSpec(serverFile, m[1]);
    if (file) mounted.add(file);
  }

  // D：已挂载文件内部再挂子路由，迭代到不动点
  let grew = true;
  while (grew) {
    grew = false;
    for (const host of [...mounted]) {
      const text = fs.readFileSync(host, 'utf8');
      for (const m of text.matchAll(/require\(\s*['"]((?:\.\.?\/)[^'"]+)['"]\s*\)/g)) {
        const context = text.slice(Math.max(0, m.index - 200), m.index + 80);
        // 直接挂载 app.use(require('./x'))，或 require('./x').init(..., router) 把路由注册进宿主 router
        if (!/app\.use\s*\(/.test(context) && !/\binit\s*\(\s*[^)]*\brouter\b/.test(context)) continue;
        const file = resolveSpec(host, m[1]);
        if (file && !mounted.has(file)) {
          mounted.add(file);
          grew = true;
        }
      }
    }
  }

  return mounted;
}

describe('路由装配（防止"声明了却没挂上"）', () => {
  const allowlist = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  const allowlisted = new Map(allowlist.files.map((entry) => [entry.file, entry]));
  const declarations = collectRouteDeclarations();
  const mounted = collectMountedFiles();

  const reachable = [];
  const unreachable = [];
  for (const [file, routes] of declarations) {
    const record = { file: relPath(file), routes: routes.length, detail: routes };
    (mounted.has(file) ? reachable : unreachable).push(record);
  }
  unreachable.sort((a, b) => a.file.localeCompare(b.file));

  test('静态装配分析能识别出路由声明（自检：不要静默变成 0）', () => {
    // 如果解析坏了，下面所有断言都会"假通过"，所以先钉住下限。
    expect(declarations.size).toBeGreaterThan(30);
    const total = [...declarations.values()].reduce((sum, routes) => sum + routes.length, 0);
    expect(total).toBeGreaterThan(400);
    expect(mounted.size).toBeGreaterThan(20);
  });

  test('不允许出现未登记的就不可达路由文件', () => {
    const unknown = unreachable.filter((item) => !allowlisted.has(item.file));
    const describeOne = (item) =>
      `${item.file} 的 ${item.routes} 条路由没有挂到 server.js 上，例如 ${item.detail[0].method} ${item.detail[0].path}（第 ${item.detail[0].line} 行）`;
    expect(unknown.map(describeOne)).toEqual([]);
  });

  test('判定表里的条目必须仍然真的不可达（防止挂上了却忘记改表）', () => {
    const stale = [];
    for (const file of allowlisted.keys()) {
      const reachableNow = reachable.some((item) => item.file === file);
      if (reachableNow) {
        stale.push(`${file} 已经挂载或被删除了，请从 tests/assembly/routes.allowlist.json 移除该条目`);
      }
    }
    expect(stale).toEqual([]);
  });

  test('判定表里每条都必须写明结论与理由', () => {
    const bad = [];
    for (const entry of allowlist.files) {
      if (!['undecided', 'keep', 'delete'].includes(entry.decision)) {
        bad.push(`${entry.file}: decision 非法（${entry.decision}）`);
      }
      if (!entry.reason || entry.reason.trim().length < 10) {
        bad.push(`${entry.file}: 缺少原因说明`);
      }
      if (!entry.area) bad.push(`${entry.file}: 缺少 area 归属`);
    }
    expect(bad).toEqual([]);
  });

  test('判定表声明的路由数与实际一致（防止代码变了表没跟着改）', () => {
    const drift = [];
    for (const entry of allowlist.files) {
      const actual = unreachable.find((item) => item.file === entry.file);
      if (!actual) continue; // 上一条断言会报
      if (actual.routes !== entry.routes) {
        drift.push(`${entry.file}: 判定表写 ${entry.routes} 条，实际 ${actual.routes} 条`);
      }
    }
    expect(drift).toEqual([]);
  });
});
