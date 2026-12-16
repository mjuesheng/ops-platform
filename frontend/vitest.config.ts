import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

/**
 * 前端单测配置。
 *
 * 为什么单独一份而不是塞进 vite.config.mjs：
 * vite.config.mjs 是生产构建配置（outDir 指向 ../Web_UI/console-assets），
 * 多一个 test 字段会让构建配置和测试配置互相牵制。分开更清楚。
 */
export default defineConfig({
  plugins: [vue()],
  test: {
    // 组件要跑在 DOM 里
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.{ts,js}'],
    // 只统计我们自己写的代码
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.{ts,vue}'],
      exclude: ['src/**/*.{test,spec}.{ts,js}', 'src/legacy.d.ts'],
    },
  },
});
