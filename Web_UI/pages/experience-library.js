/**
 * experience-library.js — 经验库维护页（经验共享方案 · 阶段 4）
 *
 * 本页只做**只读展示**：文件树、模糊搜索、正文渲染（复用 AI 会话的 Markdown 渲染）。
 * 要改经验不在这里直接写，而是跳到 AI 会话，由经验管理技能改——整页复用同一个
 * 经验维护会话，改哪儿靠提示词里的文件相对路径（+ 选中的那段文字）定位。
 *
 * 与「经验库管理」（page-experience，诊断脚本）不是一回事：
 * 那个是巡检发现问题时推荐的诊断脚本；这个是技能经验条目的正文查看。
 */

let elCurrentFile = null;
let elFileTree = [];

const EL_API = '/api/testclaw/experience-library';

function initExperienceLibraryPage() {
    if (typeof switchKbTab === 'function') switchKbTab('experience');
    // 从 AI 运维详情记录点经验ID跳过来：新标签页地址带 #experience-library?expId=xxx，
    // 等文件树就绪后按索引定位文件、打开并高亮。
    const params = typeof getPageParams === 'function' ? getPageParams() : {};
    const expId = String((params && params.expId) || '').trim().toLowerCase();
    loadElFileTree().then(() => {
        if (expId) elOpenExperienceId(expId);
    });
    loadElStats();
    loadElCommits();
    const view = document.getElementById('el-view');
    if (view) {
        view.addEventListener('mouseup', elOnViewMouseUp);
        view.addEventListener('click', elOnViewClick);
    }
    elBindSelFloatDismiss();
    document.getElementById('el-file-tree')?.addEventListener('click', elOnTreeClick);
    document.getElementById('el-search-results')?.addEventListener('click', elOnSearchClick);
}

/**
 * 把接口错误翻成人话。403 REVIEW_AUTH_NOT_READY 不是"加载失败"，而是身份校验未就绪——
 * 这两者对使用者意味着完全不同的事，不能混成一句"加载失败"。
 */
function describeElError(code) {
    const map = {
        UNAUTHENTICATED: '未登录，请先登录后再操作',
        REVIEW_AUTH_NOT_READY: '人工审核入口已被关闭，暂时不能在这里改经验',
        REVIEW_AUTH_BYPASS_MOCK: '当前是内网免登录白名单的临时身份，不能代表真实操作人。请从 IDTrust 正式登录后再操作',
        EDITOR_NOT_AUTHORIZED: '你没有经验库维护权限，请联系管理员把你的工号加入 config/roles.yaml 的 experience_library_editor',
        REPO_NOT_CONFIGURED: '平台还没配置经验仓库（config/experience_git.yaml）',
        CLONE_FAILED: '平台克隆经验仓库失败，请检查仓库地址与凭证',
        FETCH_FAILED: '平台拉取经验仓库失败，检查网络与凭证',
        REPO_UNAVAILABLE: '经验仓库暂不可用',
    };
    return map[code] || code || '未知错误';
}

/**
 * 同步失败提示：后端拉不到远端时会退回本地副本并把 stale=true 带回来。
 * 这种情况内容照常展示，只是可能不是最新——用一条黄色提示说明，不清空页面。
 */
function elShowSyncWarning(data) {
    const box = document.getElementById('el-sync-warning');
    if (!box) return;
    if (data && data.stale) {
        box.innerHTML = `<div class="pl-warn" role="status">
            ${escapeHtmlEl(data.sync_warning || '从远端同步失败，内容可能不是最新，稍后点刷新重试。')}
            ${data.head ? `<span style="opacity:.8">（本地副本 ${escapeHtmlEl(String(data.head).slice(0, 8))}）</span>` : ''}
        </div>`;
    } else {
        box.innerHTML = '';
    }
}

function destroyExperienceLibraryPage() {
    if (typeof destroyProductLibraryPage === 'function') destroyProductLibraryPage();
    document.getElementById('el-file-tree')?.removeEventListener('click', elOnTreeClick);
    document.getElementById('el-search-results')?.removeEventListener('click', elOnSearchClick);
    if (elSearchTimer) {
        clearTimeout(elSearchTimer);
        elSearchTimer = null;
    }
}

// ---------- 文件树 ----------

async function loadElFileTree() {
    const box = document.getElementById('el-file-tree');
    if (box) box.innerHTML = '<div class="loading" style="padding:12px"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';
    try {
        const resp = await fetch(`${EL_API}/files`);
        const data = await resp.json();
        if (!data.success) throw new Error(describeElError(data.error));
        elFileTree = data.files || [];
        renderElFileTree();
        const headEl = document.getElementById('el-head');
        if (headEl) headEl.textContent = `${data.branch || ''} @ ${(data.head || '').slice(0, 8)}`;
        elShowSyncWarning(data);
    } catch (e) {
        elFileTree = [];
        if (box) {
            box.innerHTML = `<div style="padding:12px;color:var(--danger,#d33);font-size:13px">
                ${escapeHtmlEl(e.message)}</div>`;
        }
    }
}

// 折叠状态按目录名存浏览器本地，刷新后保持
const EL_TREE_COLLAPSED_KEY = 'el:tree:collapsed';

function elCollapsedDirs() {
    try { return new Set(JSON.parse(localStorage.getItem(EL_TREE_COLLAPSED_KEY) || '[]')); }
    catch (e) { return new Set(); }
}

function elToggleDir(dir) {
    const set = elCollapsedDirs();
    if (set.has(dir)) set.delete(dir); else set.add(dir);
    try { localStorage.setItem(EL_TREE_COLLAPSED_KEY, JSON.stringify([...set])); } catch (e) { /* 忽略 */ }
    renderElFileTree();
}

