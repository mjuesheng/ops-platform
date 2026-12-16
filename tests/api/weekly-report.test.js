'use strict';

const request = require('supertest');
const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');

jest.mock('../../Service/export_service', () => ({
  opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null }
}));

jest.mock('../../config', () => ({
  getApiPort: () => 8099,
  setDebugMode: jest.fn(),
  getLocalIp: () => '127.0.0.1',
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
  getReportDir: () => '/tmp/test-reports',
  getMaxReportSizeMB: () => 50,
  loadWeeklyReportConfig: () => ({
    template_dir: '/tmp/test-weekly-templates',
    default_template: '周报模版.docx'
  }),
  saveWeeklyReportConfig: jest.fn(),
  clearWeeklyReportConfigCache: jest.fn()
}));

jest.mock('playwright', () => ({
  chromium: {
    launch: jest.fn().mockRejectedValue(new Error('Playwright not available in test'))
  }
}));

const weeklyReport = require('../../Service/dfx_platform/weekly_report');

describe('weekly-report 模块', () => {
  let app;
  let mockPool;
  let templateDir;

  beforeAll(() => {
    app = express();
    app.use(express.json({ limit: '10mb' }));

    mockPool = {
      query: jest.fn().mockResolvedValue([[]]),
      execute: jest.fn()
    };

    // 创建临时模板目录和默认模板
    templateDir = '/tmp/test-weekly-templates';
    if (!fs.existsSync(templateDir)) {
      fs.mkdirSync(templateDir, { recursive: true });
    }
    const defaultTemplate = path.join(templateDir, '周报模版.docx');
    if (!fs.existsSync(defaultTemplate)) {
      fs.writeFileSync(defaultTemplate, Buffer.from('PK', 'utf8')); // dummy .docx header
    }

    weeklyReport.init(mockPool);
    app.use(weeklyReport.init(mockPool));
  });

  afterAll(() => {
    // 清理临时目录
    if (fs.existsSync(templateDir)) {
      fs.rmSync(templateDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockPool.query.mockResolvedValue([[]]);
  });

  // ==================== 模板列表 ====================

  describe('GET /api/weekly-report/templates', () => {
    it('should return templates list with default marked', async () => {
      const res = await request(app).get('/api/weekly-report/templates');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.templates).toBeDefined();
      expect(Array.isArray(res.body.templates)).toBe(true);
      expect(res.body.default).toBe('周报模版.docx');
    });

    it('should include default template with isDefault=true', async () => {
      const res = await request(app).get('/api/weekly-report/templates');
      const defaultTpl = res.body.templates.find(t => t.isDefault);
      expect(defaultTpl).toBeDefined();
      expect(defaultTpl.filename).toBe('周报模版.docx');
    });
  });

  // ==================== 模板字段 ====================

  describe('GET /api/weekly-report/template-fields', () => {
    it('should return field structure', async () => {
      const res = await request(app).get('/api/weekly-report/template-fields');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.fields).toBeDefined();
    });
  });

  // ==================== 预览接口验证 ====================

  describe('POST /api/weekly-report/preview', () => {
    it('should return 400 without versions', async () => {
      const res = await request(app)
        .post('/api/weekly-report/preview')
        .send({ startDate: '2026-06-03' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('版本');
    });

    it('should return 400 with empty array versions', async () => {
      const res = await request(app)
        .post('/api/weekly-report/preview')
        .send({ startDate: '2026-06-03', versions: [] });
      expect(res.status).toBe(400);
    });

    it('should return 400 with whitespace-only versions', async () => {
      const res = await request(app)
        .post('/api/weekly-report/preview')
        .send({ startDate: '2026-06-03', versions: ['   ', ''] });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('版本名称不能为空');
    });

    it('should return 400 without startDate', async () => {
      const res = await request(app)
        .post('/api/weekly-report/preview')
        .send({ versions: ['HCI6.11.6'] });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('日期');
    });

    it('should return 400 when TD not logged in', async () => {
      // 临时移除 td_session.json 使其不存在
      const sessionFile = path.join(__dirname, '../../config/td_session.json');
      const backup = fs.existsSync(sessionFile) ? fs.readFileSync(sessionFile) : null;
      if (backup) fs.renameSync(sessionFile, sessionFile + '.bak');

      const res = await request(app)
        .post('/api/weekly-report/preview')
        .send({ startDate: '2026-06-03', versions: ['HCI6.11.6'] });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('TD 未登录');

      if (backup) fs.renameSync(sessionFile + '.bak', sessionFile);
    });

    it('should return 400 for non-existent template', async () => {
      // 创建临时 session 文件
      const sessionFile = path.join(__dirname, '../../config/td_session.json');
      const sessionData = { cookie: { value: 'test' }, default_filters: {} };
      const existed = fs.existsSync(sessionFile);
      if (!existed) fs.writeFileSync(sessionFile, JSON.stringify(sessionData));

      const res = await request(app)
        .post('/api/weekly-report/preview')
        .send({ startDate: '2026-06-03', versions: ['HCI6.11.6'], template_name: 'nonexistent.docx' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('不存在');

      if (!existed && fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
    });
  });

  // ==================== TD 截图 ====================

  describe('POST /api/weekly-report/td-screenshot', () => {
    it('should return 400 without version', async () => {
      const res = await request(app)
        .post('/api/weekly-report/td-screenshot')
        .send({ startDate: '2026-06-03' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('version');
    });

    it('should return 400 without startDate', async () => {
      const res = await request(app)
        .post('/api/weekly-report/td-screenshot')
        .send({ version: 'HCI6.11.6' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('startDate');
    });
  });

  // ==================== HTML 截图 ====================

  describe('POST /api/weekly-report/screenshot', () => {
    it('should return 400 without html', async () => {
      const res = await request(app)
        .post('/api/weekly-report/screenshot')
        .send({ title: 'test' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('html');
    });
  });

  // ==================== 模板上传 ====================

  describe('POST /api/weekly-report/template-upload', () => {
    it('should return 400 without file', async () => {
      const res = await request(app)
        .post('/api/weekly-report/template-upload');
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('模板文件');
    });

    it('should reject non-docx file extension', async () => {
      const tmpFile = path.join(os.tmpdir(), 'test_template.txt');
      fs.writeFileSync(tmpFile, 'not a docx');
      const res = await request(app)
        .post('/api/weekly-report/template-upload')
        .attach('template', tmpFile);
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('docx');
      fs.unlinkSync(tmpFile);
    });
  });
});
