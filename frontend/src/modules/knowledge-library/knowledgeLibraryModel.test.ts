import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildStatsView,
  describeElError,
  elBuildPrompt,
  elCommitViews,
  elFmtTime,
  elIsRelativeMd,
  elNormalizeRelPath,
  elRenderMarkdown,
  elResolveRelativeFile,
  elSearchView,
  elSyncWarningOf,
  elAnchorId,
  elFileGroups,
  highlightExperienceId,
  readCollapsedDirs,
  readExpIdFromHash,
  toggleCollapsedDir,
  type ExperienceStats,
} from './knowledgeLibraryModel';

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { formatMessageContent?: unknown }).formatMessageContent;
  document.body.innerHTML = '';
});

describe('knowledgeLibraryModel · 错误与同步提示', () => {
  it('错误码翻译成人话，未知码原样返回', () => {
    expect(describeElError('REPO_UNAVAILABLE')).toBe('经验仓库暂不可用');
    expect(describeElError('REVIEW_AUTH_BYPASS_MOCK')).toContain('内网免登录白名单');
    expect(describeElError('CUSTOM_CODE')).toBe('CUSTOM_CODE');
    expect(describeElError(undefined)).toBe('未知错误');
  });

  it('stale=true 才提示同步失败，默认文案与 head 截断', () => {
    expect(elSyncWarningOf({ stale: false, sync_warning: 'x' })).toBeNull();
    expect(elSyncWarningOf(null)).toBeNull();
    expect(elSyncWarningOf({ stale: true })).toEqual({
      text: '从远端同步失败，内容可能不是最新，稍后点刷新重试。',
      head: '',
    });
    expect(elSyncWarningOf({ stale: true, sync_warning: '拉取失败', head: 'abcdef987654' })).toEqual({
      text: '拉取失败',
      head: 'abcdef98',
    });
  });
});

