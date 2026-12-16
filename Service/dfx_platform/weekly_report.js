const { reportUrl, templateDirectory, weeklyTemplates, tdProductScope, searchScopedDefects, captureProductTrend } = require('./report_product');
/**
 * 周报生成模块
 * 读取周报模版 docx，构建 HTML 预览，支持编辑和下载 HTML。
 * 流程：选择模板 → 预览 HTML（可编辑）→ 下载 HTML
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('weekly_report');
const config = require('../../config');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

let pool = null;

function init(dbPool) {
  pool = dbPool;

  // 初始化模板目录：如不存在则创建，并复制默认模板
  const cfg = config.loadWeeklyReportConfig();
  const templateDir = cfg.template_dir || '/var/dfx-ops-console/weekly-templates';
  if (!fs.existsSync(templateDir)) {
    fs.mkdirSync(templateDir, { recursive: true });
  }
  const defaultTemplate = cfg.default_template || '周报模版.docx';
  const defaultPath = path.join(templateDir, defaultTemplate);
  if (!fs.existsSync(defaultPath)) {
    const srcTemplate = '/root/workspace/mail/周报模版.docx';
    if (fs.existsSync(srcTemplate)) {
      fs.copyFileSync(srcTemplate, defaultPath);
      log.info(`[init] 默认周报模板已复制: ${defaultPath}`);
    }
  }

  return router;
}

module.exports = { init };

// ==================== 模板管理 ====================

/**
 * 列出可用模板
 * GET /api/weekly-report/templates
 */
