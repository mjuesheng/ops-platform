/**
 * AI 运维助手页面
 */

let aiState = { messages: [], isLoading: false, sessionId: null, cscSessionId: null, agentId: null, agents: [], quickActions: [], activeTab: 'runtime', runtimeLoaded: false };
let aiChatMessages = null;
let aiChatInput = null;
let aiSendButton = null;
let aiAgentSelect = null;
let aiQuickActionsContainer = null;

// 默认快捷操作（配置加载失败时使用）
const DEFAULT_QUICK_ACTIONS = [
    { icon: '📊', label: '分析巡检日志', prompt: '帮我分析最近的巡检日志，找出异常问题' },
    { icon: '❌', label: '分析失败用例', prompt: '查看最近失败的测试用例，分析失败原因' },
    { icon: '🖥️', label: '环境状态汇总', prompt: '汇总当前环境状态，找出需要关注的环境' },
    { icon: '💡', label: '排查建议', prompt: '提供常见运维问题的排查建议' }
];

// 从 baseUrl 中提取项目标识（如 https://ide.sangfor.com/code-00000/proxy/18789 → 00000）
function getUserDisplayName() {
    const baseUrl = getOpenClawBaseUrl() || '';
    const match = baseUrl.match(/\/code-([^/]+)\/proxy\//);
    return match ? match[1] : '';
}

// 缓存默认 agent（避免异步时序问题）
let _cachedDefaultAgent = null;

// agent 名称从 aiState.agents 动态获取
function getAssistantName() {
    const agentId = aiState.agentId || _cachedDefaultAgent || 'platform_builtin';
    const agent = aiState.agents.find(a => a.id === agentId);
    return agent?.name || 'AI助手';
}

// 获取 agent 的后端类型（openclaw / csc）
function getAgentBackend(agentId) {
    const agent = aiState.agents.find(a => a.id === (agentId || aiState.agentId));
    return agent?.backend || 'openclaw';
}

// 页面加载时同步获取默认 agent
(function loadDefaultAgent() {
    fetch('/api/ai/config')
        .then(r => r.json())
        .then(data => { _cachedDefaultAgent = data.config?.openclaw?.default_agent || 'platform_builtin'; })
        .catch(() => { _cachedDefaultAgent = 'platform_builtin'; });
})();

function initAIAssistantPage() {
    aiChatMessages = document.getElementById("ai-chat-messages");
    aiChatInput = document.getElementById("ai-chat-input");
    aiSendButton = document.getElementById("ai-send-btn");
    aiAgentSelect = document.getElementById("ai-agent-select");
    aiQuickActionsContainer = document.getElementById("ai-quick-actions-container");

    // 确保获取到客户端IP（用于显示用户名）
    if (!window.clientIP) {
        fetch('/api/client/ip').then(r => r.json()).then(d => {
            window.clientIP = d.ip || '';
        });
    }

    loadAIConfig();
    bindAIEvents();
    // 旧链接 #ai-chat 会被转成 tab=runtime 落到这里
    const wanted = (getPageParams('ai-assistant') || {}).tab;
    if (wanted === 'runtime' || wanted === 'assistant') aiState.activeTab = wanted;
    // 默认落在第一个标签（CSC-Codex 运行时会话），与标签栏顺序一致
    if (typeof aiSwitchTab === 'function') aiSwitchTab(aiState.activeTab || 'runtime');

    // 从异常审核弹窗跳过来时带的会话/提示词。
    // 这些参数在 ai-chat.js 里定义和使用，但**页面入口在这里**——
    // #ai-chat 并入 #ai-assistant 之后，ai-chat.js 里的 initAIChatPage
    // 已经没有任何地方调用，挂在那边等于永远不执行（跳过来只会落到
    // 最近活跃会话、输入框还是空的）。
    if (typeof aichatPendingFromUrl === 'function') {
        const pending = aichatPendingFromUrl() || window._aichatPending;
        if (pending) {
            window._aichatPending = null;
            aichatApplyPending(pending).then(() => {
                if (typeof aichatStripPendingParams === 'function') aichatStripPendingParams();
            });
        }
    }
}

async function loadAIConfig() {
    try {
        const response = await fetch("/api/ai/config");
        const data = await response.json();
        if (data.config) {
            // 加载 agents
            if (data.config.agents) {
                aiState.agents = Object.entries(data.config.agents).map(([id, info]) => ({
                    id,
                    name: info.name || id,
                    description: info.description || '',
                    backend: info.backend || null
                }));
                renderAgentSelect();
            }
            // 加载快捷操作（从后端配置读取）
            if (data.config.quick_actions && data.config.quick_actions.length > 0) {
                aiState.quickActions = data.config.quick_actions;
                renderQuickActions();
            } else {
                aiState.quickActions = DEFAULT_QUICK_ACTIONS;
                renderQuickActions();
            }
        }
    } catch (err) {
        console.error("[AI] loadConfig error:", err);
        // 使用默认配置
        aiState.quickActions = DEFAULT_QUICK_ACTIONS;
        renderQuickActions();
        renderAgentSelect();
    }
}

function renderAgentSelect() {
    if (!aiAgentSelect) return;
    const agents = aiState.agents || [];
    // 默认选中平台内置助手（本地），除非用户切换过别的助手
    if (!aiState.agentId && !_cachedDefaultAgent) {
        aiState.agentId = 'platform_builtin';
    }
    const currentAgent = aiState.agentId || _cachedDefaultAgent || '';
    aiAgentSelect.innerHTML = agents.map(a =>
        `<option value="${a.id}" ${a.id === currentAgent ? 'selected' : ''}>${a.name}</option>`
    ).join('');
    // 追加平台内置助手（始终可用，本机 csc），默认选中
    const builtinOption = document.createElement('option');
    builtinOption.value = 'platform_builtin';
    builtinOption.textContent = '平台内置助手（本地）';
    if (currentAgent === 'platform_builtin') {
        builtinOption.selected = true;
    }
    aiAgentSelect.appendChild(builtinOption);
    loadChatHistory();
}

function renderQuickActions() {
    if (!aiQuickActionsContainer) return;
    aiQuickActionsContainer.innerHTML = aiState.quickActions.map(action => `
        <button class="ai-quick-action" data-prompt="${action.prompt}">
            <span class="icon">${action.icon}</span>${action.label}
        </button>
    `).join('');
    // 绑定事件
    aiQuickActionsContainer.querySelectorAll('.ai-quick-action').forEach(btn => {
        btn.addEventListener('click', () => {
            const prompt = btn.dataset.prompt;
            if (prompt && aiChatInput) {
                aiChatInput.value = prompt;
            }
        });
    });
}

function bindAIEvents() {
    if (aiSendButton) aiSendButton.addEventListener("click", sendAIMessage);
    if (aiChatInput) {
        aiChatInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendAIMessage(); }
        });
        aiChatInput.addEventListener("input", () => {
            aiChatInput.style.height = "auto";
            aiChatInput.style.height = Math.min(aiChatInput.scrollHeight, 150) + "px";
        });
    }
    if (aiAgentSelect) aiAgentSelect.addEventListener("change", (e) => {
        aiState.agentId = e.target.value || _cachedDefaultAgent || 'platform_builtin';
        // 会话绑定在具体助手上，切助手必须重置，否则新问题会沿用上一个助手的会话
        aiState.sessionId = null;
        aiState.cscSessionId = null;
        loadChatHistory();
    });
}