function elOnTreeClick(event) {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.dir !== undefined) elToggleDir(button.dataset.dir);
    else if (button.dataset.path) openElFile(encodeURIComponent(button.dataset.path));
}

function renderElFileTree() {
    const box = document.getElementById('el-file-tree');
    if (!box) return;
    if (!elFileTree.length) {
        box.innerHTML = '<dfx-state data-kind="empty" data-label="暂无文件"></dfx-state>';
        return;
    }
    const focused = box.contains(document.activeElement) ? document.activeElement : null;
    const groups = new Map();
    for (const file of elFileTree) {
        const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '(根)';
        if (!groups.has(dir)) groups.set(dir, []);
        groups.get(dir).push(file);
    }
    const collapsed = elCollapsedDirs();
    box.innerHTML = [...groups.keys()].sort().map(dir => {
        const files = groups.get(dir);
        const expanded = !collapsed.has(dir);
        const children = expanded ? files.map(file => {
            const selected = elCurrentFile === file.path;
            return `<button type="button" class="el-file-item" data-path="${escapeHtmlEl(file.path)}"
                    aria-current="${selected ? 'true' : 'false'}" title="${escapeHtmlEl(file.path)}">
                <span>${escapeHtmlEl(file.path.split('/').pop())}</span>
                <span class="kb-muted">${escapeHtmlEl(file.size)} B</span>
            </button>`;
        }).join('') : '';
        return `<div class="el-dir">
            <button type="button" class="el-dir-head" data-dir="${escapeHtmlEl(dir)}" aria-expanded="${expanded}">
                <span aria-hidden="true">${expanded ? '▾' : '▸'}</span>
                <span>${escapeHtmlEl(dir)}</span>
                <span class="kb-muted">${files.length}</span>
            </button>
            ${children}
        </div>`;
    }).join('');
    if (focused) {
        [...box.querySelectorAll('button')].find(button =>
            focused.dataset.dir === button.dataset.dir && focused.dataset.path === button.dataset.path
        )?.focus({ preventScroll: true });
    }
}

async function openElFile(encodedPath) {
    const path = decodeURIComponent(encodedPath);
    elCurrentFile = path;
    elHideSelFloat();
    renderElFileTree();
    const titleEl = document.getElementById('el-editor-title');
    const view = document.getElementById('el-view');
    if (titleEl) titleEl.textContent = path;
    if (view) {
        view.scrollTop = 0;
        view.innerHTML = '<dfx-state data-kind="loading" data-label="读取正文…"></dfx-state>';
    }
    try {
        const resp = await fetch(`${EL_API}/files/${encodeURIComponent(path).replace(/%2F/g, '/')}`);
        const data = await resp.json();
        if (elCurrentFile !== path) return;
        if (!data.success) throw new Error(data.error || '读取失败');
        // 复用 AI 会话页的 Markdown 渲染（marked + sanitize 白名单），不另写一套
        if (view) {
            view.innerHTML = elRenderMarkdown(data.content || '');
            // 给标题补 id，让页内锚点 [目录](#某标题) 能滚到对应位置；
            // 给外链补新标签打开；仓库内 .md 相对链接改由点击委托在页内跳转。
            view.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => {
                const text = (h.textContent || '').trim();
                if (text && !h.id) h.id = elAnchorId(text);
            });
            view.querySelectorAll('a[href]').forEach(a => {
                const href = a.getAttribute('href') || '';
                if (href.startsWith('#')) return; // 页内锚点，交给点击处理
                if (/\.md$/i.test(href.split('#')[0].split('?')[0])) return; // 仓库内文件，交给点击处理
                a.setAttribute('target', '_blank');
                a.setAttribute('rel', 'noopener noreferrer');
            });
        }
    } catch (e) {
        if (view && elCurrentFile === path) {
            view.innerHTML = `<p class="kb-error">读取失败：${escapeHtmlEl(e.message)}</p>`;
        }
    }
}

/** 经验正文是 Markdown，交给 AI 会话页同一套渲染器；缺失时退回纯文本转义。 */
function elRenderMarkdown(md) {
    if (typeof formatMessageContent === 'function') {
        // 经验正文常用 [目录](#目录)、[xxx](01_xxx.md) 这类相对链接，放行（仅渲染层）
        return formatMessageContent(md, { allowRelativeLinks: true });
    }
    return `<pre style="white-space:pre-wrap;word-break:break-word;font-family:inherit;margin:0">
        ${escapeHtmlEl(md)}</pre>`;
}

/**
 * 标题文本 → 锚点 id。经验里的 `[目录](#目录)` 这类锚点是按**标题原文**写的，
 * 所以 id 直接取标题文本（去掉首尾空白），保证 `#目录` 能对上含"目录"二字的标题。
 * 若文本里有重复标题，后出现的会覆盖 id——经验条目里标题基本唯一，够用。
 */
function elAnchorId(text) {
    return String(text || '').trim();
}

// ---------- 经验ID 深链 ----------
//
// AI 运维详情记录里点「经验 99a46443」会在新标签页打开
// `#experience-library?expId=99a46443`。落到本页后先查正文里的
// `| **经验ID** | xxxxxxxx |` 索引定位文件，再打开并高亮该ID。
let elExperienceIdPromise = null;

function elLoadExperienceIdIndex() {
    if (!elExperienceIdPromise) {
        elExperienceIdPromise = fetch(`${EL_API}/ids`)
            .then(r => r.json())
            .then(d => (d && d.success && d.ids) || {})
            .catch(() => ({}));
    }
    return elExperienceIdPromise;
}

