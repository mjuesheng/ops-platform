/**
 * 邮件发送模块
 * 提供邮件发送接口，SMTP 配置从 config/mail.yaml 读取
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const logger = require('../utils/logger');
const log = logger.createLogger('mail');

const MAIL_CONFIG_PATH = path.join(__dirname, '../../config/mail.yaml');

/**
 * 发送邮件
 * POST /api/mail/send
 * Body: { to, subject, body, cc?, is_html? }
 */
router.post('/api/mail/send', async (req, res) => {
    try {
        const { to, subject, body, cc, is_html } = req.body;

        if (!to || !subject || !body) {
            return res.status(400).json({ success: false, message: '收件人、主题和正文不能为空' });
        }

        log.info(`[邮件] 发送邮件: to=${to}, subject=${subject}`);

        // 将正文写入临时文件，避免大内容或特殊字符通过命令行参数传递出错
        const bodyFile = path.join(os.tmpdir(), `mail_body_${Date.now()}.tmp`);
        fs.writeFileSync(bodyFile, body, 'utf-8');

        const args = [
            path.join(__dirname, '../../scripts/send_mail.py'),
            '--subject', subject,
            '--body-file', bodyFile,
            '--to', to,
            '--json'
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

        args.push('--config', MAIL_CONFIG_PATH);

        const result = await new Promise((resolve, reject) => {
            const py = spawn('python3', args);
            let stdout = '';
            let stderr = '';

            py.stdout.on('data', (data) => { stdout += data.toString(); });
            py.stderr.on('data', (data) => { stderr += data.toString(); });

            py.on('close', (code) => {
                // 清理临时文件
                try { fs.unlinkSync(bodyFile); } catch {}
                if (code === 0) {
                    try {
                        resolve(JSON.parse(stdout));
                    } catch {
                        resolve({ status: 'success', detail: stdout.trim() });
                    }
                } else {
                    let p = null;
                    try { p = JSON.parse(stdout); } catch { /* stdout 不是 JSON，退回 stderr */ }
                    reject(new Error((p && p.detail) || stderr || `python exit code ${code}`));
                }
            });

            py.on('error', (err) => {
                try { fs.unlinkSync(bodyFile); } catch {}
                reject(err);
            });
        });

        if (result.status === 'success' || result.status === 'dry_run') {
            res.json({ success: true, message: result.detail || '邮件发送成功' });
        } else {
            log.error('[邮件] 发送失败:', result.detail);
            res.json({ success: false, message: result.detail || '邮件发送失败' });
        }
    } catch (error) {
        log.error('[邮件] 发送失败:', error.message);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * 获取邮件配置（仅返回是否启用）
 * GET /api/mail/config
 */
router.get('/api/mail/config', (req, res) => {
    try {
        const yaml = require('js-yaml');
        const fs = require('fs');
        if (!fs.existsSync(MAIL_CONFIG_PATH)) {
            return res.json({ enabled: false });
        }
        const cfg = yaml.load(fs.readFileSync(MAIL_CONFIG_PATH, 'utf8'));
        res.json({
            enabled: cfg?.email?.enabled ?? false,
            smtp_host: cfg?.email?.smtp_host || '',
            from_addr: cfg?.email?.from_addr || ''
        });
    } catch (error) {
        res.json({ enabled: false });
    }
});

module.exports = { init: () => router };