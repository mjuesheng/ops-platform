const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests/e2e',
  timeout: 30000,
  expect: { timeout: 5000 },

  use: {
    baseURL: 'http://localhost:80',
    headless: true,
    viewport: { width: 1280, height: 720 }
  },

  projects: [
    {
      name: 'chromium',
      use: {
        launchOptions: {
          // 本机没有 playwright 自带的 chromium headless shell，
          // 用系统 chromium；上游环境同理，避免为了跑 E2E 再下一份浏览器。
          executablePath: process.env.PW_CHROMIUM_PATH || '/usr/bin/chromium',
          args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
        }
      }
    }
  ],

  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'tests/e2e/report' }]
  ]
});