async function elOpenExperienceId(id) {
    const expId = String(id || '').trim().toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(expId)) return;
    let filePath = '';
    try {
        const ids = await elLoadExperienceIdIndex();
        filePath = ids[expId] || '';
    } catch (e) { /* 落到搜索兜底 */ }
    // 索引里没有（例如刚提交、缓存还没刷新）就退回全文搜索：
    // 按ID搜到的第一条正文文件通常就是定义它的那一份。
    if (!filePath) {
        try {
            const resp = await fetch(`${EL_API}/search?q=${encodeURIComponent(expId)}&limit=1`);
            const data = await resp.json();
            const hit = data && data.success && data.hits && data.hits[0];
            if (hit && hit.path) filePath = hit.path;
        } catch (e) { /* 忽略，下面统一提示 */ }
    }
    if (!filePath) {
        if (typeof showToast === 'function') showToast(`未在经验库中找到 ${expId}`, 'error');
        return;
    }
    await openElFile(encodeURIComponent(filePath));
    elHighlightExperienceId(expId);
}

/** 把正文里命中的ID包成 <mark>，并滚动到第一处。 */
function elHighlightExperienceId(id) {
    const view = document.getElementById('el-view');
    const needle = String(id || '').trim().toLowerCase();
    if (!view || !needle) return false;
    const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'MARK']);
    const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.nodeValue || node.nodeValue.toLowerCase().indexOf(needle) < 0) {
                return NodeFilter.FILTER_REJECT;
            }
            for (let p = node.parentElement; p && p !== view; p = p.parentElement) {
                if (SKIP.has(p.tagName)) return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let first = null;
    for (const node of nodes) {
        const text = node.nodeValue;
        const re = new RegExp(needle, 'ig');
        let m, last = 0, frag = null;
        while ((m = re.exec(text))) {
            if (!frag) frag = document.createDocumentFragment();
            if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
            const mark = document.createElement('mark');
            mark.className = 'el-exp-highlight';
            mark.textContent = m[0];
            frag.appendChild(mark);
            if (!first) first = mark;
            last = m.index + m[0].length;
        }
        if (frag) {
            if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
            node.parentNode.replaceChild(frag, node);
        }
    }
    if (first && typeof first.scrollIntoView === 'function') {
        first.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    return !!first;
}

/**
 * 正文内的链接点击（事件委托，绑在 #el-view 上）：
 *  - `#xxx` 页内锚点 → 滚动到对应 id 的标题；
 *  - `xxx.md`（仓库内相对路径）→ 在当前经验库页打开该文件（复用 openElFile）；
 *  - 其余（http(s) 外链）→ 默认行为，新标签打开。
 * 避免相对链接被浏览器当成当前页面路径去导航。
 */
function elOnViewClick(ev) {
    const a = ev.target.closest && ev.target.closest('a[href]');
    if (!a) return;
    // marked 会把中文 href 做 URL 编码（#现象 → #%E7%8E%B0%E8%B1%A1），先解码再判断
    let href = a.getAttribute('href') || '';
    try { href = decodeURIComponent(href); } catch (e) { /* 非法编码保持原样 */ }
    if (href.startsWith('#')) {
        ev.preventDefault();
        const id = href.slice(1);
        const view = document.getElementById('el-view');
        const target = view && (view.querySelector(`[id="${CSS.escape(id)}"]`)
            || Array.from(view.querySelectorAll('h1,h2,h3,h4,h5,h6'))
                .find(h => h.textContent.trim() === id));
        if (target && view) {
            // 用相对容器可视区的矩形差算滚动量，避免 offsetParent 不一致导致滚错
            const delta = target.getBoundingClientRect().top - view.getBoundingClientRect().top;
            view.scrollTo({ top: view.scrollTop + delta - 8, behavior: 'smooth' });
        }
        return;
    }
    if (/\.md$/i.test(href.split('#')[0].split('?')[0])) {
        ev.preventDefault();
        elOpenHrefMdFile(href); // 已解码
    }
}

/**
 * 打开正文里指向的另一个经验文件。href 是相对当前文件所在目录的路径，
 * 需归一成相对经验库根的路径（经验库 API 的 files 路径形如 `00_ops_exp/xx.md`）。
 */
function elOpenHrefMdFile(href) {
    const clean = href.split('#')[0].split('?')[0];
    const cur = elCurrentFile || '';
    const curDir = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/')) : '';
    const norm = elNormalizeRelPath(curDir, clean);
    if (!norm) return;
    openElFile(encodeURIComponent(norm));
}

/** 把 rel 相对 curDir 归一成不含 `.`/`..` 的仓库相对路径；越界返回 null。 */
function elNormalizeRelPath(curDir, rel) {
    const stack = curDir ? curDir.split('/') : [];
    for (const part of String(rel).split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (!stack.length) return null;
            stack.pop();
            continue;
        }
        stack.push(part);
    }
    return stack.join('/');
}

// ---------- 模糊搜索 ----------

let elSearchTimer = null;
let elSearchSeq = 0;

function onElSearchInput(value) {
    const q = String(value || '').trim();
    const clearBtn = document.getElementById('el-search-clear');
    if (clearBtn) clearBtn.style.display = q ? '' : 'none';
    if (elSearchTimer) clearTimeout(elSearchTimer);
    if (!q) return clearElSearch(true);
    // 输入停顿 300ms 再查，避免每敲一个字打一次接口
    elSearchTimer = setTimeout(() => runElSearch(q), 300);
}