describe('knowledgeLibraryModel · Markdown 渲染', () => {
  it('存在 formatMessageContent 时直接委托，并放行相对链接', () => {
    const formatter = vi.fn(() => '<RENDERED>');
    (window as unknown as { formatMessageContent?: unknown }).formatMessageContent = formatter;
    expect(elRenderMarkdown('# 标题')).toBe('<RENDERED>');
    expect(formatter).toHaveBeenCalledWith('# 标题', { allowRelativeLinks: true });
  });

  it('缺失时退回纯文本转义并保留换行', () => {
    const html = elRenderMarkdown('a < b & c\n第二行');
    expect(html).toContain('&lt;');
    expect(html).toContain('&amp;');
    expect(html).toContain('<pre');
    expect(html).toContain('第二行');
    expect(html).not.toContain('<b>');
  });

  it('兜底路径转义恶意标签', () => {
    const html = elRenderMarkdown('<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('标题锚点 id 取标题原文去掉首尾空白', () => {
    expect(elAnchorId('  目录  ')).toBe('目录');
    expect(elAnchorId(null)).toBe('');
  });
});

describe('knowledgeLibraryModel · AI 修改提示词', () => {
  it('无文件、无选区时仍要求使用经验管理技能并说明没选文件', () => {
    const text = elBuildPrompt(null);
    expect(text).toContain('经验管理技能');
    expect(text).toContain('还没有选中具体文件');
    expect(text).not.toContain('（相对路径）：');
  });

  it('选了文件时带文件相对路径，不带空选区块', () => {
    const text = elBuildPrompt('00_ops_exp/99_复杂经验库/登录超时排查.md');
    expect(text).toContain('经验文件（相对路径）：00_ops_exp/99_复杂经验库/登录超时排查.md');
    expect(text).not.toContain('要修改的就是这段文字');
  });

  it('选中一段文字时带上该段（代码块包起来）', () => {
    const text = elBuildPrompt('a/b.md', '偶发超时，重试后恢复');
    expect(text).toContain('经验文件（相对路径）：a/b.md');
    expect(text).toContain('要修改的就是这段文字');
    expect(text).toContain('偶发超时，重试后恢复');
    expect(text).toContain('```');
  });

  it('选区两端空白被裁掉，纯空白等同没有选区', () => {
    expect(elBuildPrompt('a/b.md', '  前后有空格  ')).toContain('前后有空格');
    expect(elBuildPrompt('a/b.md', '   ')).not.toContain('要修改的就是这段文字');
  });
});

describe('knowledgeLibraryModel · 相对链接归一', () => {
  it('同目录、上级目录、多余 ./ 与越界', () => {
    expect(elNormalizeRelPath('00_ops_exp/99_复杂经验库', '乙.md')).toBe('00_ops_exp/99_复杂经验库/乙.md');
    expect(elNormalizeRelPath('00_ops_exp/99_复杂经验库', '../01_x.md')).toBe('00_ops_exp/01_x.md');
    expect(elNormalizeRelPath('', '../x.md')).toBeNull();
    expect(elNormalizeRelPath('a', '../../x.md')).toBeNull();
    expect(elNormalizeRelPath('a/b', './c/./d.md')).toBe('a/b/c/d.md');
  });

  it('识别 .md 链接并相对当前文件解析（忽略 #/? 后缀）', () => {
    expect(elIsRelativeMd('下一篇.md')).toBe(true);
    expect(elIsRelativeMd('https://example.com/a.md')).toBe(false);
    expect(elIsRelativeMd('//cdn.example.com/a.md')).toBe(false);
    expect(elIsRelativeMd('https://example.com/a.html')).toBe(false);
    expect(elResolveRelativeFile('HCI/当前.md', '下一篇.md#章节')).toBe('HCI/下一篇.md');
    expect(elResolveRelativeFile('HCI/当前.md', 'https://example.com/a.md')).toBeNull();
    expect(elResolveRelativeFile('HCI/当前.md', '其他.md')).toBe('HCI/其他.md');
    // 只在组件侧解码一次：传入未解码文本时不会二次 decode（%20 原样保留）
    expect(elResolveRelativeFile('HCI/当前.md', 'a%20b.md')).toBe('HCI/a%20b.md');
  });
});

describe('knowledgeLibraryModel · expId 深链参数', () => {
  it('只接受 8 位 hex，转小写；无 query 或非法值返回空串', () => {
    expect(readExpIdFromHash('#/experience-library?expId=99A46443')).toBe('99a46443');
    expect(readExpIdFromHash('#experience-library?expId=99a46443')).toBe('99a46443');
    expect(readExpIdFromHash('#/experience-library?expId=xyz')).toBe('');
    expect(readExpIdFromHash('#/experience-library?foo=1')).toBe('');
    expect(readExpIdFromHash('#/experience-library')).toBe('');
  });
});

describe('knowledgeLibraryModel · 文件树', () => {
  const files = [
    { path: 'HCI/节点经验.md', size: 300 },
    { path: 'HCI/下一篇.md', size: 190 },
    { path: 'SCP/经验.md', size: 100 },
    { path: '根文件.md', size: 50 },
  ];

  it('按目录分组、目录升序，折叠状态决定 expanded', () => {
    const groups = elFileGroups(files, new Set(['HCI']));
    expect(groups.map((g) => g.dir)).toEqual(['(根)', 'HCI', 'SCP']);
    expect(groups.find((g) => g.dir === 'HCI')?.expanded).toBe(false);
    expect(groups.find((g) => g.dir === 'SCP')?.expanded).toBe(true);
    expect(groups.find((g) => g.dir === '(根)')?.files).toHaveLength(1);
  });

  it('折叠状态读写容错，切换目录不改变原数组', () => {
    expect(readCollapsedDirs('[ "a", 1 ]')).toEqual(['a', '1']);
    expect(readCollapsedDirs('not-json')).toEqual([]);
    expect(readCollapsedDirs(null)).toEqual([]);
    const list = ['a'];
    const next = toggleCollapsedDir(list, 'b');
    expect(next).toEqual(['a', 'b']);
    expect(list).toEqual(['a']);
    expect(toggleCollapsedDir(next, 'a')).toEqual(['b']);
  });
});

describe('knowledgeLibraryModel · 搜索视图', () => {
  it('命中项拆出文件名/目录/片段；满 50 条提示缩小范围', () => {
    const view = elSearchView({
      query: '节点',
      total: 50,
      hits: [
        {
          path: "HCI/节点's 经验.md",
          snippets: [{ line: 3, text: '节点恢复步骤' }],
        },
      ],
    });
    expect(view.hits[0]).toEqual({
      path: "HCI/节点's 经验.md",
      name: "节点's 经验.md",
      dir: 'HCI',
      snippets: [{ line: '3', text: '节点恢复步骤' }],
    });
    expect(view.countText).toBe('命中 1 个文件（已达上限，请缩小范围）');
    expect(view.emptyText).toBe('没有匹配「节点」的经验');

    const single = elSearchView({ query: 'x', total: 2, hits: [{ path: 'a.md' }] });
    expect(single.hits[0].dir).toBe('');
    expect(single.countText).toBe('命中 1 个文件');
  });
});

describe('knowledgeLibraryModel · 时间与提交', () => {
  it('时间格式化：非法值显示 —', () => {
    expect(elFmtTime(null)).toBe('—');
    expect(elFmtTime('not-a-date')).toBe('—');
    expect(elFmtTime('2026-01-02T03:04:05')).toMatch(/^2026-01-02 03:04$/);
  });

  it('提交视图补默认值、拼完整提交信息', () => {
    const rows = elCommitViews([
      { shortSha: 'abc123', subject: '改经验', author: 'QA', date: '2026-01-02T03:04:05', files: ['HCI/经验.md'], body: '详细说明', sha: 'abc1234567' },
      {},
    ]);
    expect(rows[0]).toMatchObject({
      key: 'abc123', index: 0, shortSha: 'abc123', subject: '改经验', author: 'QA',
      files: ['HCI/经验.md'], message: '改经验\n详细说明',
    });
    expect(rows[0].time).toMatch(/^2026-01-02 03:04$/);
    expect(rows[1]).toMatchObject({ subject: '(无提交信息)', author: '—', files: [], message: '' });
  });
});

describe('knowledgeLibraryModel · 统计视图', () => {
  const stats: ExperienceStats = {
    total: 5,
    category: { 简单经验: 3, 复杂经验: 2 },
    category_order: ['简单经验', '复杂经验', '临时经验'],
    env_dist: { hci: 3, scp: 2 },
    env_types: ['hci', 'scp', 'acg'],
    conclusion_dist: { bug: 1, not_bug: 2, pending: 0 },
    activity_note: '按条目',
    activity_unit: 'entry',
    recent_windows: [{ key: '7d', label: '近一周' }],
    recent_activity: {
      '7d': {
        add: 4, modify: 1,
        by_author: { 张三: { add: 3, modify: 1 }, 李四: { add: 1, modify: 0 } },
        by_author_category: { 张三: { 简单经验: 2 }, 李四: { 简单经验: 1 } },
      },
    },
    by_author_category: { 李四: { 简单经验: 1 }, 张三: { 简单经验: 2, 复杂经验: 2 } },
    by_author_activity: { 李四: { add: 1, modify: 0 }, 张三: { add: 3, modify: 1 } },
  };

  it('默认窗口：KPI、分布条、按人与合计', () => {
    const view = buildStatsView(stats, '');
    expect(view.kpis).toEqual([
      { label: '经验总数', value: 5, color: 'var(--t1)' },
      { label: '简单经验', value: 3, color: 'var(--c)' },
      { label: '复杂经验', value: 2, color: 'var(--o)' },
      { label: '临时经验', value: 0, color: 'var(--y)' },
    ]);
    expect(view.conclusionBars.map((b) => [b.label, b.value, b.pct])).toEqual([
      ['非问题', 2, 67],
      ['问题', 1, 33],
    ]);
    expect(view.envBars.map((b) => [b.label, b.value, b.pct])).toEqual([
      ['HCI', 3, 60],
      ['SCP', 2, 40],
      ['ACG', 0, 0],
    ]);
    expect(view.windowSummary).toBeNull();
    expect(view.windowOptions).toEqual([{ key: '', label: '全部' }, { key: '7d', label: '近一周' }]);
    expect(view.authorRows.map((r) => [r.name, r.cells, r.add, r.modify, r.isTotal])).toEqual([
      ['张三', { 简单经验: 2, 复杂经验: 2, 临时经验: 0 }, 3, 1, false],
      ['李四', { 简单经验: 1, 复杂经验: 0, 临时经验: 0 }, 1, 0, false],
      ['合计', { 简单经验: 3, 复杂经验: 2, 临时经验: 0 }, 4, 1, true],
    ]);
    expect(view.authorEmptyText).toBe('');
    expect(view.note).toBe('活跃度：按条目');
  });

  it('窗口切换：按人只列窗口内有活动的人，分类只算窗口内新增', () => {
    // 窗口内只有张三有活动；李四只在全量存量里出现，窗口下不应出现
    const windowStats: ExperienceStats = {
      ...stats,
      recent_activity: {
        '7d': {
          add: 3,
          modify: 1,
          by_author: { 张三: { add: 3, modify: 1 } },
          by_author_category: { 张三: { 简单经验: 2 } },
        },
      },
    };
    const view = buildStatsView(windowStats, '7d');
    expect(view.windowLabel).toBe('近一周');
    expect(view.windowSummary).toEqual({ label: '近一周', add: 3, modify: 1, approximate: false });
    expect(view.authorRows.map((r) => [r.name, r.cells, r.add, r.modify])).toEqual([
      ['张三', { 简单经验: 2, 复杂经验: 0, 临时经验: 0 }, 3, 1],
      ['合计', { 简单经验: 2, 复杂经验: 0, 临时经验: 0 }, 3, 1],
    ]);
    const approx = buildStatsView({ ...stats, activity_unit: 'file' }, '7d');
    expect(approx.windowSummary?.approximate).toBe(true);
  });

  it('无结论分布时给出空标记；窗口内无作者给出提示；无窗口时不给窗口按钮', () => {
    const empty = buildStatsView({ conclusion_dist: {}, recent_windows: [{ key: '7d', label: '近一周' }], recent_activity: {} }, '7d');
    expect(empty.conclusionEmpty).toBe(true);
    expect(empty.authorEmptyText).toBe('（近一周内无新增 / 修改）');
    const noWindows = buildStatsView({ recent_windows: [] }, '');
    expect(noWindows.authorEmptyText).toBe('');
    expect(noWindows.windowOptions).toEqual([]);
    const fallback = buildStatsView(null, '');
    expect(fallback.kpis[0].value).toBe(0);
    expect(fallback.order).toEqual(['简单经验', '复杂经验', '临时经验']);
  });
});

describe('knowledgeLibraryModel · expId 高亮', () => {
  it('命中的文本包成 mark 并跳过嵌套 mark（重复执行不重复包）；滚动到第一处', () => {
    const view = document.createElement('div');
    view.innerHTML = '<p>前文 <span>99A46443</span> 后文</p><p>再来 99a46443</p>';
    const scroll = vi.fn();
    const proto = Element.prototype as unknown as { scrollIntoView?: unknown };
    const originalScroll = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      expect(highlightExperienceId(view, '99a46443')).toBe(true);
      const marks = view.querySelectorAll('mark.el-exp-highlight');
      expect(marks).toHaveLength(2);
      expect(marks[0].textContent).toBe('99A46443');
      expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });

      // 再跑一次：已包过的 mark 不会重复包
      highlightExperienceId(view, '99a46443');
      expect(view.querySelectorAll('mark.el-exp-highlight')).toHaveLength(2);
    } finally {
      if (originalScroll === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = originalScroll;
    }
  });

  it('跳过 SCRIPT/STYLE/TEXTAREA/INPUT/MARK 内的文本', () => {
    const view = document.createElement('div');
    view.innerHTML = '<script>99a46443</script><style>.x{}</style><textarea>99a46443</textarea><mark>99a46443</mark>';
    expect(highlightExperienceId(view, '99a46443')).toBe(false);
    expect(view.querySelector('mark.el-exp-highlight')).toBeNull();
  });

  it('空 id / 空容器 / 无命中返回 false', () => {
    const view = document.createElement('div');
    view.textContent = '没命中';
    expect(highlightExperienceId(view, '99a46443')).toBe(false);
    expect(highlightExperienceId(view, '')).toBe(false);
    expect(highlightExperienceId(null, '99a46443')).toBe(false);
  });
});