// SSE 读取超时（5 分钟内未收到任何数据则视为挂死，避免 isLoading 永久卡住）
const SSE_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

// 带超时的 reader.read()：超过 SSE_IDLE_TIMEOUT_MS 未收到数据时 reject
function readSseChunk(reader) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error("AI 响应超时（5 分钟无数据）"));
        }, SSE_IDLE_TIMEOUT_MS);
        reader.read().then(
            (chunk) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(chunk);
            },
            (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

async function sendAIMessage() {
    const message = aiChatInput?.value?.trim();
    if (!message || aiState.isLoading) return;

    // 首次进入页面 aiState.agentId 可能未赋值，用 fallback 判定默认助手
    const effectiveAgentId = aiState.agentId || _cachedDefaultAgent || 'platform_builtin';
    const isCscAgent = getAgentBackend(effectiveAgentId) === 'csc';

    // 平台内置助手：本机 csc，无需任何外部配置
    const isLocalCscAgent = effectiveAgentId === 'platform_builtin';
    if (isLocalCscAgent) {
        // 让首次发消息后 aiState.agentId 也稳定为 platform_builtin
        if (!aiState.agentId) aiState.agentId = 'platform_builtin';
        addAIMessage(message, "user"); saveChatHistory();
        aiChatInput.value = "";
        aiChatInput.style.height = "auto";

        const loadingMsg = addAILoadingMessage();
        aiState.isLoading = true;
        aiSendButton.disabled = true;

        try {
            const response = await fetch("/api/ai/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    message,
                    backend: 'local_csc',
                    session_id: aiState.cscSessionId || null,
                    stream: true
                })
            });

            if (!response.ok) throw new Error("HTTP " + response.status);
            loadingMsg.remove();

            const msgEl = createAIResponseMessage();
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let fullContent = "";

            while (true) {
                const { done, value } = await readSseChunk(reader);
                if (done) break;
                buffer += decoder.decode(value, { stream: false });
                const lines = buffer.split("\n");
                buffer = lines.pop() || "";
                for (const line of lines) {
                    if (line.startsWith("data: ")) {
                        const data = line.slice(6);
                        try {
                            const json = JSON.parse(data);
                            if (json.content) { fullContent += json.content; appendToAIMessage(msgEl, fullContent); }
                            if (json.error) { fullContent += "\n\n❌ 错误: " + json.error; appendToAIMessage(msgEl, fullContent); }
                            if (json.done && json.session_id) {
                                aiState.cscSessionId = json.session_id;
                            }
                        } catch (e) {}
                    }
                }
            }
            finishAIResponse(msgEl);
            saveChatHistory();
        } catch (err) {
            loadingMsg.remove();
            addAIMessage("❌ 发送失败: " + err.message, "assistant");
        } finally {
            aiState.isLoading = false;
            aiSendButton.disabled = false;
        }
        return;
    }

    if (isCscAgent) {
        // CSC 助手路由：通过 /api/ai/chat + backend:'csc'
        const cscConfig = getCSCConfig();
        if (!cscConfig?.cloudIp || !cscConfig?.password || !cscConfig?.pluginPath) {
            showToast('请先在设置页面配置 CSC 信息', 'warning');
            return;
        }

        addAIMessage(message, "user"); saveChatHistory();
        aiChatInput.value = "";
        aiChatInput.style.height = "auto";

        const loadingMsg = addAILoadingMessage();
        aiState.isLoading = true;
        aiSendButton.disabled = true;

        try {
            const response = await fetch("/api/ai/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    message,
                    agent_id: 'csc_assistant',
                    backend: 'csc',
                    cloud_ip: cscConfig.cloudIp,
                    cloud_password: cscConfig.password,
                    plugin_path: cscConfig.pluginPath,
                    session_id: aiState.cscSessionId || null,
                    stream: true
                })
            });

            if (!response.ok) throw new Error("HTTP " + response.status);
            loadingMsg.remove();

            const msgEl = createAIResponseMessage();
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let fullContent = "";

            while (true) {
                const { done, value } = await readSseChunk(reader);
                if (done) break;
                buffer += decoder.decode(value, { stream: false });
                const lines = buffer.split("\n");
                buffer = lines.pop() || "";
                for (const line of lines) {
                    if (line.startsWith("data: ")) {
                        const data = line.slice(6);
                        try {
                            const json = JSON.parse(data);
                            if (json.content) { fullContent += json.content; appendToAIMessage(msgEl, fullContent); }
                            if (json.error) { fullContent += "\n\n❌ 错误: " + json.error; appendToAIMessage(msgEl, fullContent); }
                            if (json.done && json.session_id) {
                                aiState.cscSessionId = json.session_id;
                            }
                        } catch (e) {}
                    }
                }
            }
            finishAIResponse(msgEl);
            saveChatHistory();
        } catch (err) {
            loadingMsg.remove();
            addAIMessage("❌ 发送失败: " + err.message, "assistant");
        } finally {
            aiState.isLoading = false;
            aiSendButton.disabled = false;
        }
        return;
    }

    // 检查是否已配置 OpenClaw
    const baseUrl = getOpenClawBaseUrl();
    const hookToken = getOpenClawHookToken();
    if (!baseUrl || !hookToken) {
        showToast('请先在设置页面配置 OpenClaw 服务地址和认证 Token', 'warning');
        return;
    }

    addAIMessage(message, "user"); saveChatHistory();
    aiChatInput.value = "";
    aiChatInput.style.height = "auto";

    const loadingMsg = addAILoadingMessage();
    aiState.isLoading = true;
    aiSendButton.disabled = true;

    try {
        const response = await fetch("/api/ai/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                message,
                agent_id: aiState.agentId,
                stream: true,
                base_url: baseUrl,
                hook_token: hookToken
            })
        });

        if (!response.ok) throw new Error("HTTP " + response.status);
        loadingMsg.remove();

        // SSE 流式响应
        const msgEl = createAIResponseMessage();
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let fullContent = "";

        while (true) {
            const { done, value } = await readSseChunk(reader);
            if (done) break;
            buffer += decoder.decode(value, { stream: false });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";
            for (const line of lines) {
                if (line.startsWith("data: ")) {
                    const data = line.slice(6);
                    if (data === "{\"done\":true}") continue;
                    try {
                        const json = JSON.parse(data);
                        if (json.content) { fullContent += json.content; appendToAIMessage(msgEl, fullContent); }
                        if (json.error) { fullContent += "\n\n❌ 错误: " + json.error; appendToAIMessage(msgEl, fullContent); }
                    } catch (e) {}
                }
            }
        }
        finishAIResponse(msgEl);
        saveChatHistory();
    } catch (err) {
        loadingMsg.remove();
        addAIMessage("❌ 发送失败: " + err.message, "assistant");
    } finally {
        aiState.isLoading = false;
        aiSendButton.disabled = false;
    }
}