async function runElSearch(q) {
    const box = document.getElementById('el-search-results');
    const tree = document.getElementById('el-file-tree');
    if (!box) return;
    const seq = ++elSearchSeq;
    box.innerHTML = '<div class="loading" style="padding:8px;font-size:12px"><dfx-state data-kind="loading" data-label="搜索中..."></dfx-state></div>';
    try {
        const resp = await fetch(`${EL_API}/search?q=${encodeURIComponent(q)}`);
        const data = await resp.json();
        if (seq !== elSearchSeq) return; // 已有更新的查询，丢弃这次结果
        if (!data.success) throw new Error(describeElError(data.error));
        renderElSearchResults(data);
        // 有查询时隐藏文件树，结果取代它
        if (tree) tree.style.display = 'none';
    } catch (e) {
        if (seq !== elSearchSeq) return;
        box.innerHTML = `<div style="padding:8px;color:var(--danger,#d33);font-size:12px">
            ${escapeHtmlEl(e.message)}</div>`;
    }
}

function elOnSearchClick(event) {
    const button = event.target.closest('[data-search-path]');
    if (button) openElFileFromSearch(encodeURIComponent(button.dataset.searchPath));
}

function renderElSearchResults(data) {
    const box = document.getElementById('el-search-results');
    if (!box) return;
    const hits = data.hits || [];
    if (!hits.length) {
        box.innerHTML = `<p class="kb-muted" role="status">没有匹配「${escapeHtmlEl(data.query)}」的经验</p>`;
        return;
    }
    const rows = hits.map(hit => {
        const slash = hit.path.lastIndexOf('/');
        const name = hit.path.slice(slash + 1);
        const dir = slash < 0 ? '' : hit.path.slice(0, slash);
        const snippets = (hit.snippets || []).map(snippet =>
            `<span class="kb-search-snippet" title="${escapeHtmlEl(snippet.text)}">L${escapeHtmlEl(snippet.line)} · ${escapeHtmlEl(snippet.text)}</span>`
        ).join('');
        return `<button type="button" class="kb-search-hit" data-search-path="${escapeHtmlEl(hit.path)}">
            <strong>${escapeHtmlEl(name)}</strong>
            ${dir ? `<span class="kb-muted">${escapeHtmlEl(dir)}</span>` : ''}
            ${snippets}
        </button>`;
    }).join('');
    const limit = data.total >= 50 ? '（已达上限，请缩小范围）' : '';
    box.innerHTML = `<p class="kb-search-count kb-muted" role="status">命中 ${hits.length} 个文件${limit}</p>${rows}`;
}

function openElFileFromSearch(encodedPath) {
    // 点结果直接打开那个文件；保留搜索框内容，方便再点别的结果
    openElFile(encodedPath);
}

function clearElSearch(silent) {
    if (elSearchTimer) { clearTimeout(elSearchTimer); elSearchTimer = null; }
    elSearchSeq++;
    const input = document.getElementById('el-search-input');
    if (input && !silent) input.value = '';
    const clearBtn = document.getElementById('el-search-clear');
    if (clearBtn) clearBtn.style.display = 'none';
    const box = document.getElementById('el-search-results');
    if (box) box.innerHTML = '';
    const tree = document.getElementById('el-file-tree');
    if (tree) tree.style.display = '';
}

// ---------- 让 AI 修改（跳转经验维护会话） ----------

// 整个经验维护页复用同一条 AI 会话；按文件/选中文本定位改哪儿，都写在提示词里。
// 会话不靠浏览器本地记：会话页按固定名称「运维经验修改」找，没有就新建。
// 这样换浏览器、清缓存、换工作区都能落到同一条维护会话上。
let elPendingSelection = '';

/** 拼预填提示词：固定指令 + 经验文件相对路径（有选中文本时再带上该段帮助定位）。 */
function elBuildPrompt(selection) {
    const lines = [
        '请使用经验管理技能修改技能经验库。',
        '先按下面的相对路径找到经验文件，再动手改：',
    ];
    if (elCurrentFile) lines.push(`经验文件（相对路径）：${elCurrentFile}`);
    else lines.push('（还没有选中具体文件，请先问我改哪一个文件）');
    const sel = String(selection || '').trim();
    if (sel) {
        lines.push('', '要修改的就是这段文字（据此定位）：', '```', sel, '```');
    }
    return lines.join('\n');
}

/**
 * 跳到 AI 会话页，带预填提示词。
 * 只传 src=el，不带 thread：会话页按名称「运维经验修改」定位，没有就新建。
 */
function elOpenAiSession(selection) {
    const params = new URLSearchParams();
    params.set('tab', 'runtime');
    params.set('src', 'el');
    params.set('prompt', elBuildPrompt(selection));
    elHideSelFloat();
    window.open(`#ai-assistant?${params.toString()}`, '_blank');
}

function elOpenAiSessionForSelection() {
    const sel = elPendingSelection;
    elPendingSelection = '';
    elOpenAiSession(sel);
}

// ---------- 选中文本浮层 ----------

/** 鼠标松开后若选中了正文里的一段，就在鼠标旁浮出「让 AI 修改」按钮。 */
function elOnViewMouseUp(e) {
    const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
    const text = sel ? String(sel.toString() || '').trim() : '';
    const view = document.getElementById('el-view');
    // 选区必须落在正文区内，且不能是空选（单击会形成一个空选区）
    if (!text || !sel.rangeCount || !view || !view.contains(sel.anchorNode)) {
        elHideSelFloat();
        return;
    }
    elPendingSelection = text;
    elShowSelFloat(e.clientX, e.clientY);
}

