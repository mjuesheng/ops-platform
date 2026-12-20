// Issue 创建弹窗的公共逻辑。
// 弹窗静态 DOM 仍在 app.html（#issue-modal / #token-modal），流水线失败分析、
// 流水线详情、巡检详情与日志详情共用；原定义在已迁移的 test-suite.js 中。

function openIssueModal(id, caseName, failureReason) {
    // #issue-source-type 是跨页共用的隐藏域（日志详情会把它写成 'log'）。
    // 不在这里显式定回 'failure' 的话，先点过日志详情的「创建问题」再回到本页，
    // 提交时会把 case_failure.id 当日志 id 走 UPDATE inspection_log，改错行且 issue_url 不落库。
    document.getElementById('issue-source-type').value = 'failure';
    document.getElementById('issue-failure-id').value = id;
    document.getElementById('issue-title').value = `失败：${caseName}`;
    document.getElementById('issue-description').value = `**失败原因：**\n${failureReason}\n\n**环境：**\n待补充\n\n**复现步骤：**\n1. \n\n**期望结果：**\n\n**实际结果：**`;

    loadGitLabConfig();

    document.getElementById('issue-modal').classList.add('on');
}

async function loadGitLabConfig() {
    try {
        const result = await api.get('/api/gitlab/config');
        if (result) {
            document.getElementById('issue-base-url').value = result.base_url || 'http://code.sangfor.org';
            document.getElementById('issue-project').value = result.project || '';
            document.getElementById('issue-assignee').value = result.assignee || '';
            document.getElementById('issue-labels').value = (result.labels || []).join(',');
        }
    } catch (e) {
        document.getElementById('issue-base-url').value = 'http://code.sangfor.org';
    }
}

async function submitIssue() {
    const recordId = document.getElementById('issue-failure-id').value;
    const sourceType = document.getElementById('issue-source-type').value || 'failure';
    const baseUrl = document.getElementById('issue-base-url').value;
    let project = document.getElementById('issue-project').value;

    // project 可能是完整 URL（如 http://mq.code.sangfor.org/00000/dfx-issues），提取路径部分
    if (project.startsWith('http://') || project.startsWith('https://')) {
        try {
            const urlObj = new URL(project);
            project = urlObj.pathname.replace(/^\//, '');
        } catch (_) {
            // 保留原始输入，交由后端校验
        }
    }
    const title = document.getElementById('issue-title').value;
    const assignee = document.getElementById('issue-assignee').value;
    const labels = document.getElementById('issue-labels').value;
    const description = document.getElementById('issue-description').value;
    const notifyAssignee = document.getElementById('issue-notify-assignee').checked;

    if (!title || !project) {
        showToast('请填写标题和项目', 'error');
        return;
    }

    const btn = document.getElementById('issue-submit-btn');
    btn.disabled = true;
    btn.textContent = '创建中...';

    try {
        // 检查Token（服务端凭据表，按当前登录人取）
        const token = await resolveCredentialFromServer(baseUrl);
        if (!token) {
            showTokenModal(baseUrl);
            btn.disabled = false;
            btn.textContent = '创建';
            return;
        }

        // 构建Issue请求体
        const issueBody = {
            title,
            description,
            labels: labels || undefined
        };

        // 只有勾选"通知处理人"时才设置指派人
        if (notifyAssignee && assignee) {
            issueBody.assignee_username = assignee;
        }

        // 创建GitLab Issue
        const scoped = Boolean(window.PlatformProduct?.current());
        const gitlabResult = scoped ? await fetch(`${API_BASE}/api/issues/create`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, description, baseUrl, project, token, labels, assignee: notifyAssignee ? assignee : undefined })
        }) : await fetch(`${baseUrl}/api/v4/projects/${encodeURIComponent(project)}/issues`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'PRIVATE-TOKEN': token
            },
            body: JSON.stringify(issueBody)
        });

        // 区分不同错误类型
        if (!gitlabResult.ok) {
            const contentType = gitlabResult.headers.get('content-type') || '';
            let errorDetail = '';
            try {
                // 优先从 JSON 响应中提取错误信息
                if (contentType.includes('application/json')) {
                    const errData = await gitlabResult.json();
                    errorDetail = errData.message || errData.error || JSON.stringify(errData);
                } else {
                    errorDetail = `HTTP ${gitlabResult.status}`;
                }
            } catch (_) {
                errorDetail = `HTTP ${gitlabResult.status}`;
            }

            if (gitlabResult.status === 401 || gitlabResult.status === 403) {
                // Token 无效或权限不足
                showToast('Token 已过期或无权限，请重新配置', 'error');
                showTokenModal(baseUrl);
            } else {
                // 其他错误（404 项目不存在、400 参数错误等）
                showToast(`创建Issue失败: ${errorDetail}`, 'error');
            }
            btn.disabled = false;
            btn.textContent = '创建';
            return;
        }

        const payload = await gitlabResult.json();
        const data = scoped ? payload.issue : payload;

        if (data.web_url) {
            // 根据来源类型更新不同的记录
            if (sourceType === 'log' && recordId) {
                // 更新日志记录的issue_url
                await fetch(`${API_BASE}/api/ops/logs/${recordId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ issue_url: data.web_url })
                });
            } else if (sourceType === 'failure' && recordId) {
                // 更新失败记录的issue_url
                await api.updateFailure(recordId, { issue_url: data.web_url });
            }
            // sourceType 为 'banner_alert'、'core_file' 等类型时不更新本地记录

            showToast('Issue创建成功', 'success');
            closeIssueModal();

            // 根据来源类型刷新不同页面
            if (sourceType === 'log') {
                if (typeof filterLogDetailLogs === 'function') filterLogDetailLogs();
            } else if (sourceType === 'failure') {
                if (typeof loadTestSuiteData === 'function') loadTestSuiteData();
            }
            // sourceType 为 'banner_alert'、'core_file' 等类型时不刷新页面

            // 打开Issue页面
            window.open(data.web_url, '_blank');
        } else {
            showToast('创建失败: ' + (data.message || '未知错误'), 'error');
        }
    } catch (e) {
        showToast('创建失败: ' + e.message, 'error');
    }

    btn.disabled = false;
    btn.textContent = '创建';
}

// ==================== Token弹窗 ====================

function showTokenModal(baseUrl) {
    const domain = new URL(baseUrl).hostname;
    document.getElementById('token-domain').textContent = domain;
    document.getElementById('token-url').value = baseUrl;
    document.getElementById('token-input').value = '';
    document.getElementById('token-modal').classList.add('show');
}

async function saveToken() {
    const baseUrl = document.getElementById('token-url').value;
    const token = document.getElementById('token-input').value;

    if (!token) {
        showToast('请输入令牌', 'error');
        return;
    }

    try {
        await saveCredentialToServer(baseUrl, token);
        showToast('令牌已保存到服务端', 'success');
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
        return;
    }
    closeTokenModal();
}