function addAIMessage(content, role) {
    if (!aiChatMessages) return null;
    const welcome = aiChatMessages.querySelector(".ai-welcome-message");
    if (welcome) welcome.remove();

    const now = new Date();
    const timeStr = now.getHours().toString().padStart(2, '0') + ':' + now.getMinutes().toString().padStart(2, '0');

    // 获取客户端IP和用户名
    const userDisplayName = getUserDisplayName();
    const userName = userDisplayName ? `用户(${userDisplayName})` : `用户(${window.clientIP || ''})`;
    const senderName = role === 'user' ? userName : getAssistantName();
    const avatarText = role === 'user' ? 'U' : 'A';
    const fullTimeStr = now.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

    const msg = document.createElement("div");
    msg.className = "ai-message " + role;
    msg.innerHTML = `<div class="msg-header"><span class="msg-avatar">${avatarText}</span><span class="msg-sender">${senderName}</span><span class="msg-time">${fullTimeStr}</span></div><div class="msg-content">${formatMessageContent(content)}</div>`;
    aiChatMessages.appendChild(msg);
    aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
    aiState.messages.push({ role, content, time: now.toISOString() });
    return msg;
}

function addAILoadingMessage() {
    if (!aiChatMessages) return null;
    const welcome = aiChatMessages.querySelector(".ai-welcome-message");
    if (welcome) welcome.remove();
    const msg = document.createElement("div");
    msg.className = "ai-message assistant loading";
    msg.innerHTML = "<span class=\"dot\"></span><span class=\"dot\"></span><span class=\"dot\"></span>";
    aiChatMessages.appendChild(msg);
    aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
    return msg;
}