function elShowSelFloat(x, y) {
    const btn = document.getElementById('el-sel-float');
    if (!btn) return;
    btn.style.display = '';
    // 先显示再量宽高，避免超出视口右侧/底部
    const w = btn.offsetWidth || 96;
    const h = btn.offsetHeight || 28;
    const left = Math.min(x + 6, window.innerWidth - w - 8);
    const top = Math.min(y + 6, window.innerHeight - h - 8);
    btn.style.left = `${Math.max(4, left)}px`;
    btn.style.top = `${Math.max(4, top)}px`;
}

function elHideSelFloat() {
    const btn = document.getElementById('el-sel-float');
    if (btn) btn.style.display = 'none';
}

/** 点击别处、滚动正文、切换文件时收起浮层，避免它赖在屏幕上。 */
function elBindSelFloatDismiss() {
    document.addEventListener('mousedown', ev => {
        const btn = document.getElementById('el-sel-float');
        if (btn && ev.target === btn) return; // 点按钮本身不收起
        elHideSelFloat();
    });
    const view = document.getElementById('el-view');
    if (view) view.addEventListener('scroll', elHideSelFloat, { passive: true });
    window.addEventListener('resize', elHideSelFloat);
}

// ---------- 经验统计 ----------

async function loadElStats() {
    const box = document.getElementById('el-stats');
    try {
        const resp = await fetch(`${EL_API}/stats`);
        const data = await resp.json();
        if (!data.success) throw new Error(describeElError(data.error));
        renderElStats(data);
        elShowSyncWarning(data);
    } catch (e) {
        if (box) {
            box.innerHTML = `<div style="color:var(--danger,#d33);font-size:12px">
                ${escapeHtmlEl(e.message)}</div>`;
        }
    }
}

const EL_CONCLUSION_TEXT = {
    not_bug: '非问题', known_bug: '已知 bug', bug: '问题',
    pending: '待定', manual_processing: '人工处理',
};

// 结论/类别用的配色（同一色系，bar 用）
const EL_STAT_COLORS = {
    '简单经验': '#3b82f6', '复杂经验': '#4f8fcf', '临时经验': '#f59e0b',
    not_bug: '#16a34a', known_bug: '#f59e0b', bug: '#dc2626',
    pending: '#6b7280', manual_processing: '#0ea5e9',
    hci: '#3b82f6', scp: '#4f8fcf', acg: '#10b981',
};

/** 数字卡：一个数值 + 一个标签，等分容器宽度；高度撑满容器。 */
function elKpi(value, label, color) {
    return `<div style="flex:1 1 0;min-width:0;display:flex;flex-direction:column;
                justify-content:center;text-align:center;padding:12px 10px;border-radius:8px;
                background:var(--surface-2);border:1px solid var(--bd)">
        <div style="font-size:30px;font-weight:700;line-height:1.15;color:${color || 'inherit'}">
            ${escapeHtmlEl(String(value))}</div>
        <div style="font-size:12px;color:var(--t2);margin-top:6px">${escapeHtmlEl(label)}</div>
    </div>`;
}

/** 一条横向比例条：标签 + 进度 + 数值。 */
function elStatBar(label, value, total, color) {
    const pct = total > 0 ? Math.round((value / total) * 100) : 0;
    return `<div style="display:flex;align-items:center;gap:8px;margin:6px 0">
        <span style="flex:0 0 64px;font-size:12px;color:var(--t2)">${escapeHtmlEl(label)}</span>
        <span style="flex:1;height:8px;border-radius:4px;background:var(--bd);overflow:hidden">
            <span style="display:block;height:100%;width:${pct}%;background:${color || '#3b82f6'}"></span>
        </span>
        <span style="flex:0 0 56px;text-align:right;font-size:12px;font-weight:600">
            ${value}<span style="color:var(--t2);font-weight:400"> · ${pct}%</span></span>
    </div>`;
}

/**
 * 统计区块外框：标题 + 内容，四块（总览 / 按人 / 结论分布 / 产品覆盖）共用。
 * 行高由外部传进来（各块要等高，且「按人」会随人数变长，不能各自撑高）；
 * 内容超出时在自己框内滚动，不把整行拉长。
 * headRight 放标题右侧的附属控件（如活跃度窗口切换）。
 */
function elStatPanel(title, inner, headRight, minHeight) {
    // title 是纯文本；标题右侧附加说明（如窗口合计）由调用方拼进 titleHtml，
    // 拼进去的部分已是转义/受控 HTML，不能再被整体转义一次。
    const titleHtml = typeof title === 'object' && title !== null
        ? `${escapeHtmlEl(title.text)}${title.append || ''}`
        : escapeHtmlEl(title);
    const h = minHeight ? `height:${minHeight}px;` : '';
    return `<div style="display:flex;flex-direction:column;min-width:0;${h}
                border:1px solid var(--bd);border-radius:8px;padding:12px 14px">
        <div style="display:flex;align-items:center;justify-content:flex-start;
                    gap:10px;flex-wrap:wrap;margin-bottom:10px">
            <span style="font-size:12px;font-weight:600;color:var(--t2)">${titleHtml}</span>
            ${headRight ? `<span style="margin-left:auto">${headRight}</span>` : ''}
        </div>
        <div style="flex:1;min-width:0;overflow:auto">${inner}</div>
    </div>`;
}

// 当前选中的活跃度窗口：'' = 全量（沿用 by_author_activity），否则 '7d' / '30d'
let elStatWindow = '';
let elStatsCache = null;

/** 切换活跃度统计窗口并重渲染。 */
function elSetStatWindow(key) {
    elStatWindow = key;
    if (elStatsCache) renderElStats(elStatsCache);
}

