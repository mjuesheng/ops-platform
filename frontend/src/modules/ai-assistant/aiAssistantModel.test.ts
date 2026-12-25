/**
 * AI 助手模型测试：
 *  - 维护跳转参数（src=el|sc、thread、prompt、anomaly）的解析与 hash 清理；
 *  - 运行时会话的父子分组、搜索过滤、排序与标题展示。
 */
import { describe, expect, it } from 'vitest';
import {
  childLabel,
  filterGroups,
  filteredSessions,
  groupSessions,
  orderSessions,
  pendingFromParams,
  runtimeMarkdown,
  sessionCid,
  sessionMatchesQuery,
  sessionTitle,
  stripPendingHash,
} from './aiAssistantModel';
import type { AiSessionRecord } from '../../api/aiAssistant';

const PARENT: AiSessionRecord = { id: 'p1', title: '198.51.100.12 巡检', state: 'stopped' };
const CHILD: AiSessionRecord = {
  id: 'c1',
  parentID: 'p1',
  title: '【子 Session 1】请分析稳定性问题，输出报告',
  state: 'stopped',
};
const CHILD2: AiSessionRecord = { id: 'c2', parentID: 'p1', title: '【子 Session 2】复核', state: 'stopped' };
const LONE: AiSessionRecord = { id: 'p2', title: '另一个主会话', state: 'stopped' };

describe('维护跳转 · pendingFromParams', () => {
  it('只有 src=el（无 thread 无 prompt）也返回 pending，并标 source=el', () => {
    const p = pendingFromParams({ src: 'el', prompt: '请使用经验管理技能修改' });
    expect(p).not.toBeNull();
    expect(p?.source).toBe('el');
  });

  it('src=el 但连 prompt 都没带，仍返回 pending', () => {
    const p = pendingFromParams({ src: 'el' });
    expect(p).not.toBeNull();
    expect(p?.source).toBe('el');
    expect(p?.threadId).toBeNull();
  });

  it('旧链接带 thread + src=el 时保留 threadId（apply 仍按名称定位）', () => {
    const p = pendingFromParams({ src: 'el', thread: 'cid-123', prompt: 'x' });
    expect(p?.threadId).toBe('cid-123');
    expect(p?.source).toBe('el');
  });

  it('src=sc：source=sc，与经验来源区分', () => {
    const p = pendingFromParams({ src: 'sc', thread: 'cid-sc', prompt: '请修改第 12 项' });
    expect(p?.source).toBe('sc');
    expect(p?.threadId).toBe('cid-sc');
  });

  it('无 src 无 thread 无 prompt（普通打开）返回 null', () => {
    expect(pendingFromParams({ tab: 'runtime' })).toBeNull();
  });

  it('审核弹窗跳转（anomaly）source 为空', () => {
    const p = pendingFromParams({ anomaly: '22', prompt: 'review' });
    expect(p?.source).toBeNull();
    expect(p?.anomalyId).toBe('22');
    expect(p?.label).toBe('审核异常 #22');
  });

  it('src 读取后从参数对象里摘掉，避免切标签时再次被消费', () => {
    const params: Record<string, string> = { src: 'el', prompt: 'x' };
    pendingFromParams(params);
    expect(params.src).toBeUndefined();
  });
});

describe('维护跳转 · stripPendingHash', () => {
  it('消费后摘掉 thread/prompt/anomaly/src，保留 tab', () => {
    const next = stripPendingHash('#ai-assistant?tab=runtime&thread=cid&prompt=x&src=el');
    expect(next).not.toBeNull();
    const q = new URLSearchParams(String(next).split('?')[1]);
    expect(q.has('thread')).toBe(false);
    expect(q.has('prompt')).toBe(false);
    expect(q.has('anomaly')).toBe(false);
    expect(q.has('src')).toBe(false);
    expect(q.get('tab')).toBe('runtime');
  });

  it('只有 src=el 也会触发清理，并补上默认 tab', () => {
    const next = stripPendingHash('#ai-assistant?src=el');
    expect(next).not.toBeNull();
    expect(String(next).includes('src')).toBe(false);
    expect(new URLSearchParams(String(next).split('?')[1]).get('tab')).toBe('runtime');
  });

  it('无 pending 参数时不做任何改写', () => {
    expect(stripPendingHash('#ai-assistant?tab=runtime')).toBeNull();
  });

  it('其它页面的 hash 不处理', () => {
    expect(stripPendingHash('#experience-library?src=el&prompt=x')).toBeNull();
  });
});