function createAIResponseMessage() {
    if (!aiChatMessages) return null;
    const msg = document.createElement("div");
    msg.className = "ai-message assistant";
    msg.innerHTML = "";
    aiChatMessages.appendChild(msg);
    aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
    return msg;
}

// 剔除 csc 启动时注入的 WebFetch 禁用提示（云上机器无法直连 api.anthropic.com，csc 会把它当正文透传）
function stripCscNoise(text) {
    if (!text) return text;
    return text.replace(/WebFetch\s+has\s+been\s+disabled\s+because\s+the\s+network\s+connectivity\s+check\s+failed\.?\s+WebFetch\s+will\s+not\s+be\s+available\s+this\s+session\.?/gi, '');
}

function appendToAIMessage(msgElement, fullContent) {
    if (!msgElement) return;
    // 流式追加：用完整累积文本重新渲染，避免 Markdown 片段独立渲染导致格式错乱
    let contentDiv = msgElement.querySelector('.msg-content');
    if (!contentDiv) {
        contentDiv = document.createElement('div');
        contentDiv.className = 'msg-content';
        msgElement.appendChild(contentDiv);
    }
    contentDiv.innerHTML = formatMessageContent(stripCscNoise(fullContent));
    if (aiChatMessages) aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
}

function finishAIResponse(msgElement) {
    if (!msgElement) return;
    msgElement.classList.remove("loading");
    const now = new Date();
    const contentDiv = msgElement.querySelector('.msg-content');
    const textContent = contentDiv ? contentDiv.textContent : (msgElement.textContent || '');
    // 流式输出结束时补上缺失的 header
    if (textContent && !msgElement.querySelector('.msg-header')) {
        const fullTimeStr = now.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const senderName = getAssistantName();
        const headerHtml = `<div class="msg-header"><span class="msg-avatar">A</span><span class="msg-sender">${senderName}</span><span class="msg-time">${fullTimeStr}</span></div>`;
        // 将 contentDiv 移到 header 后面
        if (contentDiv) {
            msgElement.innerHTML = headerHtml;
            msgElement.appendChild(contentDiv);
        } else {
            msgElement.innerHTML = headerHtml + `<div class="msg-content">${msgElement.innerHTML}</div>`;
        }
    }
    if (textContent) {
        aiState.messages.push({ role: 'assistant', content: textContent, time: now.toISOString() });
    }
    if (aiChatMessages) aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
}