/** 窗口切换按钮组。 */
function elStatWindowBar(s) {
    const windows = s.recent_windows || [];
    if (!windows.length) return '';
    const opts = [{ key: '', label: '全部' }, ...windows.map(w => ({ key: w.key, label: w.label }))];
    const btn = o => {
        const on = elStatWindow === o.key;
        return `<button type="button" onclick="elSetStatWindow('${o.key}')"
            style="padding:3px 10px;border-radius:6px;font-size:12px;cursor:pointer;
            border:1px solid ${on ? 'var(--c,#3b82f6)' : 'var(--bd)'};
            background:${on ? 'rgba(59,130,246,0.15)' : 'transparent'};
            color:${on ? 'var(--c,#3b82f6)' : 'var(--t2)'}">${escapeHtmlEl(o.label)}</button>`;
    };
    // 不写「活跃度窗口」这个前缀：按钮本身就写着「全部 / 近一周 / 近一月」，
    // 前缀一句会把这行撑到换行，把面板顶高。
    return `<span style="display:flex;gap:6px;align-items:center;flex-wrap:nowrap">
        ${opts.map(btn).join('')}</span>`;
}

/** 取当前窗口下某人 { add, modify }。空窗口→全量 by_author_activity。 */
function elActivityOf(s, author) {
    if (!elStatWindow) {
        const a = (s.by_author_activity || {})[author] || {};
        return { add: a.add || 0, modify: a.modify || 0 };
    }
    const rec = (s.recent_activity || {})[elStatWindow] || {};
    return ((rec.by_author || {})[author]) || { add: 0, modify: 0 };
}

/**
 * 取当前窗口下某人的分类计数。
 *
 * 全部：按归属的存量（谁写的算谁）；
 * 近一周/近一月：窗口内**新增**条目的分类，只算新增不算修改——
 * 修改不改变归属，否则同一份存量会被反复计进窗口。
 */
function elCategoryOf(s, author) {
    if (!elStatWindow) return (s.by_author_category || {})[author] || {};
    const rec = (s.recent_activity || {})[elStatWindow] || {};
    return (rec.by_author_category || {})[author] || {};
}

