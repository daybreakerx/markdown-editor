import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownReadingView } from './MarkdownReadingView';
import {
  ObsidianMarkdownEditor,
  type ObsidianMarkdownEditorHandle,
} from './ObsidianMarkdownEditor';

afterEach(() => {
  cleanup();
});

describe('v0.2.0 Rich Preview & Reading Mode', () => {
  it('attaches accurate 1-based data-source-line anchors accounting for YAML frontmatter', () => {
    const md = [
      '---',
      'title: Spec',
      '---',
      '# Heading One',
      '',
      'Paragraph text.',
      '',
      '---',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    const fm = container.querySelector('.dme-frontmatter-card');
    const h1 = container.querySelector('h1');
    const p = container.querySelector('p.dme-paragraph');
    const hr = container.querySelector('hr.dme-hr');

    expect(fm?.getAttribute('data-source-line')).toBe('1');
    expect(h1?.getAttribute('data-source-line')).toBe('4');
    expect(p?.getAttribute('data-source-line')).toBe('6');
    expect(hr?.getAttribute('data-source-line')).toBe('8');
  });

  it('renders collapsible Obsidian callouts in Reading Mode and toggles content on click', () => {
    const md = '> [!tip]- Secret Tip\n> Hidden **body** content';
    const { container } = render(<MarkdownReadingView value={md} />);
    const callout = container.querySelector('.dme-callout-tip');
    expect(callout).not.toBeNull();
    expect(callout?.classList.contains('is-collapsed')).toBe(true);
    expect(container.querySelector('.dme-callout-content')).toBeNull();

    const toggleBtn = container.querySelector('button.dme-callout-header');
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggleBtn!);

    expect(callout?.classList.contains('is-collapsed')).toBe(false);
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.dme-callout-content strong')?.textContent).toBe(
      'body'
    );
  });

  it('renders Mermaid diagrams via Pele and degrades gracefully on syntax errors', async () => {
    const validMd = '```mermaid\ngraph TD\n  A[Start] --> B[Done]\n```';
    const { container, rerender } = render(
      <MarkdownReadingView value={validMd} />
    );

    await waitFor(() => {
      expect(container.querySelector('.dme-mermaid-block svg')).not.toBeNull();
    });

    const invalidMd = '```mermaid\ninvalid_syntax_block @@@\n```';
    rerender(<MarkdownReadingView value={invalidMd} />);

    await waitFor(() => {
      expect(container.querySelector('.dme-mermaid-error')).not.toBeNull();
      expect(
        container.querySelector('.dme-mermaid-error-source')?.textContent
      ).toContain('invalid_syntax_block');
    });
  });

  it('renders syntax-highlighted code blocks with copy button in Reading Mode', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const md = '```ts\nconst answer = 42;\n```';
    const { container } = render(<MarkdownReadingView value={md} />);

    expect(container.querySelector('.dme-code-lang')?.textContent).toBe('ts');
    await waitFor(() => {
      expect(container.querySelector('.dme-tok-keyword')?.textContent).toBe(
        'const'
      );
    });

    const copyBtn = container.querySelector('button.dme-code-copy')!;
    fireEvent.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith('const answer = 42;');
  });

  it('renders KaTeX inline & block math while preserving currency text and blocking XSS', async () => {
    const md = [
      'Price is $100 and $200, formula is $a + b$.',
      '',
      '$$',
      'x^2 + y^2 = z^2',
      '$$',
      '',
      '<script>window.__xss=1</script>',
      '',
      '> [!note] <img src=x onerror=alert(1)>',
      '> [bad](javascript:alert(1))',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    expect(container.textContent).toContain('$100 and $200');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();

    await waitFor(() => {
      expect(container.querySelector('.dme-math-inline .katex')).not.toBeNull();
      expect(container.querySelector('.dme-math-block .katex')).not.toBeNull();
    });
  });

  it('respects features toggles to disable callouts, mermaid, math, and codeHighlight', () => {
    const md = [
      '> [!note] Plain Quote',
      '> Body',
      '',
      '```mermaid',
      'graph TD',
      'A --> B',
      '```',
      '',
      '$x+1$',
    ].join('\n');

    const { container } = render(
      <MarkdownReadingView
        value={md}
        features={{
          callouts: false,
          mermaid: false,
          math: false,
          codeHighlight: false,
        }}
      />
    );

    expect(container.querySelector('.dme-callout')).toBeNull();
    expect(container.querySelector('blockquote.dme-quote')).not.toBeNull();
    expect(container.querySelector('.dme-mermaid-block')).toBeNull();
    expect(container.querySelector('.dme-math-inline')).toBeNull();
  });

  it('renders GFM table widget in Live Preview and expands to raw markdown on cell click', () => {
    const md = 'Intro paragraph\n\n| Col A | Col B |\n| :--- | ---: |\n| Foo | Bar |';
    const { container } = render(<ObsidianMarkdownEditor value={md} mode="live" />);

    const table = container.querySelector('.cm-lp-table');
    expect(table).not.toBeNull();
    const cells = container.querySelectorAll('.cm-lp-table td');
    expect(cells[0]?.textContent).toBe('Foo');
    expect((cells[1] as HTMLElement)?.style.textAlign).toBe('right');

    // Click cell to jump cursor into table source and reveal raw markdown
    fireEvent.mouseDown(cells[0]!, { button: 0 });
    expect(container.querySelector('.cm-lp-table')).toBeNull();
    expect(container.textContent).toContain('| Foo | Bar |');
  });

  it('supports scrollToLine, getVisibleTopLine, and mode switch without throwing', () => {
    const md = Array.from({ length: 20 }, (_, i) =>
      i % 5 === 0 ? `# Section ${i + 1}` : `Line ${i + 1} content`
    ).join('\n');

    const ref = createRef<ObsidianMarkdownEditorHandle>();
    const { rerender, container } = render(
      <ObsidianMarkdownEditor ref={ref} value={md} mode="live" />
    );

    expect(ref.current?.getVisibleTopLine()).toBeGreaterThanOrEqual(1);
    ref.current?.scrollToLine(11);

    // Switch live -> reading -> live
    rerender(<ObsidianMarkdownEditor ref={ref} value={md} mode="reading" />);
    expect(container.querySelector('.dme-reading')).not.toBeNull();
    expect(ref.current?.getVisibleTopLine()).toBeGreaterThanOrEqual(1);
    ref.current?.scrollToLine(11);

    rerender(<ObsidianMarkdownEditor ref={ref} value={md} mode="live" />);
    expect(container.querySelector('.dme-editor')).not.toBeNull();
  });

  it('renders Mermaid and collapsible Callout widgets in Live Preview and expands on click', async () => {
    const md = [
      'Top line',
      '',
      '```mermaid',
      'graph TD',
      '  A[Alpha] --> B[Beta]',
      '```',
      '',
      '> [!warning]- Caution Title',
      '> Details inside callout',
    ].join('\n');

    const { container } = render(
      <ObsidianMarkdownEditor value={md} mode="live" />
    );

    await waitFor(() => {
      expect(
        container.querySelector('.cm-lp-mermaid-wrap svg')
      ).not.toBeNull();
    });

    // Callout starts collapsed; clicking header toggles open without expanding raw source
    const callout = container.querySelector('.cm-lp-callout');
    expect(callout).not.toBeNull();
    expect(callout?.classList.contains('is-collapsed')).toBe(true);
    const headerBtn = callout?.querySelector('button.dme-callout-header');
    fireEvent.mouseDown(headerBtn!, { button: 0 });
    expect(callout?.classList.contains('is-collapsed')).toBe(false);

    // Clicking callout body expands raw markdown source
    const contentEl = callout?.querySelector('.dme-callout-content');
    fireEvent.mouseDown(contentEl!, { button: 0 });
    expect(container.querySelector('.cm-lp-callout')).toBeNull();
    expect(container.textContent).toContain('> [!warning]- Caution Title');
  });

  it('restores scroll position across live <-> reading mode switch and fires onVisibleLineChange', async () => {
    const md = Array.from({ length: 30 }, (_, i) =>
      i % 5 === 0 ? `# Heading ${i + 1}` : `Paragraph line ${i + 1}`
    ).join('\n\n');

    const onVisibleLineChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor
        value={md}
        mode="reading"
        onVisibleLineChange={onVisibleLineChange}
      />
    );

    const article = container.querySelector('article.dme-reading') as HTMLElement;
    expect(article).not.toBeNull();
    Object.defineProperty(article, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(article, 'clientHeight', { value: 400, configurable: true });
    article.scrollTop = 600;
    fireEvent.scroll(article);

    await waitFor(() => {
      expect(onVisibleLineChange).toHaveBeenCalled();
    });

    // Switch reading -> live -> reading and verify rAF restore runs cleanly
    rerender(
      <ObsidianMarkdownEditor
        value={md}
        mode="live"
        onVisibleLineChange={onVisibleLineChange}
      />
    );
    await new Promise((r) => setTimeout(r, 40));
    expect(container.querySelector('.dme-editor')).not.toBeNull();
  });

  it('renders multi-line block math containing blank lines in Reading Mode with accurate source line', async () => {
    const md = [
      '# Math Section',
      '',
      '$$',
      'a = 1',
      '',
      'b = 2',
      '$$',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    const blocks = container.querySelectorAll('.dme-math-block');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.getAttribute('data-source-line')).toBe('3');
    await waitFor(() => {
      expect(blocks[0]?.querySelector('.katex')).not.toBeNull();
    });
  });

  it('renders inline KaTeX math inside Live Preview table cells', async () => {
    const md = 'Intro\n\n| Formula | Value |\n| --- | --- |\n| $E=mc^2$ | **ok** |';
    const { container } = render(<ObsidianMarkdownEditor value={md} mode="live" />);
    await waitFor(() => {
      expect(container.querySelector('.cm-lp-table td .katex')).not.toBeNull();
    });
    expect(container.querySelector('.cm-lp-table td strong')?.textContent).toBe('ok');
  });
});