router.get('/api/weekly-report/templates', async (req, res) => {
  try {
    const cfg = config.loadWeeklyReportConfig();
    res.json(weeklyTemplates(cfg, req.productCode));
  } catch (error) {
    log.error('[templates]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

// 模板上传 multer 配置
const templateStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const cfg = config.loadWeeklyReportConfig();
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
 * POST /api/weekly-report/template-upload
 */
router.post('/api/weekly-report/template-upload', uploadTemplate.single('template'), async (req, res) => {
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

// ==================== HTML 预览 ====================

/**
 * 生成周报 HTML 预览
 * POST /api/weekly-report/preview
 *
 * Body: { template_name, startDate, versions: ["HCI6.11.6", "HCI6.12.0"] }
 *
 * 自动拉取 TD 数据，构建可编辑 HTML
 */
router.post('/api/weekly-report/preview', async (req, res) => {
  try {
    const { template_name, startDate, versions } = req.body;
    if (!versions || versions.length === 0) {
      return res.status(400).json({ error: '请至少选择一个版本' });
    }
    const trimmedVersions = versions.map(v => v && v.trim()).filter(Boolean);
    if (trimmedVersions.length === 0) {
      return res.status(400).json({ error: '版本名称不能为空' });
    }
    if (!startDate) {
      return res.status(400).json({ error: '请选择计时开始日期' });
    }

    // 验证模板存在
    const wrConfig = config.loadWeeklyReportConfig ? config.loadWeeklyReportConfig() : {};
    const templateDir = templateDirectory(wrConfig.template_dir || '/var/dfx-ops-console/weekly-templates', req.productCode);
    const defaultTemplate = wrConfig.default_template || '周报模版.docx';
    const selectedTemplate = template_name || defaultTemplate;
    if (path.basename(selectedTemplate) !== selectedTemplate) return res.status(400).json({ error: '模板名无效' });
    const templatePath = path.join(templateDir, selectedTemplate);
    if (!fs.existsSync(templatePath) && !(req.productCode && selectedTemplate === defaultTemplate && weeklyTemplates(wrConfig, req.productCode).templates.some(file => file.isDefault))) {
      return res.status(400).json({ error: `模板 ${selectedTemplate} 不存在` });
    }
    log.info(`[preview] 使用模板: ${selectedTemplate}`);

    // 读取 TD session
    const sessionFile = path.join(__dirname, '../../config/td_session.json');
    if (!fs.existsSync(sessionFile)) {
      return res.status(400).json({ error: 'TD 未登录，请先在脚本中执行 connect 命令' });
    }
    const sessionState = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    const scope = tdProductScope(req.productCode, sessionState);
    const hasAuth = sessionState.cookie?.value || sessionState.api_token;
    if (!hasAuth) {
      return res.status(400).json({ error: 'TD 未登录，请先在脚本中执行 connect 命令' });
    }

    // 从 TD 拉取问题数据（每个版本单独拉取）
    const scriptPath = path.join(__dirname, '../../scripts/td_query.py');
    const versionData = {};

    for (const v of trimmedVersions) {
      versionData[v] = {
        name: v,
        priority: '',
        summary: '',
        newP1Count: 0,
        totalP1Count: 0,
        closedCount: 0,
        testingFeatures: '',
        blockingPoints: [],
        trendDescription: '',
        trendImageUrl: '',
        newIssues: [],
        executingItems: [],
      };

      // 按版本拉取 TD 数据
      const allItems = [];
      let page = 1;
      try {
        if (scope) allItems.push(...await searchScopedDefects(scope, { version: v, startDate }));
        while (!scope) {
          const result = await new Promise((resolve, reject) => {
            const args = [
              scriptPath, 'search',
              '--start-date', startDate,
              '--version', v,
              '--page', String(page),
              '--page-size', '50',
            ];
            const useDefaultCreators = !sessionState.default_filters?.creators?.length;
            if (!useDefaultCreators) {
              // 使用 default_filters 中的 creators 过滤
            }

            const proc = spawn('python3', args, { timeout: 60000 });
            let stdout = '';
            let stderr = '';
            proc.stdout.on('data', d => { stdout += d; });
            proc.stderr.on('data', d => { stderr += d; });
            proc.on('close', code => {
              if (code !== 0) {
                reject(new Error(`td_query.py exit ${code}: ${stderr || stdout}`));
              } else {
                resolve(stdout);
              }
            });
            proc.on('error', err => reject(err));
          });

          let parsed;
          try { parsed = JSON.parse(result); } catch (e) { break; }
          if (!parsed.success) break;
          const items = parsed.data || [];
          if (items.length === 0) break;
          allItems.push(...items);
          if (items.length < 50) break;
          page++;
        }
      } catch (err) {
        if (scope) throw err;
        log.warn(`[preview] TD 拉取版本 ${v} 失败: ${err.message}`);
      }

      // 严重性映射
      const severityMap = { severity1: 'P1', severity2: 'P2', severity3: 'P3', severity4: 'P4' };
      const useDefaultCreators = sessionState.default_filters?.creators?.length > 0;
      const filteredItems = useDefaultCreators
        ? allItems.filter(r => sessionState.default_filters.creators.includes(r.creator))
        : allItems;

      // 统计
      for (const item of filteredItems) {
        const sevName = severityMap[item.severity] || item.severity;
        if (sevName === 'P1') versionData[v].newP1Count++;
        versionData[v].totalP1Count++;
      }

      // 填入问题列表
      versionData[v].newIssues = filteredItems.map((item, idx) => ({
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

      // 自动生成一句话进展
      const d = versionData[v];
      d.summary = `本周新增P1问题${d.newP1Count}个，累计有效P1问题${d.totalP1Count}个。回归闭环问题${d.closedCount}个。`;
    }

    // TD 趋势截图（可选，异步不阻塞）
    const trendScreenshots = {};
    for (const v of trimmedVersions) {
      try {
        const screenshotResult = await captureTDScreenshot(v, startDate, sessionState, req.productCode);
        if (screenshotResult) {
          trendScreenshots[v] = screenshotResult.url;
          versionData[v].trendImageUrl = screenshotResult.url;
        }
      } catch (err) {
        log.warn(`[preview] TD 趋势截图版本 ${v} 失败: ${err.message}`);
      }
    }

    // 构建 HTML
    const html = buildWeeklyReportHtml({
      versions: Object.values(versionData),
      startDate,
      generatedAt: new Date().toLocaleString('zh-CN'),
    });

    res.json({ success: true, html, versions: trimmedVersions });
  } catch (error) {
    log.error('[preview]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 用 Playwright 打开 TD 平台页面截图（趋势图）
 * @param {string} version - 版本名
 * @param {string} startDate - 开始日期
 * @param {object} sessionState - TD session 状态
 * @returns {{ url: string, filename: string } | null}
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

    // 设置 TD 认证 cookie
    if (sessionState.cookie?.value) {
      await context.addCookies([{
        name: sessionState.cookie.key || 'ep_jwt_token',
        value: sessionState.cookie.value,
        domain: 'td.sangfor.com',
        path: '/',
      }]);
    }

    const page = await context.newPage();

    // 访问 TD 平台问题列表页（带版本和日期筛选）
    const listUrl = `https://td.sangfor.com/defect?keyword=&version=${encodeURIComponent(version)}&startDate=${encodeURIComponent(startDate)}`;
    await page.goto(listUrl, { waitUntil: 'networkidle', timeout: 30000 });

    // 等待列表加载
    await page.waitForTimeout(2000);

    // 截取问题列表区域
    const screenshotBuffer = await page.screenshot({ fullPage: false, type: 'png' });
    await browser.close();

    // 保存截图
    const reportDir = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';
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
 * POST /api/weekly-report/td-screenshot
 *
 * Body: { version, startDate }
 */
router.post('/api/weekly-report/td-screenshot', async (req, res) => {
  try {
    const { version, startDate } = req.body;
    if (!version) {
      return res.status(400).json({ error: 'version 参数不能为空' });
    }
    if (!startDate) {
      return res.status(400).json({ error: 'startDate 参数不能为空' });
    }

    const sessionFile = path.join(__dirname, '../../config/td_session.json');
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
 * HTML 截图接口（与日报共享，额外提供周报路径）
 * POST /api/weekly-report/screenshot
 */
router.post('/api/weekly-report/screenshot', async (req, res) => {
  try {
    const { html, title } = req.body;
    if (!html) {
      return res.status(400).json({ error: 'html 参数不能为空' });
    }

    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.setContent(html, { waitUntil: 'networkidle' });

    const screenshotBuffer = await page.screenshot({ fullPage: true, type: 'png' });
    await browser.close();

    const reportDir = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';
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
        `INSERT INTO report_info (report_id, filename, name, source, file_size, content_type, product_code)
         VALUES (?, ?, ?, 'weekly_screenshot', ?, 'image/png', ?)`,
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

// ==================== 保留旧接口（兼容） ====================

/**
 * 获取周报模版字段结构
 * GET /api/weekly-report/template-fields
 */
router.get('/api/weekly-report/template-fields', async (req, res) => {
  try {
    const fields = {
      versions: [
        {
          name: '',
          priority: '',
          summary: '',
          newP1Count: 0,
          totalP1Count: 0,
          closedCount: 0,
          testingFeatures: '',
          blockingPoints: [],
          trendDescription: '',
          trendImageUrl: '',
          newIssues: [],
          executingItems: [],
        }
      ],
      common: {
        executePlans: '',
        executingItems: [],
      }
    };
    res.json({ success: true, fields });
  } catch (error) {
    log.error('[template-fields]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

// ==================== HTML 构建 ====================

const { escapeHtml, severityColor } = require('../utils/format');

/**
 * 构建周报 HTML 文档
 * @param {object} params
 * @param {Array} params.versions - 版本数据数组
 * @param {string} params.startDate - 计时开始日期
 * @param {string} params.generatedAt - 生成时间
 * @returns {string} 完整 HTML 文档
 */
function buildWeeklyReportHtml({ versions, startDate, generatedAt }) {
  const todayStr = new Date().toLocaleDateString('zh-CN');

  // 版本头部摘要
  const versionSummaries = versions.map((v, vIdx) => `
    <div class="version-summary">
      <h2 class="version-title" style="margin:0;padding:8px 0;font-size:16px;color:#1e3a5f">
        <span class="editable" contenteditable="true" data-field="versions.${vIdx}.name">${escapeHtml(v.name)}</span>（<span class="editable" contenteditable="true" data-field="versions.${vIdx}.priority">${escapeHtml(v.priority || '高优先级')}</span>）
      </h2>
      <p style="margin:4px 0 12px;font-size:13px;line-height:1.6">
        <span class="editable" contenteditable="true" data-field="versions.${vIdx}.summary">${escapeHtml(v.summary)}</span>
      </p>
    </div>
  `).join('\n');

  // 阻塞点表格
  const blockingTables = versions.map((v, vIdx) => {
    const rows = v.blockingPoints && v.blockingPoints.length > 0
      ? v.blockingPoints.map((bp, bpIdx) => `<tr>
          <td>${bpIdx + 1}</td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.blocking">${escapeHtml(bp.blocking || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.impact">${escapeHtml(bp.impact || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.owner">${escapeHtml(bp.owner || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.duration">${escapeHtml(bp.duration || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.current">${escapeHtml(bp.current || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.${bpIdx}.notes">${escapeHtml(bp.notes || '')}</div></td>
        </tr>`).join('\n')
      : `<tr>
          <td>1</td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.0.blocking"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.0.impact"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.0.owner"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.0.duration"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.0.current"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.blockingPoints.0.notes"></div></td>
        </tr>`;

    return `
    <div class="subsection" style="margin-bottom:16px">
      <h3 style="font-size:14px;color:#334155;margin:0 0 8px;padding:6px 0;border-bottom:1px solid #cbd5e1">${escapeHtml(v.name)}</h3>
      <table>
        <thead>
          <tr><th style="width:40px">#</th><th>阻塞点</th><th>阻塞影响</th><th>责任人</th><th>阻塞时长</th><th>当前情况</th><th>备注</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  }).join('\n');

  // 问题概览
  const issueOverview = versions.map((v, vIdx) => {
    // 趋势截图
    const trendImageHtml = v.trendImageUrl
      ? `<div style="margin:8px 0 16px;text-align:center"><img src="${v.trendImageUrl}" style="max-width:100%;border:1px solid #e2e8f0;border-radius:4px" alt="TD趋势图"></div>`
      : '';

    // 问题表格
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
      : `<tr>
          <td>1</td>
          <td></td><td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.0.summary"></div></td>
          <td></td><td></td><td></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.0.module"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.0.team"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.newIssues.0.assignee"></div></td>
        </tr>`;

    return `
    <div class="subsection" style="margin-bottom:20px">
      <h3 style="font-size:14px;color:#334155;margin:0 0 8px;padding:6px 0;border-bottom:1px solid #cbd5e1">${escapeHtml(v.name)}</h3>

      <h4 style="font-size:13px;color:#475569;margin:12px 0 6px">问题发现趋势</h4>
      <p style="font-size:13px;line-height:1.6;margin:0 0 8px">
        <span class="editable" contenteditable="true" data-field="versions.${vIdx}.trendDescription">${escapeHtml(v.trendDescription)}</span>
      </p>
      ${trendImageHtml}

      <h4 style="font-size:13px;color:#475569;margin:12px 0 6px">近一周期新问题 (${(v.newIssues || []).length} 条)</h4>
      <table>
        <thead>
          <tr><th style="width:40px">#</th><th style="width:100px">编号</th><th>概要描述</th><th style="width:50px">严重性</th><th style="width:70px">创建人</th><th style="width:60px">状态</th><th>功能模块</th><th>团队</th><th>当前处理人</th></tr>
        </thead>
        <tbody>${issueRows}</tbody>
      </table>
    </div>`;
  }).join('\n');

  // 测试执行
  const executionTables = versions.map((v, vIdx) => {
    const rows = v.executingItems && v.executingItems.length > 0
      ? v.executingItems.map((ei, eIdx) => `<tr>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.category">${escapeHtml(ei.category || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.items">${escapeHtml(ei.items || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.plan">${escapeHtml(ei.plan || '')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.isBlocking">${escapeHtml(ei.isBlocking || '否')}</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.${eIdx}.notes">${escapeHtml(ei.notes || '')}</div></td>
        </tr>`).join('\n')
      : `<tr>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.0.category"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.0.items"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.0.plan"></div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.0.isBlocking">否</div></td>
          <td><div class="editable" contenteditable="true" data-field="versions.${vIdx}.executingItems.0.notes"></div></td>
        </tr>`;

    return `
    <div class="subsection" style="margin-bottom:16px">
      <h3 style="font-size:14px;color:#334155;margin:0 0 8px;padding:6px 0;border-bottom:1px solid #cbd5e1">${escapeHtml(v.name)}</h3>
      <table>
        <thead>
          <tr><th>执行项类别</th><th>执行项</th><th>下一步计划</th><th style="width:70px">是否阻塞</th><th>备注</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>周报 ${todayStr}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, "Microsoft YaHei", Arial, sans-serif; font-size: 13px; color: #333; background: #fff; padding: 20px; }
  .report-container { max-width: 1100px; margin: 0 auto; }

  .report-header { background: linear-gradient(135deg, #1e3a5f 0%, #2d5a87 100%); color: white; padding: 24px 28px; border-radius: 8px 8px 0 0; }
  .report-header h1 { font-size: 22px; font-weight: 700; margin-bottom: 8px; }
  .report-header .meta { font-size: 13px; opacity: 0.85; line-height: 1.6; }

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
    <h1>周报</h1>
    <div class="meta">
      <div>计时开始日期：${startDate}</div>
      <div>报告生成时间：${generatedAt}</div>
    </div>
  </div>

  <div class="report-body">
    <!-- 版本进展摘要 -->
    <div class="section">
      <div class="section-title">版本进展</div>
      ${versionSummaries}
    </div>

    <!-- 测试阻塞点 -->
    <div class="section">
      <div class="section-title">测试阻塞点</div>
      ${blockingTables}
    </div>

    <!-- 问题概览 -->
    <div class="section">
      <div class="section-title">一、发现问题概览（所有责任团队）</div>
      ${issueOverview}
    </div>

    <!-- 测试执行 -->
    <div class="section">
      <div class="section-title">二、测试执行</div>
      <h3 style="font-size:14px;color:#334155;margin:0 0 8px;padding:6px 0;border-bottom:1px solid #cbd5e1">执行计划</h3>
      <div style="font-size:13px;line-height:1.6;margin:0 0 16px">
        <div class="editable" contenteditable="true" data-field="executePlans">详细执行计划见：</div>
      </div>
      <h3 style="font-size:14px;color:#334155;margin:16px 0 8px;padding:6px 0;border-bottom:1px solid #cbd5e1">正在执行</h3>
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
