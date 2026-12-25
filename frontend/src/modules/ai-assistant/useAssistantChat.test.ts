import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SSE_IDLE_TIMEOUT_MS, aiProductStorageKey } from './aiAssistantModel';

const api = vi.hoisted(() => ({
  clearAiSession: vi.fn(),
  getAiConfig: vi.fn(),
  getClientIp: vi.fn(),
  postAiChatStream: vi.fn(),
}));
vi.mock('../../api/aiAssistant', () => api);

import { readSseChunk, useAssistantChat } from './useAssistantChat';

const encoder = new TextEncoder();

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useAssistantChat · SSE 流资源释放', () => {
  it('读取空闲超时时取消 reader 并拒绝', async () => {
    vi.useFakeTimers();
    const reader = {
      read: vi.fn(() => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {})),
      cancel: vi.fn(() => Promise.resolve()),
      releaseLock: vi.fn(),
    };
    const pending = readSseChunk(reader as unknown as ReadableStreamDefaultReader<Uint8Array>);
    const rejection = expect(pending).rejects.toThrow('AI 响应超时（5 分钟无数据）');
    await vi.advanceTimersByTimeAsync(SSE_IDLE_TIMEOUT_MS);
    await rejection;
    expect(reader.cancel).toHaveBeenCalledWith('AI 响应超时（5 分钟无数据）');
  });

  it('回复结束后取消并释放 reader、复位 loading 状态', async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: encoder.encode('data: {"content":"你好"}\n\n'),
        })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn(() => Promise.resolve()),
      releaseLock: vi.fn(),
    };
    api.postAiChatStream.mockResolvedValue({
      ok: true,
      status: 200,
      body: { getReader: () => reader },
    });
    const chat = useAssistantChat();
    chat.draft.value = '你好';
    await chat.sendMessage();
    expect(reader.cancel).toHaveBeenCalled();
    expect(reader.releaseLock).toHaveBeenCalled();
    expect(chat.isLoading.value).toBe(false);
    expect(chat.messages.value.map((item) => item.content)).toEqual(['你好', '你好']);
  });
});


describe('useAssistantChat · SSE 分块多字节字符解码', () => {
  it('跨 chunk 的 UTF-8 多字节字符不被破坏', async () => {
    const payload = encoder.encode('data: {"content":"你好"}\n\n');
    // 把「你」的 3 字节拆到两个分块里
    const cut = 'data: {"content":"'.length + 2;
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({ done: false, value: payload.slice(0, cut) })
        .mockResolvedValueOnce({ done: false, value: payload.slice(cut) })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn(() => Promise.resolve()),
      releaseLock: vi.fn(),
    };
    api.postAiChatStream.mockResolvedValue({ ok: true, status: 200, body: { getReader: () => reader } });
    const chat = useAssistantChat();
    chat.draft.value = '你好';
    await chat.sendMessage();
    expect(chat.messages.value.map((m) => m.content)).toEqual(['你好', '你好']);
    expect(chat.messages.value[1].content).not.toContain('\uFFFD');
  });

  it('流结束时没有换行结尾的尾行也会被解析', async () => {
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({ done: false, value: encoder.encode('data: {"content":"尾行"}') })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn(() => Promise.resolve()),
      releaseLock: vi.fn(),
    };
    api.postAiChatStream.mockResolvedValue({ ok: true, status: 200, body: { getReader: () => reader } });
    const chat = useAssistantChat();
    chat.draft.value = '尾行';
    await chat.sendMessage();
    expect(chat.messages.value.map((m) => m.content)).toEqual(['尾行', '尾行']);
  });
});