describe('运行时会话 · 分组与过滤', () => {
  it('按 parentID 挂子会话，父不在列表时子会话平铺到顶层', () => {
    const groups = groupSessions([PARENT, CHILD, CHILD2, LONE]);
    expect(groups.map((g) => g.session.id)).toEqual(['p1', 'p2']);
    expect(groups[0].children.map((c) => c.id)).toEqual(['c1', 'c2']);
    const orphan = groupSessions([CHILD]);
    expect(orphan).toHaveLength(1);
    expect(orphan[0].session.id).toBe('c1');
    expect(orphan[0].children).toEqual([]);
  });

  it('父会话命中：整组保留，子会话照常显示', () => {
    const groups = filterGroups(groupSessions([PARENT, CHILD, LONE]), '巡检');
    expect(groups).toHaveLength(1);
    expect(groups[0].session.id).toBe('p1');
    expect(groups[0].children.map((c) => c.id)).toEqual(['c1']);
  });

  it('只有子会话命中：父会话保留，仅留下命中的子会话', () => {
    const groups = filterGroups(groupSessions([PARENT, CHILD, CHILD2, LONE]), '复核');
    expect(groups).toHaveLength(1);
    expect(groups[0].session.id).toBe('p1');
    expect(groups[0].children.map((c) => c.id)).toEqual(['c2']);
  });

  it('按标题 / 会话 ID / 目录过滤', () => {
    expect(sessionMatchesQuery(PARENT, '巡检')).toBe(true);
    expect(sessionMatchesQuery(PARENT, 'p1')).toBe(true);
    expect(sessionMatchesQuery(PARENT, 'zzz')).toBe(false);
    expect(sessionMatchesQuery({ ...PARENT, directory: '/root/ops-a' }, 'ops-a')).toBe(true);
    expect(sessionMatchesQuery(PARENT, '')).toBe(true);
  });

  it('排序：当前会话固定在最前，其余按最近活跃倒序', () => {
    const a: AiSessionRecord = { id: 'a', last_active_at: 100 };
    const b: AiSessionRecord = { id: 'b', last_active_at: 300 };
    const c: AiSessionRecord = { id: 'c', last_active_at: 200 };
    expect(orderSessions([a, b, c], null).map((s) => s.id)).toEqual(['b', 'c', 'a']);
    expect(orderSessions([a, b, c], 'a').map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });

  it('filteredSessions 按分组顺序展开父会话与子会话', () => {
    const out = filteredSessions([LONE, CHILD2, PARENT, CHILD], '', null);
    expect(out.map((s) => s.id)).toEqual(['p2', 'p1', 'c2', 'c1']);
  });
});

describe('运行时会话 · 标题展示', () => {
  it('sessionCid / sessionTitle 兼容 id 与字段回退', () => {
    expect(sessionCid({ id: 'p1' })).toBe('p1');
    expect(sessionCid({ session_id: 's1' })).toBe('s1');
    expect(sessionCid({ cid: 'c1' })).toBe('c1');
    expect(sessionCid(null)).toBe('');
    expect(sessionTitle({ id: 'p1', title: '巡检' })).toBe('巡检');
    expect(sessionTitle({ id: 'p1', name: '名字' })).toBe('名字');
    expect(sessionTitle({ id: 'p1' })).toBe('p1');
  });

  it('子会话行内文字去掉【子 Session N】前缀，超过 40 字截断加省略号', () => {
    expect(childLabel(CHILD)).toBe('请分析稳定性问题，输出报告');
    const raw = '【子 Session 1】请分析稳定性问题，输出报告';
    expect(childLabel({ id: 'c1', title: raw })).toBe(raw.replace('【子 Session 1】', ''));
    const long = '【子 Session 1】' + '很长的标题'.repeat(20);
    const label = childLabel({ id: 'c1', title: long });
    expect(label.length).toBe(41);
    expect(label.endsWith('…')).toBe(true);
  });
});

describe('运行时会话 · Markdown 渲染', () => {
  it('表格渲染为 table 结构（与旧 aichatMarkdown 输出一致）', () => {
    const html = runtimeMarkdown('| 名称 | 值 |\n| --- | --- |\n| a | b |');
    expect(html).toBe(
      '<table><thead><tr><th>名称</th><th>值</th></tr></thead>'
      + '<tbody><tr><td>a</td><td>b</td></tr></tbody></table>',
    );
  });

  it('正文先转义再渲染，避免脚本注入', () => {
    const html = runtimeMarkdown('<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('带语言标识的围栏（```c#、```js title=x）正常渲染且不死循环', () => {
    expect(runtimeMarkdown('```c#\nvar a = 1;\n```'))
      .toBe('<pre data-lang="c#"><code class="lang-c#">var a = 1;</code></pre>');
    expect(runtimeMarkdown('```js title=x\nconst a = 1;\n```'))
      .toBe('<pre data-lang="js"><code class="lang-js">const a = 1;</code></pre>');
  });

  it('四个反引号围栏与空代码块仍按代码块输出', () => {
    expect(runtimeMarkdown('````text\ncode\n````'))
      .toBe('<pre data-lang="text"><code class="lang-text">code</code></pre>');
    expect(runtimeMarkdown('```\n```')).toBe('<pre><code></code></pre>');
  });

  it('无法闭合的围栏安全输出剩余内容，不丢行也不卡死', () => {
    const html = runtimeMarkdown('```js\nconst a = 1;\nstill code');
    expect(html).toContain('<pre data-lang="js"><code class="lang-js">');
    expect(html).toContain('const a = 1;');
    expect(html).toContain('still code');
  });
});
