const { reportUrl, templateDirectory, weeklyTemplates, tdProductScope, searchScopedDefects, captureProductTrend, tdDefaults } = require('../report_product');
/**
 * 周报模块
 * API 路径: /api/report/weekly/*
 * 功能: 模板配置 CRUD / 预览生成 / 邮件发送 / 历史记录
 */

const express = require('express');
const router = express.Router();
const logger = require('../../utils/logger');
const log = logger.createLogger('weekly_report');
const config = require('../../../config');
const tdClient = require('../../export_service/qianliu/td');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const multer = require('multer');
const { escapeHtml, severityColor } = require('../../utils/format');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    return router;
}

function getRouter() {
    return router;
}

// ==================== 配置管理 ====================

/**
 * 获取周报模板配置
 * GET /api/report/weekly/config
 */
router.get('/api/report/weekly/config', async (req, res) => {
    try {
        const [rows] = await pool.query(
            "SELECT value FROM config WHERE `key` = ? LIMIT 1", [weeklyConfigKey(req.productCode)]
        );
        if (rows.length === 0) {
            return res.json({ success: true, config: getDefaultConfig() });
        }
        const cfg = JSON.parse(rows[0].value);
        res.json({ success: true, config: cfg });
    } catch (error) {
        log.error('[config-get]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

/**
 * 保存周报模板配置
 * POST /api/report/weekly/config
 * Body: { config } — 完整配置对象
 */
router.post('/api/report/weekly/config', async (req, res) => {
    try {
        const { config: cfg } = req.body;
        if (!cfg || !cfg.versions) {
            return res.status(400).json({ error: '配置格式无效，缺少 versions' });
        }
        const value = JSON.stringify(cfg);
        await pool.query(
            "INSERT INTO config (`key`, value) VALUES (?, ?) " +
            "ON DUPLICATE KEY UPDATE value = ?",
            [weeklyConfigKey(req.productCode), value, value]
        );
        log.info('[config-save] 周报模板配置已保存');
        res.json({ success: true });
    } catch (error) {
        log.error('[config-save]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

/**
 * 默认配置
 */
function weeklyConfigKey(product) {
    return product ? 'weekly_report_template:' + product : 'weekly_report_template';
}

function getDefaultConfig() {
    return {
        versions: [
            {
                name: '',
                priority: '',
                summary_template: '本周新增{new_issues}个问题。{custom_summary}',
                td_filter: { start_date_offset_days: -7 },
                testing_items: [],
                blocking_points: [],
                risk_points: []
            }
        ],
        email: {
            sender_name: 'DFX测试组',
            to: [],
            cc: [],
            subject_template: 'DFX测试周报 {week_range}'
        }
    };
}

// ==================== TD Session 配置管理 ====================

const TD_SESSION_FILE = path.join(__dirname, '../../../config/td_session.json');

function readTdSession() {
    if (!fs.existsSync(TD_SESSION_FILE)) {
        return { cookie: {}, default_filters: {} };
    }
    try {
        return JSON.parse(fs.readFileSync(TD_SESSION_FILE, 'utf8'));
    } catch {
        return { cookie: {}, default_filters: {} };
    }
}

/**
 * 获取 TD Session 配置
 * GET /api/report/weekly/td-config
 */
router.get('/api/report/weekly/td-config', async (req, res) => {
    try {
        const config = readTdSession();
        if (req.productCode) {
            const code = req.productCode;
            return res.json({ success: true, config: { product_ids: [].concat(config.platform_product_ids?.[code] || tdDefaults[code] || []),
                versions: config.platform_product_versions?.[code] || [] } });
        }
        res.json({ success: true, config });
    } catch (error) {
        log.error('[td-config-get]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

/**
 * 保存 TD Session 配置
 * POST /api/report/weekly/td-config
 * Body: { config } — 完整 td_session.json 结构
 */
router.post('/api/report/weekly/td-config', async (req, res) => {
    try {
        const { config: cfg } = req.body;
        if (!cfg) {
            return res.status(400).json({ error: '配置不能为空' });
        }
        const stored = readTdSession();
        if (req.productCode) {
            const code = req.productCode;
            const ids = [...new Set([].concat(cfg.product_ids || []).map(Number))];
            if (!ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0) || !Array.isArray(cfg.versions) || cfg.versions.some(v => typeof v !== 'string')) {
                return res.status(400).json({ error: '请填写有效的 TD 产品 ID 和版本列表' });
            }
            stored.platform_product_ids = { ...stored.platform_product_ids, [code]: ids };
            stored.platform_product_versions = { ...stored.platform_product_versions, [code]: [...new Set(cfg.versions.map(v => v.trim()).filter(Boolean))] };
            tdProductScope(code, stored);
            fs.writeFileSync(TD_SESSION_FILE, JSON.stringify(stored, null, 2), 'utf8');
        } else {
            const merged = { ...cfg, platform_product_ids: stored.platform_product_ids, platform_product_versions: stored.platform_product_versions };
            fs.writeFileSync(TD_SESSION_FILE, JSON.stringify(merged, null, 2), 'utf8');
        }
        log.info('[td-config-save] TD Session 配置已保存');
        res.json({ success: true });
    } catch (error) {
        log.error('[td-config-save]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

// ==================== 内部生成函数 ====================

/**
 * 生成周报 HTML（供 preview 和 generate-and-send 共用）
 * @param {string} startDate - 周起始日期
 * @param {string[]} reqVersions - 可选版本列表，不传则从配置读取
 * @returns {{ success: boolean, html?: string, versions?: string[], error?: string }}
 */
async function generateWeeklyHtml(startDate, reqVersions, product) {
    if (!startDate) {
        return { success: false, error: '请选择周起始日期' };
    }

    // 读取配置
    let templateConfig;
    try {
        const [rows] = await pool.query(
            "SELECT value FROM config WHERE `key` = ? LIMIT 1", [weeklyConfigKey(product)]
        );
        templateConfig = rows.length > 0 ? JSON.parse(rows[0].value) : getDefaultConfig();
    } catch (dbErr) {
        templateConfig = getDefaultConfig();
    }

    // 确定要生成的版本
    const versionNames = reqVersions && reqVersions.length > 0
        ? reqVersions.map(v => v && v.trim()).filter(Boolean)
        : templateConfig.versions.map(v => v.name).filter(Boolean);

    if (versionNames.length === 0) {
        return { success: false, error: '请至少选择一个版本' };
    }

    // 读取 TD session
    const sessionFile = path.join(__dirname, '../../../config/td_session.json');
    if (!fs.existsSync(sessionFile)) {
        return { success: false, error: 'TD 未登录，请先在脚本中执行 connect 命令' };
    }
    const sessionState = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    const scope = tdProductScope(product, sessionState);
    const hasAuth = sessionState.cookie?.value || sessionState.api_token;
    if (!hasAuth) {
        return { success: false, error: 'TD 未登录，请先在脚本中执行 connect 命令' };
    }

    const versionDataList = [];

    for (const vName of versionNames) {
        const vCfg = templateConfig.versions.find(v => v.name === vName) || {};
        const tdFilter = vCfg.td_filter || {};
        const offsetDays = tdFilter.start_date_offset_days || -7;
        const tdStartDate = computeTdStartDate(startDate, offsetDays);
        const filterKeyword = tdFilter.keyword || '';
        const filterVersion = tdFilter.version || vName;
        const filterSeverity = tdFilter.severity || '';
        const filterStatus = tdFilter.status || '';

        const vd = {
            name: vName,
            priority: vCfg.priority || '',
            summary: '',
            summary_template: vCfg.summary_template || '',
            newP1Count: 0,
            totalP1Count: 0,
            closedCount: 0,
            testingFeatures: '',
            blockingPoints: (vCfg.blocking_points || []).map(bp => ({
                blocking: bp.description || '',
                impact: bp.impact || '',
                owner: bp.owner || '',
                duration: bp.duration || '',
                current: bp.followup || '',
                notes: '',
            })),
            trendDescription: '',
            trendImageUrl: '',
            newIssues: [],
            executingItems: (vCfg.testing_items || []).map(ti => ({
                category: ti.category || '',
                items: ti.item || '',
                plan: ti.next_plan || '',
                isBlocking: ti.blocked ? '是' : '否',
                notes: ti.note || '',
            })),
            riskPoints: vCfg.risk_points || [],
        };

        // 拉取 TD 数据
        const allItems = [];
        try {
            const filters = { version: filterVersion, keyword: filterKeyword, severity: filterSeverity,
                status: filterStatus, startDate: tdStartDate, pageSize: 50 };
            if (scope) {
                allItems.push(...await searchScopedDefects(scope, filters));
            } else {
                const result = await tdClient.searchDefects({ ...filters, pageNo: 1 });
                if (result.success && result.data) allItems.push(...result.data);
            }
        } catch (err) {
            if (scope) throw err;
            log.warn(`[generate] TD 拉取版本 ${vName} 失败: ${err.message}`);
        }

        // 严重性映射 + 过滤
        const severityMap = { severity1: 'P1', severity2: 'P2', severity3: 'P3', severity4: 'P4' };
        const useDefaultCreators = sessionState.default_filters?.creators?.length > 0;
        const filteredItems = useDefaultCreators
            ? allItems.filter(r => sessionState.default_filters.creators.includes(r.creator))
            : allItems;

        // 统计
        for (const item of filteredItems) {
            const sevName = severityMap[item.severity] || item.severity;
            if (sevName === 'P1') vd.newP1Count++;
            vd.totalP1Count++;
        }

        // 填入问题列表
        vd.newIssues = filteredItems.map((item, idx) => ({
            number: idx + 1,
            key: item.key || '',
            summary: item.summary || '',
            severity: severityMap[item.severity] || item.severity || '',
            creator: item.creator || '',
            status: item.status || '',
            module: item.department || '',
            team: '',
            assignee: item.responsible_person || item.assigner || '',
        }));

        // 生成一句话进展
        const newIssuesCount = filteredItems.length;
        if (vd.summary_template) {
            vd.summary = vd.summary_template
                .replace('{new_issues}', String(newIssuesCount))
                .replace('{custom_summary}', '');
        } else {
            vd.summary = `本周新增P1问题${vd.newP1Count}个，累计有效P1问题${vd.totalP1Count}个。回归闭环问题${vd.closedCount}个。`;
        }

        versionDataList.push(vd);
    }

    // TD 趋势截图
    for (const vd of versionDataList) {
        try {
            const vCfg = templateConfig.versions.find(v => v.name === vd.name) || {};
            const offsetDays = vCfg.td_filter?.start_date_offset_days || -7;
            const tdStartDate = computeTdStartDate(startDate, offsetDays);
            const screenshotVersion = vCfg.td_filter?.version || vd.name;
            const screenshotResult = await captureTDScreenshot(screenshotVersion, tdStartDate, sessionState, product);
            if (screenshotResult) {
                vd.trendImageUrl = screenshotResult.url;
            }
        } catch (err) {
            log.warn(`[generate] TD 趋势截图版本 ${vd.name} 失败: ${err.message}`);
        }
    }

    // 构建 HTML
    const html = buildWeeklyReportHtml({
        versions: versionDataList,
        startDate,
        generatedAt: new Date().toLocaleString('zh-CN'),
    });

    return { success: true, html, versions: versionNames };
}

// ==================== 模板管理 ====================

/**
 * 列出可用模板
 * GET /api/report/weekly/templates
 */
router.get('/api/report/weekly/templates', async (req, res) => {
    try {
        const cfg = config.loadWeeklyReportConfig ? config.loadWeeklyReportConfig() : {};
        res.json(weeklyTemplates(cfg, req.productCode));
    } catch (error) {
        log.error('[templates]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

// 模板上传 multer 配置
const templateStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        const cfg = config.loadWeeklyReportConfig ? config.loadWeeklyReportConfig() : {};
        const dir = templateDirectory(cfg.template_dir || '/var/dfx-ops-console/weekly-templates', req.productCode);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const ext = path.extname(originalName).toLowerCase();
        const name = ext === '.docx' ? originalName : originalName + '.docx';
        cb(null, name);
    },
});
const uploadTemplate = multer({
    storage: templateStorage,
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, ext === '.docx');
    },
    limits: { fileSize: 10 * 1024 * 1024 },
});

/**
 * 上传新模板
 * POST /api/report/weekly/template-upload
 */
router.post('/api/report/weekly/template-upload', uploadTemplate.single('template'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: '请选择 .docx 模板文件' });
        }
        const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
        log.info(`[template-upload] 模板已上传: ${req.file.filename}`);
        res.json({ success: true, filename: req.file.filename, name: originalName.replace(/\.docx$/i, '') });
    } catch (error) {
        log.error('[template-upload]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

// ==================== 预览生成 ====================

/**
 * 生成周报 HTML 预览
 * POST /api/report/weekly/preview
 * Body: { startDate, versions?: string[] }
 * 如果不传 versions，则从配置中读取所有版本
 */
router.post('/api/report/weekly/preview', async (req, res) => {
    try {
        const { startDate, versions } = req.body;
        const result = await generateWeeklyHtml(startDate, versions, req.productCode);
        if (result.success) {
            res.json(result);
        } else {
            res.status(400).json({ error: result.error });
        }
    } catch (error) {
        log.error('[preview]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

/**
 * 计算TD查询开始日期
 */
function computeTdStartDate(weekStart, offsetDays) {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().slice(0, 10);
}

// ==================== 生成+发送邮件 ====================

/**
 * 生成周报并发送邮件
 * POST /api/report/weekly/generate-and-send
 * Body: { startDate, versions?, editedHtml? }
 * 如果传了 editedHtml，直接用该 HTML 发送；否则重新生成
 */
router.post('/api/report/weekly/generate-and-send', async (req, res) => {
    try {
        const { startDate, versions, editedHtml } = req.body;

        // 读取邮件配置
        let templateConfig;
        try {
            const [rows] = await pool.query(
                "SELECT value FROM config WHERE `key` = ? LIMIT 1", [weeklyConfigKey(req.productCode)]
            );
            templateConfig = rows.length > 0 ? JSON.parse(rows[0].value) : getDefaultConfig();
        } catch (dbErr) {
            templateConfig = getDefaultConfig();
        }

        const emailCfg = templateConfig.email || {};
        if (!emailCfg.to || emailCfg.to.length === 0) {
            return res.status(400).json({ error: '邮件收件人未配置，请先在周报配置中设置收件人' });
        }

        // 获取 HTML 内容
        let html;
        if (editedHtml) {
            html = editedHtml;
        } else {
            // 调用内部生成函数
            const result = await generateWeeklyHtml(startDate, versions, req.productCode);
            if (!result.success) {
                return res.status(500).json({ error: result.error || '周报预览生成失败' });
            }
            html = result.html;
        }

        // 计算周范围
        const weekStart = new Date(startDate);
        const weekEnd = new Date(startDate);
        weekEnd.setDate(weekEnd.getDate() + 6);
        const weekRange = `${weekStart.getMonth() + 1}.${weekStart.getDate()}-${weekEnd.getMonth() + 1}.${weekEnd.getDate()}`;

        // 邮件标题
        const subject = (emailCfg.subject_template || 'DFX测试周报 {week_range}')
            .replace('{week_range}', weekRange);

        // 发送邮件
        const mailResult = await sendMailInternal({
            to: emailCfg.to.join(','),
            subject,
            body: html,
            cc: emailCfg.cc && emailCfg.cc.length > 0 ? emailCfg.cc.join(',') : undefined,
            is_html: true,
        });

        // 保存历史记录
        let htmlFile;
        try {
            const reportId = `${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
            const reportDir = config.loadReportConfig ? config.loadReportConfig().report_dir : '/var/dfx-ops-console/reports';
            if (!fs.existsSync(reportDir)) {
                fs.mkdirSync(reportDir, { recursive: true });
            }
            const htmlFilename = `weekly_${reportId}.html`;
            htmlFile = path.join(reportDir, htmlFilename);
            fs.writeFileSync(htmlFile, html, 'utf-8');

            await pool.query(
                "INSERT INTO report_info (report_id, filename, name, source, file_size, content_type, product_code) VALUES (?, ?, ?, 'weekly_report', ?, 'text/html', ?)",
                [reportId, htmlFilename, subject, Buffer.byteLength(html), req.productCode || '']
            );
            log.info(`[generate-and-send] 历史记录已保存: ${reportId}`);
        } catch (saveErr) {
            if (htmlFile && fs.existsSync(htmlFile)) fs.unlinkSync(htmlFile);
            log.warn(`[generate-and-send] 保存历史记录失败: ${saveErr.message}`);
            if (req.productCode) return res.json({ success: true, archived: false, message: '邮件已发送，报告归档失败' });
        }

        res.json({ success: true, message: mailResult.message || '邮件发送成功' });
    } catch (error) {
        log.error('[generate-and-send]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

/**
 * 内部发送邮件（复用 mail.js 的 send_mail.py）
 */
async function sendMailInternal({ to, subject, body, cc, is_html }) {
    const os = require('os');
    const mailConfigPath = path.join(__dirname, '../../../config/mail.yaml');

    const bodyFile = path.join(os.tmpdir(), `mail_body_${Date.now()}.tmp`);
    fs.writeFileSync(bodyFile, body, 'utf-8');

    const args = [
        path.join(__dirname, '../../../scripts/send_mail.py'),
        '--subject', subject,
        '--body-file', bodyFile,
        '--to', to,
        '--json',
        '--config', mailConfigPath,
    ];

    if (cc) {
        if (Array.isArray(cc)) {
            cc.forEach(addr => args.push('--cc', addr));
        } else {
            args.push('--cc', cc);
        }
    }
    if (is_html) {
        args.push('--html');
    }

    const result = await new Promise((resolve, reject) => {
        const py = spawn('python3', args);
        let stdout = '';
        let stderr = '';
        py.stdout.on('data', data => { stdout += data.toString(); });
        py.stderr.on('data', data => { stderr += data.toString(); });
        py.on('close', code => {
            try { fs.unlinkSync(bodyFile); } catch {}
            if (code === 0) {
                try { resolve(JSON.parse(stdout)); }
                catch { resolve({ status: 'success', detail: stdout.trim() }); }
            } else {
                reject(new Error(stderr || `send_mail.py exit ${code}`));
            }
        });
        py.on('error', err => {
            try { fs.unlinkSync(bodyFile); } catch {}
            reject(err);
        });
    });

    return result;
}

// ==================== 历史记录 ====================

/**
 * 获取周报历史生成记录
 * GET /api/report/weekly/history
 */
router.get('/api/report/weekly/history', async (req, res) => {
    try {
        const [rows] = await pool.query(
            "SELECT id, report_id, filename, name, source, file_size, content_type, create_time " +
            "FROM report_info WHERE source = 'weekly_report' AND (? IS NULL OR product_code = ?) ORDER BY create_time DESC LIMIT 50", [req.productCode || null, req.productCode || null]
        );
        res.json({ success: true, history: rows });
    } catch (error) {
        log.error('[history]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

// ==================== 截图 ====================

/**
 * 用 Playwright 打开 TD 平台页面截图（趋势图）
 */
async function captureTDScreenshot(version, startDate, sessionState, product) {
    if (product) {
        const directory = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';
        return captureProductTrend({ pool, product, session: sessionState, version, startDate, directory });
    }
    try {
        const { chromium } = require('playwright');
        const browser = await chromium.launch({ headless: true });
        const context = await browser.newContext({
            viewport: { width: 1280, height: 900 },
        });

        if (sessionState.cookie?.value) {
            await context.addCookies([{
                name: sessionState.cookie.key || 'ep_jwt_token',
                value: sessionState.cookie.value,
                domain: 'td.sangfor.com',
                path: '/',
            }]);
        }

        const page = await context.newPage();
        const listUrl = `https://td.sangfor.com/defect?keyword=&version=${encodeURIComponent(version)}&startDate=${encodeURIComponent(startDate)}`;
        await page.goto(listUrl, { waitUntil: 'networkidle', timeout: 30000 });
        await page.waitForTimeout(2000);

        const screenshotBuffer = await page.screenshot({ fullPage: false, type: 'png' });
        await browser.close();

        const reportDir = config.loadReportConfig ? config.loadReportConfig().report_dir : '/var/dfx-ops-console/reports';
        if (!fs.existsSync(reportDir)) {
            fs.mkdirSync(reportDir, { recursive: true });
        }
        const reportId = `${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
        const filename = `td_trend_${version.replace(/\./g, '_')}_${reportId}.png`;
        const filePath = path.join(reportDir, filename);
        fs.writeFileSync(filePath, screenshotBuffer);

        log.info(`[td-screenshot] TD 趋势截图已保存: ${filename}`);
        return { url: `/reports/${filename}`, filename };
    } catch (err) {
        log.warn(`[td-screenshot] 截图失败: ${err.message}`);
        return null;
    }
}

/**
 * TD 趋势截图接口
 * POST /api/report/weekly/td-screenshot
 */
router.post('/api/report/weekly/td-screenshot', async (req, res) => {
    try {
        const { version, startDate } = req.body;
        if (!version) return res.status(400).json({ error: 'version 参数不能为空' });
        if (!startDate) return res.status(400).json({ error: 'startDate 参数不能为空' });

        const sessionFile = path.join(__dirname, '../../../config/td_session.json');
        if (!fs.existsSync(sessionFile)) {
            return res.status(400).json({ error: 'TD 未登录' });
        }
        const sessionState = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
        const result = await captureTDScreenshot(version, startDate, sessionState, req.productCode);
        if (result) {
            res.json({ success: true, ...result });
        } else {
            res.status(500).json({ error: 'TD 趋势截图失败' });
        }
    } catch (error) {
        log.error('[td-screenshot]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

/**
 * HTML 截图接口
 * POST /api/report/weekly/screenshot
 */
router.post('/api/report/weekly/screenshot', async (req, res) => {
    try {
        const { html, title } = req.body;
        if (!html) return res.status(400).json({ error: 'html 参数不能为空' });

        const { chromium } = require('playwright');
        const browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();
        await page.setViewportSize({ width: 1200, height: 800 });
        await page.setContent(html, { waitUntil: 'networkidle' });

        const screenshotBuffer = await page.screenshot({ fullPage: true, type: 'png' });
        await browser.close();

        const reportDir = config.loadReportConfig ? config.loadReportConfig().report_dir : '/var/dfx-ops-console/reports';
        if (!fs.existsSync(reportDir)) {
            fs.mkdirSync(reportDir, { recursive: true });
        }
        const reportId = `${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
        const filename = `${reportId}.png`;
        const filePath = path.join(reportDir, filename);
        fs.writeFileSync(filePath, screenshotBuffer);

        const reportTitle = title || '周报截图';
        const fileSize = screenshotBuffer.length;
        try {
            await pool.query(
                "INSERT INTO report_info (report_id, filename, name, source, file_size, content_type, product_code) " +
                "VALUES (?, ?, ?, 'weekly_screenshot', ?, 'image/png', ?)",
                [reportId, filename, reportTitle, fileSize, req.productCode || '']
            );
        } catch (dbErr) {
            if (req.productCode) { fs.unlinkSync(filePath); throw dbErr; }
            log.warn('[screenshot] 写入 report_info 失败:', dbErr.message);
        }

        log.info(`[screenshot] 截图已保存: ${filename} (${(fileSize / 1024).toFixed(1)}KB)`);
        res.json({ success: true, reportId, filename, url: reportUrl(`/reports/${filename}`, req.productCode) });
    } catch (error) {
        log.error('[screenshot]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

// ==================== 模板字段结构（兼容） ====================

/**
 * GET /api/report/weekly/template-fields
 */
router.get('/api/report/weekly/template-fields', async (req, res) => {
    try {
        const fields = {
            versions: [{
                name: '', priority: '', summary: '',
                newP1Count: 0, totalP1Count: 0, closedCount: 0,
                testingFeatures: '', blockingPoints: [],
                trendDescription: '', trendImageUrl: '',
                newIssues: [], executingItems: [],
            }],
            common: { executePlans: '', executingItems: [] }
        };
        res.json({ success: true, fields });
    } catch (error) {
        log.error('[template-fields]', error);
        res.status(error.status || 500).json({ error: error.message });
    }
});

// ==================== HTML 构建 ====================

/**
 * 构建周报 HTML 文档
 * 5大板块：一句话进展 / 测试阻塞点 / 测试风险点 / 发现问题概览 / 测试执行
 */
function buildWeeklyReportHtml({ versions, startDate, generatedAt }) {

    // 计算周范围
    const weekStart = new Date(startDate);
    const weekEnd = new Date(startDate);
    weekEnd.setDate(weekEnd.getDate() + 6);
    const weekRange = `${weekStart.getFullYear()}.${weekStart.getMonth() + 1}.${weekStart.getDate()}-${weekEnd.getFullYear()}.${weekEnd.getMonth() + 1}.${weekEnd.getDate()}`;

    // 1. 一句话进展
    const versionSummaries = versions.map((v, vIdx) => `
    <div class="version-summary" style="margin-bottom:12px;padding:8px 12px;border-left:4px solid ${getVersionColor(vIdx)};background:${getVersionBg(vIdx)};border-radius:0 6px 6px 0">
      <div style="font-size:15px;font-weight:700;color:${getVersionColor(vIdx)};margin-bottom:4px">
        <span class="editable" contenteditable="true" data-field="versions.${vIdx}.name">${escapeHtml(v.name)}</span>
        ${v.priority ? `<span style="display:inline-block;background:${getPriorityBg(v.priority)};color:${getPriorityColor(v.priority)};padding:1px 8px;border-radius:3px;font-size:11px;font-weight:600;margin-left:6px">${escapeHtml(v.priority)}</span>` : ''}
      </div>
      <div style="font-size:13px;line-height:1.8;color:#444">
        <span class="editable" contenteditable="true" data-field="versions.${vIdx}.summary">${escapeHtml(v.summary)}</span>
      </div>
    </div>`).join('\n');

    // 2. 测试阻塞点
    const hasBlocking = versions.some(v => v.blockingPoints && v.blockingPoints.length > 0);
    const blockingTables = hasBlocking ? versions.filter(v => v.blockingPoints && v.blockingPoints.length > 0).map((v, viIdx) => {
        const vIdx = versions.indexOf(v);
        const rows = v.blockingPoints.map((bp, bpIdx) => `<tr>
            <td style="width:40px">${bpIdx + 1}</td>
            <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.blocking">${escapeHtml(bp.blocking || '')}</div></td>
            <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.impact">${escapeHtml(bp.impact || '')}</div></td>
            <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.owner">${escapeHtml(bp.owner || '')}</div></td>
            <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.duration">${escapeHtml(bp.duration || '')}</div></td>
            <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.current">${escapeHtml(bp.current || '')}</div></td>
            <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.notes">${escapeHtml(bp.notes || '')}</div></td>
        </tr>`).join('\n');

        return `
        <div class="subsection" style="margin-bottom:12px">
            <h4 style="font-size:13px;color:#334155;margin:0 0 6px;font-weight:600">${escapeHtml(v.name)}</h4>
            <table>
                <thead><tr><th>#</th><th>阻塞点</th><th>影响</th><th>责任人</th><th>持续</th><th>当前情况</th><th>跟进记录</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
    }).join('\n') : '<p style="color:#94a3b8;font-size:13px;padding:8px 0">暂无阻塞点</p>';

    // 3. 测试风险点
    const allRiskPoints = [];
    versions.forEach((v, vIdx) => {
        if (v.riskPoints && v.riskPoints.length > 0) {
            v.riskPoints.forEach((rp, rpIdx) => {
                allRiskPoints.push({ ...rp, vIdx, vName: v.name, rpIdx });
            });
        }
    });

    const riskTable = allRiskPoints.length > 0
        ? `<table>
            <thead><tr><th>版本</th><th>风险描述</th><th>影响</th><th>责任人</th><th>跟进记录</th></tr></thead>
            <tbody>${allRiskPoints.map(rp => `<tr>
                <td>${escapeHtml(rp.vName)}</td>
                <td><div class="editable" contenteditable="true" data-field="versions.${rp.vIdx}.riskPoints.${rp.rpIdx}.description">${escapeHtml(rp.description || '')}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${rp.vIdx}.riskPoints.${rp.rpIdx}.impact">${escapeHtml(rp.impact || '')}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${rp.vIdx}.riskPoints.${rp.rpIdx}.owner">${escapeHtml(rp.owner || '')}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${rp.vIdx}.riskPoints.${rp.rpIdx}.followup">${escapeHtml(rp.followup || '')}</div></td>
            </tr>`).join('\n')}</tbody>
        </table>`
        : '<p style="color:#94a3b8;font-size:13px;padding:8px 0">暂无风险点</p>';

    // 4. 发现问题概览
    const issueOverview = versions.map((v, vIdx) => {
        const trendImageHtml = v.trendImageUrl
            ? `<div style="margin:8px 0 12px;text-align:center"><img src="${v.trendImageUrl}" style="max-width:100%;border:1px solid #e2e8f0;border-radius:4px" alt="TD趋势图"></div>`
            : '';

        const issueRows = v.newIssues && v.newIssues.length > 0
            ? v.newIssues.map((issue, iIdx) => `<tr>
                <td>${iIdx + 1}</td>
                <td><span style="color:#4f86e8">${escapeHtml(issue.key)}</span></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.${iIdx}.summary">${escapeHtml(issue.summary)}</div></td>
                <td style="color:${severityColor(issue.severity)};font-weight:600">${escapeHtml(issue.severity)}</td>
                <td>${escapeHtml(issue.creator)}</td>
                <td>${escapeHtml(issue.status)}</td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.${iIdx}.module">${escapeHtml(issue.module)}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.${iIdx}.team">${escapeHtml(issue.team)}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.${iIdx}.assignee">${escapeHtml(issue.assignee)}</div></td>
            </tr>`).join('\n')
            : `<tr><td colspan="9" style="text-align:center;color:#94a3b8;padding:12px">暂无新问题</td></tr>`;

        return `
        <div class="subsection" style="margin-bottom:20px">
            <h3 style="font-size:14px;color:#334155;margin:0 0 8px;padding:6px 0;border-bottom:1px solid #cbd5e1">${escapeHtml(v.name)}</h3>
            <h4 style="font-size:13px;color:#475569;margin:8px 0 4px">问题发现趋势</h4>
            <p style="font-size:13px;line-height:1.6;margin:0 0 8px">
                <span class="editable" contenteditable="true" data-field="versions.${vIdx}.trendDescription">${escapeHtml(v.trendDescription)}</span>
            </p>
            ${trendImageHtml}
            <h4 style="font-size:13px;color:#475569;margin:8px 0 4px">近一周期新问题 (${(v.newIssues || []).length} 条)</h4>
            <table>
                <thead><tr><th style="width:40px">#</th><th style="width:100px">编号</th><th>概要描述</th><th style="width:50px">严重性</th><th style="width:70px">创建人</th><th style="width:60px">状态</th><th>功能模块</th><th>团队</th><th>当前处理人</th></tr></thead>
                <tbody>${issueRows}</tbody>
            </table>
        </div>`;
    }).join('\n');

    // 5. 测试执行
    const executionTables = versions.map((v, vIdx) => {
        const rows = v.executingItems && v.executingItems.length > 0
            ? v.executingItems.map((ei, eIdx) => `<tr>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.category">${escapeHtml(ei.category || '')}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.items">${escapeHtml(ei.items || '')}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.plan">${escapeHtml(ei.plan || '')}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.isBlocking">${escapeHtml(ei.isBlocking || '否')}</div></td>
                <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.notes">${escapeHtml(ei.notes || '')}</div></td>
            </tr>`).join('\n')
            : `<tr><td colspan="5" style="text-align:center;color:#94a3b8;padding:12px">暂无测试内容</td></tr>`;

        return `
        <div class="subsection" style="margin-bottom:12px">
            <h3 style="font-size:14px;color:#334155;margin:0 0 8px;padding:6px 0;border-bottom:1px solid #cbd5e1;font-weight:600">${escapeHtml(v.name)}</h3>
            <table>
                <thead><tr><th>执行项类别</th><th>执行项</th><th>下一步计划</th><th style="width:70px">是否阻塞</th><th>备注</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
    }).join('\n');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>DFX测试周报 ${weekRange}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, "Microsoft YaHei", Arial, sans-serif; font-size: 13px; color: #333; background: #fff; padding: 20px; }
  .report-container { max-width: 1100px; margin: 0 auto; }
  .report-header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 24px 28px; border-radius: 8px 8px 0 0; }
  .report-header h1 { font-size: 22px; font-weight: 700; margin-bottom: 8px; }
  .report-header .meta { font-size: 13px; opacity: 0.9; line-height: 1.6; }
  .report-body { background: white; padding: 24px 28px; border-radius: 0 0 8px 8px; border: 1px solid #e2e8f0; }
  .section { margin-bottom: 24px; }
  .section-title { font-size: 15px; font-weight: 700; color: #1e3a5f; padding: 8px 0; border-bottom: 2px solid #2d5a87; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 8px; }
  th { background: #f1f5f9; color: #475569; font-weight: 600; text-align: left; padding: 7px 10px; border: 1px solid #e2e8f0; white-space: nowrap; }
  td { padding: 6px 10px; border: 1px solid #e2e8f0; vertical-align: top; line-height: 1.5; }
  tr:hover td { background: #f8fafc; }
  .editable { outline: none; min-height: 18px; }
  .editable:focus { background: #f0f9ff; border-radius: 3px; }
  .report-footer { text-align: center; color: #94a3b8; font-size: 12px; padding: 14px; border-top: 1px solid #e2e8f0; margin-top: 20px; }
  @media print {
    body { background: white; padding: 0; }
    .report-header { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<div class="report-container">
  <div class="report-header">
    <h1>DFX测试周报</h1>
    <div class="meta">
      <div>周报周期：${weekRange}</div>
      <div>报告生成时间：${generatedAt}</div>
    </div>
  </div>

  <div class="report-body">
    <!-- 一句话进展 -->
    <div class="section">
      <div class="section-title">一句话进展</div>
      ${versionSummaries}
    </div>

    <!-- 测试阻塞点 -->
    <div class="section">
      <div class="section-title">测试阻塞点</div>
      ${blockingTables}
    </div>

    <!-- 测试风险点 -->
    <div class="section">
      <div class="section-title">测试风险点</div>
      ${riskTable}
    </div>

    <!-- 发现问题概览 -->
    <div class="section">
      <div class="section-title">一、发现问题概览</div>
      ${issueOverview}
    </div>

    <!-- 测试执行 -->
    <div class="section">
      <div class="section-title">二、测试执行</div>
      ${executionTables}
    </div>

    <div class="report-footer">
      由 DFX 运维平台自动生成 · ${generatedAt}
    </div>
  </div>
</div>
<script>
(function() {
  var isEditing = false;
  document.body.contentEditable = 'false';
  document.querySelectorAll('.editable').forEach(function(el) {
    el.contentEditable = 'false';
  });
  window.toggleEdit = function(editing) {
    isEditing = (editing !== undefined) ? !!editing : !isEditing;
    document.body.contentEditable = isEditing ? 'true' : 'false';
    document.body.classList.toggle('editing', isEditing);
    document.querySelectorAll('.editable').forEach(function(el) {
      el.contentEditable = isEditing ? 'true' : 'false';
    });
  };
  window.getReportHtml = function() {
    return document.documentElement.outerHTML;
  };
})();
</script>
</body>
</html>`;
}

// 版本颜色轮换
const VERSION_COLORS = ['#4f8eff', '#28a745', '#d63384', '#fd7e14', '#6f42c1', '#20c997'];
function getVersionColor(idx) { return VERSION_COLORS[idx % VERSION_COLORS.length]; }
function getVersionBg(idx) {
    const bgColors = ['#f0f7ff', '#f0fff4', '#fff5f0', '#fff8f0', '#f8f0ff', '#f0fff8'];
    return bgColors[idx % bgColors.length];
}
function getPriorityBg(priority) {
    if (priority.includes('高')) return '#ff6b6b';
    if (priority.includes('预发布') || priority.includes('倒计时')) return '#ffc107';
    return '#6c757d';
}
function getPriorityColor(priority) {
    if (priority.includes('高')) return '#fff';
    if (priority.includes('预发布') || priority.includes('倒计时')) return '#333';
    return '#fff';
}

module.exports = { init, getRouter };
