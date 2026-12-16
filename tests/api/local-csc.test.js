'use strict';

const path = require('path');

// Mock config
jest.mock('../../config', () => ({
  loadLocalCscConfig: () => ({
    enabled: true,
    csc_path: '/usr/local/nodejs/bin/csc',
    cwd: '/root/workspace/dfx-ops-console',
    assistant_home: '/tmp/test-assistant-home',
    api_base: 'http://localhost:80',
    timeout_ms: 60000
  })
}));

// Mock logger
jest.mock('../../Service/utils/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() })
}));

const localCsc = require('../../Service/export_service/local_csc');

describe('local_csc service', () => {
  describe('buildPrompt()', () => {
    it('应在用户消息前拼接工号元信息头', () => {
      const prompt = localCsc.buildPrompt('hello', 'u12345');
      expect(prompt).toContain('u12345');
      expect(prompt).toContain('hello');
      expect(prompt).toMatch(/OPS_USER|当前操作用户工号/);
    });
  });

  describe('buildArgs()', () => {
    it('应包含 stream-json、settings 和 resume 选项', () => {
      const args = localCsc.buildArgs({ sessionId: 'sess-abc', settingsPath: '/tmp/test-assistant-home/.claude/settings.json' });
      expect(args).toContain('--output-format');
      expect(args).toContain('stream-json');
      expect(args).toContain('--verbose');
      expect(args).toContain('--settings');
      expect(args).toContain('/tmp/test-assistant-home/.claude/settings.json');
      expect(args).not.toContain('--dangerously-skip-permissions');
      expect(args).toContain('--resume');
      expect(args).toContain('sess-abc');
    });

    it('无 session 时不带 --resume', () => {
      const args = localCsc.buildArgs({ sessionId: null, settingsPath: '/tmp/test/settings.json' });
      expect(args).not.toContain('--resume');
    });
  });

  describe('buildEnv()', () => {
    it('注入 HOME/CLAUDE_CONFIG_DIR/OPS_USER/OPS_API_BASE/OPS_DB_RO_DSN', () => {
      const env = localCsc.buildEnv({
        user: 'u999',
        assistantHome: '/tmp/test-assistant-home',
        apiBase: 'http://localhost:80',
        dbRoDsn: 'ops_assistant_ro:pwd@localhost/dfx_ops_console'
      });
      expect(env.HOME).toBe('/tmp/test-assistant-home');
      expect(env.CLAUDE_CONFIG_DIR).toBe('/tmp/test-assistant-home/.claude');
      expect(env.OPS_USER).toBe('u999');
      expect(env.OPS_API_BASE).toBe('http://localhost:80');
      expect(env.OPS_DB_RO_DSN).toBe('ops_assistant_ro:pwd@localhost/dfx_ops_console');
    });

    it('dbRoDsn 缺省时 OPS_DB_RO_DSN 为空字符串', () => {
      const env = localCsc.buildEnv({ user: 'u999', assistantHome: '/tmp/x', apiBase: 'http://localhost:80' });
      expect(env.OPS_DB_RO_DSN).toBe('');
    });
  });

  describe('parseStreamEvent()', () => {
    it('解析 assistant 事件返回 content', () => {
      const evt = localCsc.parseStreamEvent({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'hi' }] }
      });
      expect(evt.content).toBe('hi');
    });

    it('解析 result 事件返回 sessionId + done', () => {
      const evt = localCsc.parseStreamEvent({
        type: 'result',
        subtype: 'success',
        session_id: 'sess-xyz'
      });
      expect(evt.sessionId).toBe('sess-xyz');
      expect(evt.done).toBe(true);
    });

    it('result 事件 subtype 为 session_state_changed 时不标记 done（避免提前 kill 进程）', () => {
      const evt = localCsc.parseStreamEvent({
        type: 'result',
        subtype: 'session_state_changed',
        session_id: 'sess-xyz'
      });
      expect(evt.sessionId).toBe('sess-xyz');
      expect(evt.done).toBeUndefined();
    });

    it('非关心事件返回 null', () => {
      const evt = localCsc.parseStreamEvent({ type: 'system', subtype: 'init' });
      expect(evt).toBeNull();
    });
  });
});
