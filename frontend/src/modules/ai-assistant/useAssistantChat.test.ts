import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SSE_IDLE_TIMEOUT_MS } from './aiAssistantModel';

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