// ─────────────────────────────────────────────
// Markdown 渲染（使用 marked + DOMPurify）
// ─────────────────────────────────────────────

// 加载 marked.js（本地 vendor，内网无外网也能用；不再依赖 CDN）
(function loadMarkdownDeps() {
    function initMarked() {
        if (typeof marked === "undefined") { console.error("[AI] marked not loaded"); return; }
        marked.setOptions({ gfm: true, breaks: true });
        // 流式追加时用累积文本整体重新渲染，Markdown 结构（列表、表格等）不会因片段渲染而错乱
        console.log("[AI] marked loaded, gfm=true, breaks=true");
    }

    if (typeof marked !== "undefined") {
        initMarked();
    } else {
        var s = document.createElement("script");
        s.src = "vendor/marked.umd.js";
        s.onload = initMarked;
        s.onerror = function() {
            console.error("[AI] failed to load vendor/marked.umd.js, trying fallback...");
            // 内联 minimal marked fallback
            window.marked = {
                setOptions: function() {},
                parse: function(text) {
                    if (!text) return "";
                    // 处理代码块
                    text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, function(_, lang, code) {
                        return '<pre><code class="language-' + lang + '">' + escapeHtml(code) + '</code></pre>';
                    });
                    // 处理行内代码
                    text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
                    // 处理标题
                    text = text.replace(/^### (.+)$/gm, '<h3>$1</h3>');
                    text = text.replace(/^## (.+)$/gm, '<h2>$1</h2>');
                    text = text.replace(/^# (.+)$/gm, '<h1>$1</h1>');
                    // 处理加粗和斜体
                    text = text.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
                    text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
                    text = text.replace(/\*(.+?)\*/g, '<em>$1</em>');
                    // 处理表格（简化版，不解析对齐）
                    text = text.replace(/^\|(.+)\|\s*\n\|[-:\s|]+\|\n((?:\|.+\|\s*\n?)+)/gm, function(m, header, body) {
                        var hCells = header.split('|').map(function(c) { return c.trim(); });
                        var hRow = '<tr>' + hCells.map(function(c) { return '<th>' + c + '</th>'; }).join('') + '</tr>';
                        var bRows = body.trim().split('\n').map(function(row) {
                            var cells = row.split('|').map(function(c) { return c.trim(); }).filter(function() { return true; });
                            return '<tr>' + cells.map(function(c) { return '<td>' + c + '</td>'; }).join('') + '</tr>';
                        }).join('');
                        return '<table><thead>' + hRow + '</thead><tbody>' + bRows + '</tbody></table>';
                    });
                    // 处理无序列表
                    text = text.replace(/^[\-\*] (.+)$/gm, '<li>$1</li>');
                    text = text.replace(/(<li>.*<\/li>\n?)+/g, '<ul>$&</ul>');
                    // 处理换行
                    text = text.replace(/\n/g, '<br>');
                    return text;
                }
            };
            function escapeHtml(s) { return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#039;"); }
            initMarked();
        };
        document.head.appendChild(s);
    }
})();

function formatMessageContent(content, opts) {
    if (!content) return "";
    content = stripCscNoise(content);
    if (typeof marked === "undefined") {
        // marked 未加载时回退到简单处理
        return content.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\`([^\`]+)\`/g, "<code>$1</code>").replace(/\*\*([^\*]+)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");
    }
    try {
        // 使用 marked 渲染 markdown
        var html = marked.parse(content);
        // XSS 防护：移除危险标签（保留 table, thead, tbody, th, td, tr, br, code, strong, em, pre, ul, ol, li, h1-h6, p）
        return sanitizeHtml(html, opts && opts.allowRelativeLinks);
    } catch (e) {
        console.error("[AI] marked parse error:", e);
        return content.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
    }
}

/**
 * @param {string} html
 * @param {boolean} [allowRelativeLinks] 放行页内锚点(#x)与仓库内 .md 相对链接。
 *   经验库正文常用 `[目录](#目录)`、`[xxx](01_xxx.md)`，这类相对链接本身不执行脚本，
 *   放行是安全的；默认关闭，保持 AI 会话的行为不变。
 */
function sanitizeHtml(html, allowRelativeLinks) {
    if (!html) return "";
    // 相对链接放行范围：纯锚点，或以 .md 结尾的相对路径（不含协议）
    function isSafeRelative(val) {
        if (!val) return false;
        if (val.startsWith('#')) return true;
        if (/^[a-z][a-z0-9+.-]*:/i.test(val)) return false; // 带协议的交给常规规则
        return /\.md$/i.test(val.split('#')[0].split('?')[0]);
    }
    // 简单 XSS 防护：移除 script, style, iframe, object, embed, form, input, button, a(onclick)等
    var tmp = document.createElement("div");
    tmp.innerHTML = html;
    // 递归清理所有元素
    (function clean(node) {
        if (node.nodeType === 1) {
            var tag = node.tagName.toLowerCase();
            var allowed = {"table":1,"thead":1,"tbody":1,"tfoot":1,"tr":1,"th":1,"td":1,"br":1,"hr":1,"p":1,"div":1,"span":1,"strong":1,"b":1,"em":1,"i":1,"u":1,"s":1,"pre":1,"code":1,"blockquote":1,"ul":1,"ol":1,"li":1,"h1":1,"h2":1,"h3":1,"h4":1,"h5":1,"h6":1,"a":1,"img":1,"details":1,"summary":1,"del":1,"ins":1};
            if (!allowed[tag]) {
                // 不允许的标签，用其文本替换
                var text = node.textContent;
                node.parentNode.replaceChild(document.createTextNode(text), node);
                return;
            }
            // 移除危险属性
            var attrs = Array.prototype.slice.call(node.attributes);
            attrs.forEach(function(attr) {
                var name = attr.name.toLowerCase();
                var dangerous = ["onerror","onload","onclick","onmouseover","onfocus","onblur","onchange","onsubmit","oninput","style","href","src","action","formaction"];
                if (dangerous.indexOf(name) !== -1 || name.startsWith("on")) {
                    if (name === "href" || name === "src") {
                        var val = attr.value || "";
                        if (allowRelativeLinks && name === "href" && isSafeRelative(val)) {
                            return; // 安全的相对链接，保留
                        }
                        if (val && !val.match(/^(https?:\/\/|mailto:|\/)/)) {
                            node.removeAttribute(name);
                            return;
                        }
                    } else {
                        node.removeAttribute(name);
                    }
                }
            });
        }
        // 递归处理子节点
        var children = Array.prototype.slice.call(node.childNodes);
        children.forEach(clean);
    })(tmp);
    return tmp.innerHTML;
}



function aiProductStorageKey(key) {
    const product = window.PlatformProduct?.current();
    return product ? key + ':product:' + product : key;
}

function getHistoryKey(agentId) {
    return aiProductStorageKey('ai-chat-history-' + (agentId || _cachedDefaultAgent || 'platform_builtin'));
}

function saveChatHistory() {
    try {
        const data = JSON.stringify(aiState.messages);
        const key = getHistoryKey(aiState.agentId);
        localStorage.setItem(key, data);
    } catch (e) { console.error('Save history error:', e); }
}

// 将 messages 数组渲染到 DOM
function renderMessages(messages) {
    if (!aiChatMessages) return;
    aiChatMessages.innerHTML = '';
    const userName = getUserDisplayName() ? `用户(${getUserDisplayName()})` : `用户(${window.clientIP || ''})`;
    messages.forEach(msg => {
        const m = document.createElement('div');
        m.className = 'ai-message ' + msg.role;
        const senderName = msg.role === 'user' ? userName : getAssistantName();
        const avatarText = msg.role === 'user' ? 'U' : 'A';
        const fullTime = msg.time ? new Date(msg.time).toLocaleString('zh-CN',
            { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
        m.innerHTML = `<div class="msg-header"><span class="msg-avatar">${avatarText}</span><span class="msg-sender">${senderName}</span><span class="msg-time">${fullTime}</span></div><div class="msg-content">${formatMessageContent(msg.content)}</div>`;
        aiChatMessages.appendChild(m);
    });
    aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
}

// 页面加载时调用：加载历史 + 处理 testclaw 队列
function loadChatHistory() {
    // 检查是否需要从 ops 页面跳转过来切换到运维助手
    const switchToAgent = localStorage.getItem(aiProductStorageKey('ops_tc_switch_agent'));
    if (switchToAgent) {
        localStorage.removeItem(aiProductStorageKey('ops_tc_switch_agent'));
        aiState.agentId = switchToAgent;
        if (aiAgentSelect) aiAgentSelect.value = switchToAgent;
    }

    const currentAgent = aiState.agentId || _cachedDefaultAgent || 'platform_builtin';

    // 1. 加载该 agent 的对话历史
    try {
        const key = getHistoryKey(currentAgent);
        const data = localStorage.getItem(key);
        if (data) {
            const messages = JSON.parse(data);
            if (messages && messages.length > 0) {
                aiState.messages = messages;
                renderMessages(messages);
            } else {
                aiState.messages = [];
            }
        }
        else {
            aiState.messages = [];
            renderMessages([]);
        }
    } catch (e) { console.error('Load history error:', e); }

    // 2. 处理 TestClaw 运维问题队列
    try {
        const queue = JSON.parse(localStorage.getItem(aiProductStorageKey('ops_testclaw_messages')) || '[]');
        if (queue.length === 0) return;
        const matchingItems = queue.filter(item =>
            item.agentId === currentAgent ||
            (item.agentId === 'reliability_helper' && currentAgent !== 'personal') ||
            (getAgentBackend(item.agentId) === 'csc' && getAgentBackend(currentAgent) === 'csc')
        );
        if (matchingItems.length === 0) return;
        localStorage.removeItem(aiProductStorageKey('ops_testclaw_messages'));

        // 逐条处理队列消息（保留已有历史，只追加新消息）
        matchingItems.forEach((item) => {
            const lastUserMsg = item.messages[item.messages.length - 1];
            if (!lastUserMsg || lastUserMsg.role !== 'user') return;
            const prompt = lastUserMsg.content;
            if (!prompt) return;

            // 显示用户消息并加入状态
            addAIMessage(prompt, "user");

            // 如果消息已在其他页面发送（巡检下发），只展示不重复发送
            if (item.alreadySent) {
                addAIMessage('（巡检已下发，请等待报告推送回来）', "assistant");
                return;
            }

            // loading 动画
            const loadingMsg = addAILoadingMessage();
            aiState.isLoading = true;
            if (aiSendButton) aiSendButton.disabled = true;

            const baseUrl = getOpenClawBaseUrl();
            const hookToken = getOpenClawHookToken();
            // 优先级：当前选择的 agent > 设置页配置的 default_agent > 运维助手兜底
            const savedDefaultAgent = (getOpenClawConfig && getOpenClawConfig())?.defaultAgent || (getOpenClawConfig && getOpenClawConfig())?.default_agent || 'reliability_helper';
            const agentForRequest = item.agentId || currentAgent || savedDefaultAgent;
            const isCscQueue = getAgentBackend(agentForRequest) === 'csc';

            const requestBody = isCscQueue ? (() => {
                const cscConfig = getCSCConfig();
                return {
                    message: prompt,
                    agent_id: 'csc_assistant',
                    backend: 'csc',
                    cloud_ip: cscConfig?.cloudIp || '',
                    cloud_password: cscConfig?.password || '',
                    plugin_path: cscConfig?.pluginPath || '',
                    session_id: aiState.cscSessionId || null,
                    stream: true
                };
            })() : {
                message: prompt,
                agent_id: agentForRequest,
                stream: true,
                base_url: baseUrl,
                hook_token: hookToken
            };

            fetch("/api/ai/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(requestBody)
            }).then(r => {
                if (!r.ok) throw new Error("HTTP " + r.status);
                loadingMsg.remove();
                const msgEl = createAIResponseMessage();
                const reader = r.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                let fullContent = "";

                function pump() {
                    readSseChunk(reader).then(({ done, value }) => {
                        if (done) {
                            finishAIResponse(msgEl);
                            aiState.isLoading = false;
                            if (aiSendButton) aiSendButton.disabled = false;
                            saveChatHistory();
                            if (aiChatMessages) aiChatMessages.scrollTop = aiChatMessages.scrollHeight;
                            return;
                        }
                        buffer += decoder.decode(value, { stream: false });
                        const lines = buffer.split("\n");
                        buffer = lines.pop() || "";
                        for (const line of lines) {
                            if (line.startsWith("data: ")) {
                                const data = line.slice(6);
                                try {
                                    const json = JSON.parse(data);
                                    if (json.content) { fullContent += json.content; appendToAIMessage(msgEl, fullContent); }
                                    if (json.error) { fullContent += "\n\n错误: " + json.error; appendToAIMessage(msgEl, fullContent); }
                                    if (json.done && json.session_id) {
                                        aiState.cscSessionId = json.session_id;
                                    }
                                } catch (_) {}
                            }
                        }
                        pump();
                    }).catch(err => {
                        loadingMsg.remove();
                        addAIMessage("发送失败: " + err.message, "assistant");
                        aiState.isLoading = false;
                        if (aiSendButton) aiSendButton.disabled = false;
                        saveChatHistory();
                    });
                }
                pump();
            }).catch(err => {
                loadingMsg.remove();
                addAIMessage("发送失败: " + err.message, "assistant");
                aiState.isLoading = false;
                if (aiSendButton) aiSendButton.disabled = false;
                saveChatHistory();
            });
        });
    } catch (e) { console.error('Process queue error:', e); }
}
function refreshAIHistory() {
    // 只从内存中的 aiState.messages 重绘，不重复处理队列
    renderMessages(aiState.messages);
    showToast('对话历史已刷新', 'success');
}

function clearAIConversation() {
    const key = getHistoryKey(aiState.agentId);
    aiState.messages = [];
    aiState.sessionId = null;
    aiState.cscSessionId = null;
    localStorage.removeItem(key);
    if (aiChatMessages) {
        aiChatMessages.innerHTML = `<div style="padding:40px;text-align:center;color:var(--t2)">👋 对话已清除</div>`;
    }
    fetch('/api/ai/clear-session', { method: 'POST' }).catch(() => {});
}

window.initAIAssistantPage = initAIAssistantPage;