'use strict';

const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

const configuration = '/api/platform-monitor/configuration';

async function withSettingsServer(callback) {
    const app = express();
    const root = path.resolve(__dirname, '../../Web_UI');
    app.use(express.json());
    app.use(express.static(root));
    app.get('/', (_request, response) => response.sendFile(path.join(root, 'app.html')));
    app.get('/api/platform-products', (_request, response) => response.json({ items: [] }));
    app.use('/api', (_request, response) => response.json({ success: true, data: [] }));

    const server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
        await callback('http://127.0.0.1:' + server.address().port);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

test('系统设置保存监控接入地址、恢复默认并测试已生效的连接', async ({ page }) => {
    await withSettingsServer(async base => {
        const fallback = { prometheus_url: 'http://prometheus.test:9090', console_url: 'http://console.test:8081' };
        const saved = {};
        const writes = [];
        let probes = 0;
        await page.route('**' + configuration, route => {
            if (route.request().method() === 'PUT') {
                const body = route.request().postDataJSON();
                writes.push(body);
                Object.assign(saved, body);
            }
            const source = { prometheus_url: saved.prometheus_url ? 'saved' : 'environment',
                console_url: saved.console_url ? 'saved' : 'file' };
            return route.fulfill({ json: {
                prometheus_url: saved.prometheus_url || fallback.prometheus_url,
                console_url: saved.console_url || fallback.console_url,
                source
            } });
        });
        await page.route('**' + configuration + '/test', route => {
            expect(route.request().method()).toBe('POST');
            expect(route.request().postDataJSON()).toEqual({});
            probes += 1;
            return route.fulfill({ json: {
                prometheus: { ok: true, message: '数据源连接正常' },
                console: { ok: false, message: '监控平台不可达' }
            } });
        });

        await page.goto(base + '/#/settings');
        await page.getByRole('button', { name: '监控接入', exact: true }).click();
        await expect(page).toHaveURL(/#\/settings\?tab=monitor$/);
        const panel = page.getByRole('region', { name: '监控数据源与接入地址' });
        const prometheus = panel.getByLabel('数据源地址（Prometheus）');
        const consoleUrl = panel.getByLabel('监控平台地址（ACG console）');
        await expect(prometheus).toHaveAttribute('placeholder', fallback.prometheus_url);
        await expect(panel.getByText('当前使用服务端配置文件：' + fallback.console_url)).toBeVisible();

        await prometheus.fill('file:///etc/passwd');
        await panel.getByRole('button', { name: '保存配置' }).click();
        await expect(panel.getByRole('status')).toContainText('请输入有效的');
        expect(writes).toHaveLength(0);
        await prometheus.fill('https://new-prometheus.test');
        await consoleUrl.fill('https://new-console.test');
        await panel.getByRole('button', { name: '保存配置' }).click();
        await expect(panel.getByRole('status')).toContainText('配置已保存');
        expect(writes).toEqual([{ prometheus_url: 'https://new-prometheus.test', console_url: 'https://new-console.test' }]);

        await consoleUrl.fill('https://unsaved-console.test');
        await panel.getByRole('button', { name: '测试当前连接' }).click();
        await expect(panel.getByText('通过：数据源连接正常')).toBeVisible();
        await expect(panel.getByText('失败：监控平台不可达')).toBeVisible();
        expect(probes).toBe(1);
        expect(writes).toHaveLength(1);

        await consoleUrl.fill('');
        await panel.getByRole('button', { name: '保存配置' }).click();
        await expect(consoleUrl).toHaveAttribute('placeholder', fallback.console_url);
        expect(writes[1]).toEqual({ prometheus_url: 'https://new-prometheus.test', console_url: '' });
        await page.reload();
        await expect(prometheus).toHaveValue('https://new-prometheus.test');
    });
});

test('监控接入未登录时提供平台登录并限制非管理员操作', async ({ page }) => {
    await withSettingsServer(async base => {
        let status = 401;
        await page.route('**' + configuration, route => route.fulfill({ status, json: { error: 'fixture' } }));
        await page.route('**/api/auth/test-login', route => {
            status = 403;
            return route.fulfill({ json: { success: true } });
        });
        await page.goto(base + '/#/settings');
        await page.getByRole('button', { name: '监控接入', exact: true }).click();
        const panel = page.getByRole('region', { name: '监控数据源与接入地址' });
        await expect(panel.getByRole('status')).toContainText('登录后可管理监控接入配置');
        await expect(panel.getByRole('button', { name: '保存配置' })).toBeHidden();
        await panel.getByRole('button', { name: '登录平台' }).click();
        await expect(page).toHaveURL(/#\/settings\?tab=monitor$/);
        await expect(panel.getByRole('status')).toContainText('需要平台管理员权限');
        await expect(panel.getByRole('button', { name: '登录平台' })).toBeHidden();
        await expect(panel.getByRole('button', { name: '保存配置' })).toBeHidden();
    });
});
