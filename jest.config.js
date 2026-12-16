module.exports = {
  testEnvironment: 'node',
  // 只收 jest 风格的 *.test.js。
  // tests/*.node.cjs、tests/*.test.cjs 用的是 node:test 运行器（还依赖 node:sqlite），
  // 跑法见 package.json 的 test:node 脚本，不要塞进 jest。
  testMatch: ['**/tests/**/*.test.js'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
  collectCoverageFrom: [
    'Service/api_server/**/*.js',
    '!Service/api_server/server.js',
    'Service/dfx_platform/**/*.js'
  ],
  coverageDirectory: 'coverage',
  // 覆盖率棘轮（阶段 0.3）：2026-12-08 实测基线
  //   语句 34.62% / 分支 31.37% / 函数 36.92% / 行 35.89%
  // 门槛取整并留约 0.6 个百分点的余量，只许往上调，不许为了过关往下调。
  coverageThreshold: {
    global: {
      statements: 34,
      branches: 31,
      functions: 36,
      lines: 35
    }
  },
  testTimeout: 10000,
  verbose: true,
  modulePathIgnorePatterns: ['<rootDir>/node_modules/'],
  // 排除脚本型 E2E 用例（无 describe/it，非 jest 用例，运行方式见 tests/e2e）
  testPathIgnorePatterns: ['/node_modules/', 'tests/e2e/monitor-enable.test.js']
};