function renderElStats(s) {
    elStatsCache = s;
    const box = document.getElementById('el-stats');
    if (!box) return;
    const cat = s.category || {};
    const order = s.category_order || ['简单经验', '复杂经验', '临时经验'];
    const envDist = s.env_dist || {};
    const envTypes = s.env_types || ['hci', 'scp', 'acg'];
    const concl = s.conclusion_dist || {};

    // 行高由内容最多的一行决定：「按人」随人数变长，若各行各自撑高，
    // 上面的总览 / 分布会被拉得很难看。这里按当前数据算出三个高度，
    // 每行内各块统一用该行高度，超出的块在框内滚动。
    const PANEL_PAD = 14;   // 面板内边距（上下各一份）
    const HEAD_H = 25;      // 标题行：12px 字 + 10px 下间距
    const barH = (bars) => HEAD_H + bars * 24 + 12 + PANEL_PAD * 2;

    // ---- 总览：总数 + 三类，四个小卡等分 ----
    const kpis = [elKpi(s.total || 0, '经验总数', 'var(--t1,inherit)')];
    for (const c of order) kpis.push(elKpi(cat[c] || 0, c, EL_STAT_COLORS[c]));
    // 卡片撑满面板内容高度：面板被同排的「按人」拉高时，数字卡跟着变高，
    // 不会在下面留一截空白。
    const overviewHtml = `<div style="display:flex;gap:10px;flex-wrap:wrap;height:100%">${kpis.join('')}</div>`;

    // ---- 结论分布 ----
    const conclKeys = Object.keys(concl).filter(k => concl[k] > 0)
        .sort((a, b) => concl[b] - concl[a]);
    const conclTotal = conclKeys.reduce((n, k) => n + concl[k], 0);
    const conclHtml = conclKeys.length
        ? conclKeys.map(k => elStatBar(EL_CONCLUSION_TEXT[k] || k, concl[k], conclTotal,
            EL_STAT_COLORS[k])).join('')
        : '<div style="font-size:12px;color:var(--t2)">（无）</div>';

    // 产品覆盖的百分比基准用「条数总和」——因为「所有」会把一条经验摊到多个产品，
    // 各产品合计可能 > 经验总数，这里如实按各自条数占总覆盖的比例画。
    const envTotal = envTypes.reduce((n, e) => n + (envDist[e] || 0), 0);
    const envHtml = envTypes.map(e =>
        elStatBar(e.toUpperCase(), envDist[e] || 0, envTotal, EL_STAT_COLORS[e])).join('');

    // ---- 按人 ----
    // 窗口切换条挂在面板标题右侧；选中非「全部」窗口时，标题下给一行合计说明。
    const winLabel = elStatWindow
        ? ((s.recent_windows || []).find(w => w.key === elStatWindow) || {}).label || elStatWindow
        : '全部';
    // 窗口合计不单独占一行：并进「按人」标题行，紧跟在标题后面，
    // 窗口切换条仍靠右。这样多出的信息不会把面板撑高、也不会多一条横线。
    let winSummary = '';
    if (elStatWindow) {
        const rec = (s.recent_activity || {})[elStatWindow] || {};
        // 紧凑写法：这行要和右边的窗口按钮同排，写长了会换行把面板顶高。
        // 「涉及提交 N 次」在接口里仍有，只是此处不展示。
        winSummary = `<span style="font-size:11.5px;color:var(--t2);font-weight:400;
                white-space:nowrap;margin-right:12px">
            ${escapeHtmlEl(winLabel)}：
            <span style="color:#16a34a;font-weight:600">+${rec.add || 0}</span>
            <span style="color:#d97706;font-weight:600">~${rec.modify || 0}</span>
            <span style="color:var(--t2)">（新增 · 修改；分类 = 窗口内新增）</span>
            ${s.activity_unit === 'entry' ? '' : '（文件级近似）'}</span>`;
    }

    let authorInner = '';
    const byCat = s.by_author_category || {};
    const byAct = s.by_author_activity || {};
    const rec = elStatWindow ? ((s.recent_activity || {})[elStatWindow] || {}) : null;
    // 选了时间窗口就只列该窗口内有新增/修改的人；否则列全部有归属或活动的人
    const authorNames = elStatWindow
        ? new Set([
            ...Object.keys(rec.by_author || {}),
            ...Object.keys(rec.by_author_category || {}),
        ])
        : new Set([...Object.keys(byCat), ...Object.keys(byAct)]);
    if (authorNames.size) {
        const names = [...authorNames];
        // 按当前口径的分类总数降序；相同再按新增+修改降序
        const totalOf = a => order.reduce((n, c) => n + ((elCategoryOf(s, a)[c]) || 0), 0);
        names.sort((a, b) => {
            const d = totalOf(b) - totalOf(a);
            if (d) return d;
            const aa = elActivityOf(s, a);
            const bb = elActivityOf(s, b);
            return (bb.add + bb.modify) - (aa.add + aa.modify);
        });

        const actText = act => (act.add || act.modify)
            ? `<span style="color:#16a34a;font-weight:600">+${act.add || 0}</span>`
              + `<span style="color:var(--t2)"> / </span>`
              + `<span style="color:#d97706;font-weight:600">~${act.modify || 0}</span>`
            : '<span style="color:var(--t2)">—</span>';

        // 五列等分：人 / 简单 / 复杂 / 临时 / 新增·修改。
        // 每格只放数字——列名在表头，格子里再写「简单」是同一信息说两遍。
        const cell = (content, fw, align) =>
            `<span style="flex:1 1 0;min-width:0;text-align:${align || 'center'};
                          font-size:13px;font-weight:${fw};overflow:hidden;
                          text-overflow:ellipsis;white-space:nowrap">${content}</span>`;
        const rowHtml = (name, cells, act, isTotal) => {
            const fw = isTotal ? '600' : '500';
            const bg = isTotal ? 'var(--surface-2)' : 'transparent';
            const border = isTotal ? '2px solid var(--bd)' : '1px solid var(--bd)';
            return `<div style="display:flex;align-items:center;
                        padding:9px 12px;border-top:${border};background:${bg}">
                    ${cell(`<span title="${escapeHtmlEl(name)}">${escapeHtmlEl(name)}</span>`, fw, 'left')}
                    ${order.map(c => cell(cells[c] || 0, fw)).join('')}
                    ${cell(actText(act), fw, 'right')}
                </div>`;
        };

        // 合计：分类按当前口径求和（全部=归属存量，窗口=窗口内新增）
        const sumCat = {};
        for (const c of order) {
            sumCat[c] = names.reduce((n, a) => n + ((elCategoryOf(s, a)[c]) || 0), 0);
        }
        const sumAct = names.reduce((acc, a) => {
            const act = elActivityOf(s, a);
            acc.add += act.add || 0;
            acc.modify += act.modify || 0;
            return acc;
        }, { add: 0, modify: 0 });

        const headCell = (text, align, hint) =>
            `<span style="flex:1 1 0;min-width:0;text-align:${align || 'center'};
                          overflow:hidden;text-overflow:ellipsis;white-space:nowrap"${hint ? ` title="${escapeHtmlEl(hint)}"` : ''}>${escapeHtmlEl(text)}</span>`;
        const catHint = elStatWindow ? `${winLabel}内新增的条目数（修改不计）` : '';
        const rowsHtml = names.map(a =>
            rowHtml(a, elCategoryOf(s, a), elActivityOf(s, a), false)).join('')
            + rowHtml('合计', sumCat, sumAct, true);

        authorInner = `<div style="border:1px solid var(--bd);border-radius:8px;overflow:hidden">
                <div style="display:flex;align-items:center;padding:8px 12px;
                            font-size:11.5px;color:var(--t2);background:var(--surface-2)">
                    ${headCell('人', 'left')}
                    ${order.map(c => headCell(c.slice(0, 2), 'center', catHint)).join('')}
                    ${headCell('新增 / 修改', 'right')}
                </div>
                ${rowsHtml}
            </div>`;
    } else if ((s.recent_windows || []).length) {
        // 无作者归因时仍保留窗口切换条与合计，保证入口可用
        authorInner = `<div style="font-size:12px;color:var(--t2)">${
            elStatWindow ? `（${winLabel}内无新增 / 修改）` : '（无归因数据）'}</div>`;
    }

    // 布局：左列上排「总览」，下排「结论分布 + 产品覆盖」并排；右列「按人」独立。
    // 左右两列等高——左列改由「按人」决定总高，「按人」随人数变长时左列跟着长，
    // 结论分布 / 产品覆盖那一排跟着长高（它们的条不会因此错位，只是下方留白）。
    const headlineH = barH(order.length);
    const lowerH = Math.max(barH(conclKeys.length), barH(envTypes.length));
    const leftH = headlineH + 16 + lowerH;   // 上排 + 间距 + 下排
    // 表格实际行高 38（9px 上下内边距 + 13px 字）、表头 32、边框 2；人 + 合计 = 名字数 + 1。
    const AUTHOR_ROW = 38;
    const authorRows = (authorNames.size || 0) + 1;
    const authorNatural = HEAD_H + 32 + authorRows * AUTHOR_ROW + PANEL_PAD * 2 + 2;
    const authorH = Math.max(leftH, authorNatural);
    const lowerPanelH = Math.max(lowerH, authorH - headlineH - 16);

    box.innerHTML = `<div class="kb-stats-grid">
        <div style="display:flex;flex-direction:column;gap:16px;min-width:0">
            ${elStatPanel('总览', overviewHtml, '', headlineH)}
            <div class="kb-stats-grid">
                ${elStatPanel('结论分布', conclHtml, '', lowerPanelH)}
                ${elStatPanel('产品覆盖', envHtml, '', lowerPanelH)}
            </div>
        </div>
        ${elStatPanel('按人', authorInner,
            `<span style="display:inline-flex;align-items:center;gap:12px">
                ${winSummary}${elStatWindowBar(s)}</span>`, authorH)}
    </div>`;
    box.style.display = 'block'; // 覆盖 .loading 时的 flex 排布，改纵向堆叠

    const note = document.getElementById('el-stats-note');
    if (note) {
        // 活跃度口径差异如实标注，不冒充段落级精确数
        note.textContent = s.activity_note ? '活跃度：' + s.activity_note : '';
    }
}

