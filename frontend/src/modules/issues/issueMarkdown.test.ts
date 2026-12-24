/**
 * 问题描述 Markdown 渲染测试（issueMarkdown.ts）。
 * 覆盖：空值回落、标题/粗体/列表/链接/代码块/表格渲染、HTML 先转义防 XSS。
 */
import { describe, expect, it } from 'vitest';
import { renderIssueMarkdown } from './issueMarkdown';

describe('renderIssueMarkdown', () => {
  it('空描述返回空串，由调用方展示占位文案', () => {
    expect(renderIssueMarkdown('')).toBe('');
    expect(renderIssueMarkdown('   ')).toBe('');
    expect(renderIssueMarkdown(null)).toBe('');
    expect(renderIssueMarkdown(undefined)).toBe('');
  });

  it('渲染标题、粗体、行内代码、列表与链接', () => {
    const html = renderIssueMarkdown(
      '# 标题\n\n**粗体** 与 `code`\n\n- 第一项\n- 第二项\n\n[文档](https://example.com/doc)',
    );
    // 标题降两级（h1 -> h3）
    expect(html).toContain('<h3>标题</h3>');
    expect(html).toContain('<strong>粗体</strong>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<li>第一项</li>');
    expect(html).toContain('<li>第二项</li>');
    expect(html).toContain('<a href="https://example.com/doc" target="_blank" rel="noopener noreferrer">文档</a>');
  });

  it('渲染围栏代码块与表格', () => {
    const html = renderIssueMarkdown('```bash\nls -la\n```\n\n| 名称 | 值 |\n| --- | --- |\n| a | b |');
    expect(html).toContain('<pre data-lang="bash"><code class="lang-bash">ls -la</code></pre>');
    expect(html).toContain('<table><thead><tr><th>名称</th><th>值</th></tr></thead>');
    expect(html).toContain('<td>a</td><td>b</td>');
  });

  it('先转义再替换，脚本标签不会成为可执行 HTML', () => {
    const html = renderIssueMarkdown('<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