describe('useAssistantChat · 清除对话使在途回复失效', () => {
  it('流式回复期间清除对话：回复不再写回消息与历史，loading 立即复位', async () => {
    api.clearAiSession.mockResolvedValue({});
    let resolveRead!: (value: ReadableStreamReadResult<Uint8Array>) => void;
    const reader = {
      read: vi.fn()
        .mockImplementationOnce(() => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => { resolveRead = resolve; }))
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn(() => Promise.resolve()),
      releaseLock: vi.fn(),
    };
    api.postAiChatStream.mockResolvedValue({ ok: true, status: 200, body: { getReader: () => reader } });
    const chat = useAssistantChat();
    chat.draft.value = '你好';
    const pending = chat.sendMessage();
    await Promise.resolve();
    await Promise.resolve();
    expect(api.postAiChatStream).toHaveBeenCalledTimes(1);
    expect(chat.isLoading.value).toBe(true);
    chat.clearConversation();
    expect(chat.isLoading.value).toBe(false);
    resolveRead({ done: false, value: encoder.encode('data: {"content":"迟到的回复"}\n\n') });
    await pending;
    expect(chat.messages.value).toEqual([]);
    expect(chat.streamingContent.value).toBeNull();
    expect(chat.loadingBubble.value).toBe(false);
    expect(localStorage.getItem(aiProductStorageKey('ai-chat-history-platform_builtin'))).toBeNull();
  });
});

describe('useAssistantChat · 巡检消息队列', () => {
  it('只移除当前助手匹配的队列项，其他助手的待发消息保留', async () => {
    localStorage.setItem('ops_tc_switch_agent', 'agent-a');
    localStorage.setItem('ops_testclaw_messages', JSON.stringify([
      { agentId: 'agent-a', messages: [{ role: 'user', content: '给 A 的巡检' }], alreadySent: true },
      { agentId: 'agent-b', messages: [{ role: 'user', content: '给 B 的巡检' }] },
    ]));
    const chat = useAssistantChat();
    await chat.loadChatHistory();
    expect(chat.messages.value.map((m) => m.content))
      .toEqual(['给 A 的巡检', '（巡检已下发，请等待报告推送回来）']);
    const left = JSON.parse(localStorage.getItem('ops_testclaw_messages') || '[]');
    expect(left).toHaveLength(1);
    expect(left[0].agentId).toBe('agent-b');
  });

  it('匹配项全部处理后队列键被清空', async () => {
    localStorage.setItem('ops_tc_switch_agent', 'agent-a');
    localStorage.setItem('ops_testclaw_messages', JSON.stringify([
      { agentId: 'agent-a', messages: [{ role: 'user', content: '给 A 的巡检' }], alreadySent: true },
    ]));
    const chat = useAssistantChat();
    await chat.loadChatHistory();
    expect(localStorage.getItem('ops_testclaw_messages')).toBeNull();
  });
});

describe('useAssistantChat · 切换助手后旧队列流失效', () => {
  it('旧助手的队列流式回复不写入新助手会话与历史', async () => {
    localStorage.setItem('ops_tc_switch_agent', 'agent-a');
    localStorage.setItem('ops_testclaw_messages', JSON.stringify([
      { agentId: 'agent-a', messages: [{ role: 'user', content: '巡检任务' }] },
    ]));
    let resolveRead!: (value: ReadableStreamReadResult<Uint8Array>) => void;
    const reader = {
      read: vi.fn()
        .mockImplementationOnce(() => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => { resolveRead = resolve; }))
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel: vi.fn(() => Promise.resolve()),
      releaseLock: vi.fn(),
    };
    api.postAiChatStream.mockResolvedValue({ ok: true, status: 200, body: { getReader: () => reader } });
    const chat = useAssistantChat();
    const pending = chat.loadChatHistory();
    await Promise.resolve();
    await Promise.resolve();
    expect(api.postAiChatStream).toHaveBeenCalledTimes(1);
    chat.applyAgent('agent-b');
    resolveRead({ done: false, value: encoder.encode('data: {"content":"旧助手回复"}\n\n') });
    await pending;
    expect(chat.messages.value).toEqual([]);
    expect(chat.isLoading.value).toBe(false);
    expect(localStorage.getItem(aiProductStorageKey('ai-chat-history-agent-b'))).toBeNull();
  });
});