// ---------- 提交历史 ----------

async function loadElCommits() {
    const body = document.getElementById('el-commit-body');
    try {
        // 只取最近 20 条做概览，完整历史去仓库看
        const resp = await fetch(`${EL_API}/commits?limit=20`);
        const data = await resp.json();
        if (!data.success) throw new Error(describeElError(data.error));
        renderElCommits(data.commits || []);
        renderElCommitMore(data);
    } catch (e) {
        if (body) {
            body.innerHTML = `<tr><td colspan="5" class="loading">
                ${escapeHtmlEl(e.message)}</td></tr>`;
        }
    }
}

/** 概览只给最近 N 条，剩余历史引导到仓库页面 */
function renderElCommitMore(data) {
    const box = document.getElementById('el-commit-more');
    if (!box) return;
    const n = data.limit || 20;
    const url = String(data.repo_url || '').trim();
    box.innerHTML = `仅展示最近 ${n} 条`
        + (url
            ? `，查看更多请到 <a href="${escapeHtmlEl(url)}" target="_blank"`
              + ` rel="noopener noreferrer" style="color:var(--c)">经验仓库</a>`
            : '');
}

/** 只显示到分钟，git 给的是带时区的 ISO 串，这里转成本地时间。 */
function elFmtTime(v) {
    if (!v) return '—';
    const d = new Date(v);
    if (isNaN(d.getTime())) return '—';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderElCommits(commits) {
    const body = document.getElementById('el-commit-body');
    if (!body) return;
    if (!commits.length) {
        body.innerHTML = '<tr><td colspan="5" class="loading">暂无提交</td></tr>';
        return;
    }
    body.innerHTML = commits.map((c, i) => {
        const files = c.files || [];
        const subject = c.subject || '(无提交信息)';
        return `<tr class="kb-commit-row" onclick="toggleElCommitDetail(${i})">
            <td><code>${escapeHtmlEl(c.shortSha || (c.sha || '').slice(0, 7))}</code></td>
            <td><button type="button" class="kb-text-action" id="el-commit-toggle-${i}"
                aria-expanded="false" aria-controls="el-commit-detail-${i}">${escapeHtmlEl(subject)}</button></td>
            <td>${escapeHtmlEl(c.author || '—')}</td>
            <td class="kb-commit-date">${elFmtTime(c.date)}</td>
            <td>${files.length} 个文件</td>
        </tr>
        <tr id="el-commit-detail-${i}" style="display:none" class="kb-commit-detail">
            <td colspan="5">${renderElCommitDetail(c)}</td>
        </tr>`;
    }).join('');
}

function toggleElCommitDetail(i) {
    const row = document.getElementById(`el-commit-detail-${i}`);
    if (!row) return;
    const open = row.style.display === 'none';
    row.style.display = open ? '' : 'none';
    document.getElementById(`el-commit-toggle-${i}`)?.setAttribute('aria-expanded', String(open));
}

/** 展开后的详情：完整提交信息（可能多行）与改动文件清单。 */
function renderElCommitDetail(c) {
    const parts = [];
    const msg = [c.subject, c.body].filter(Boolean).join('\n');
    if (msg) {
        parts.push(`<div style="padding-top:8px">
            <div style="font-size:11px;color:var(--t2);margin-bottom:2px">提交信息</div>
            <pre style="margin:0;padding:8px;background:var(--surface-3);border-radius:6px;font-size:11.5px;
                        white-space:pre-wrap;word-break:break-word;font-family:inherit">${escapeHtmlEl(msg)}</pre></div>`);
    }
    const files = c.files || [];
    parts.push(`<div style="padding-top:8px">
        <div style="font-size:11px;color:var(--t2);margin-bottom:2px">改动文件（${files.length}）</div>
        ${files.length
            ? files.map(f => `<div style="font-size:11.5px;word-break:break-all">· ${escapeHtmlEl(f)}</div>`).join('')
            : '<div style="font-size:11.5px;color:var(--t2)">（合并提交或无文件变更）</div>'}
    </div>`);
    if (c.authorEmail) {
        parts.push(`<div style="padding-top:6px;font-size:11px;color:var(--t2)">
            作者邮箱：${escapeHtmlEl(c.authorEmail)}</div>`);
    }
    if (c.sha) {
        parts.push(`<div style="padding-top:2px;font-size:11px;color:var(--t2)">
            commit：<span style="font-family:ui-monospace,Menlo,monospace">${escapeHtmlEl(c.sha)}</span></div>`);
    }
    return parts.join('');
}

// ---------- 提示 ----------


function escapeHtmlEl(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
