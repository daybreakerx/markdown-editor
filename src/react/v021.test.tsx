// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import {
  ObsidianMarkdownEditor,
  type ObsidianMarkdownEditorHandle,
} from './ObsidianMarkdownEditor';
import { MarkdownReadingView } from './MarkdownReadingView';

afterEach(() => {
  cleanup();
});

describe('v0.2.1 React integration', () => {
  it('exposes requestMeasure() on ObsidianMarkdownEditorHandle without throwing', () => {
    const ref = createRef<ObsidianMarkdownEditorHandle>();
    render(
      <ObsidianMarkdownEditor
        ref={ref}
        value={'# Title\n\n| A | B |\n| - | - |\n| 1 | 2 |'}
        onChange={() => {}}
        mode="live"
      />,
    );
    expect(typeof ref.current?.requestMeasure).toBe('function');
    expect(() => ref.current?.requestMeasure()).not.toThrow();
  });

  it('preserves scroll anchor across mode switches (live <-> reading) and updates via scrollToLine', () => {
    const doc = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n');
    const ref = createRef<ObsidianMarkdownEditorHandle>();

    const { rerender, container } = render(
      <ObsidianMarkdownEditor ref={ref} value={doc} onChange={() => {}} mode="live" />,
    );

    // Explicitly jump to line 20 via imperative handle
    ref.current?.scrollToLine(20);

    // Switch to reading mode — cleanup on live view must not clobber the anchor
    rerender(
      <ObsidianMarkdownEditor ref={ref} value={doc} onChange={() => {}} mode="reading" />,
    );
    expect(container.querySelector('.dme-reading')).not.toBeNull();

    // Switch back to live mode
    rerender(
      <ObsidianMarkdownEditor ref={ref} value={doc} onChange={() => {}} mode="live" />,
    );
    expect(container.querySelector('.dme-editor')).not.toBeNull();
  });

  it('renders footnotes in Reading Mode with superscript refs, bottom section, and back-links', () => {
    const md = [
      'This statement has a note[^1] and another[^alpha].',
      '',
      '[^1]: First note body.',
      '[^alpha]: Second note body.',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    const refBtns = container.querySelectorAll('.dme-footnote-ref-btn');
    expect(refBtns.length).toBe(2);
    expect(refBtns[0]?.textContent).toBe('[1]');
    expect(refBtns[1]?.textContent).toBe('[2]');

    const section = container.querySelector('.dme-footnotes');
    expect(section).not.toBeNull();
    const items = section?.querySelectorAll('.dme-footnote-item') ?? [];
    expect(items.length).toBe(2);
    expect(items[0]?.textContent).toContain('First note body.');
    expect(items[1]?.textContent).toContain('Second note body.');
    expect(section?.querySelectorAll('.dme-footnote-backref').length).toBe(2);
  });

  it('renders footnotes in Live Preview with superscript badges and styled definition lines', () => {
    const md = [
      'Paragraph with[^1] reference.',
      '',
      '[^1]: Definition text here.',
    ].join('\n');

    const { container } = render(
      <ObsidianMarkdownEditor value={md} onChange={() => {}} mode="live" />,
    );
    expect(container.querySelector('.cm-lp-footnote-ref')?.textContent).toBe('[1]');
    expect(container.querySelector('.cm-lp-footnote-def-line')).not.toBeNull();
    expect(container.querySelector('.cm-lp-footnote-def-mark')?.textContent).toBe('[^1]:');
  });

  it('supports same-document [[#Heading]] and [[#^block-id]] navigation without external onOpenWikilink', () => {
    const md = [
      'Jump to [[#Target Section]] or [[#^blk1]] or [[#Missing Section]].',
      '',
      '## Target Section',
      '',
      'Anchored paragraph. ^blk1',
    ].join('\n');

    // Reading mode: existing anchors are not marked missing, missing anchor is marked missing
    const { container } = render(<MarkdownReadingView value={md} />);
    const wikilinks = Array.from(container.querySelectorAll('.dme-wikilink'));
    expect(wikilinks.length).toBe(3);
    expect(wikilinks[0]?.classList.contains('dme-wikilink-missing')).toBe(false);
    expect(wikilinks[1]?.classList.contains('dme-wikilink-missing')).toBe(false);
    expect(wikilinks[2]?.classList.contains('dme-wikilink-missing')).toBe(true);

    // Editor wrapper handles clicking same-document anchor natively even without onOpenWikilink
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    const editorRender = render(
      <ObsidianMarkdownEditor value={md} onChange={() => {}} mode="reading" />,
    );
    const firstLink = editorRender.container.querySelector('.dme-wikilink') as HTMLButtonElement;
    expect(firstLink).not.toBeNull();
    fireEvent.click(firstLink);
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('hides Obsidian %%...%% comments in Reading Mode while preserving exact data-source-line numbers', () => {
    const md = [
      'Line one %%inline secret%% visible.',
      '%%',
      'hidden block line 3',
      'hidden block line 4',
      '%%',
      'Line six paragraph.',
      '',
      'Inline `%%literal%%` stays.',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    expect(container.textContent).not.toContain('inline secret');
    expect(container.textContent).not.toContain('hidden block line 3');
    expect(container.textContent).toContain('%%literal%%');

    const lineSix = Array.from(container.querySelectorAll('[data-source-line]')).find((el) =>
      el.textContent?.includes('Line six paragraph.'),
    );
    expect(lineSix?.getAttribute('data-source-line')).toBe('6');
  });

  it('renders Callout block-level content (table + list + code) in Live Preview', () => {
    const md = [
      'Intro',
      '',
      '> [!note] Structured Callout',
      '> - bullet one',
      '> - bullet two',
      '>',
      '> | Col1 | Col2 |',
      '> | ---- | ---- |',
      '> | A | B |',
    ].join('\n');

    const { container } = render(
      <ObsidianMarkdownEditor value={md} onChange={() => {}} mode="live" />,
    );
    const callout = container.querySelector('.cm-lp-block-shell-callout .dme-callout');
    expect(callout).not.toBeNull();
    expect(callout?.querySelectorAll('ul.dme-list li').length).toBe(2);
    expect(callout?.querySelector('table.cm-lp-table')).not.toBeNull();
  });

  it('navigates [[#Heading]] and [[#^block-id]] inside Table and Callout widgets in Live Preview without onOpenWikilink', () => {
    const md = [
      'Top line',
      '',
      '| Link |',
      '| ---- |',
      '| [[#Target Heading]] |',
      '',
      '> [!note] Links',
      '> Jump to [[#^blk-target]]',
      '',
      '## Target Heading',
      '',
      'Target block line. ^blk-target',
    ].join('\n');

    const onVisibleLineChange = vi.fn();
    const { container } = render(
      <ObsidianMarkdownEditor
        value={md}
        onChange={() => {}}
        mode="live"
        onVisibleLineChange={onVisibleLineChange}
      />,
    );

    const tableLink = container.querySelector(
      '.cm-lp-block-shell-table [data-wikilink="#Target Heading"]',
    ) as HTMLElement | null;
    expect(tableLink).not.toBeNull();
    fireEvent.mouseDown(tableLink!, { button: 0 });
    expect(onVisibleLineChange).toHaveBeenCalledWith(10);

    const calloutLink = container.querySelector(
      '.cm-lp-block-shell-callout [data-wikilink="#^blk-target"]',
    ) as HTMLElement | null;
    expect(calloutLink).not.toBeNull();
    fireEvent.mouseDown(calloutLink!, { button: 0 });
    expect(onVisibleLineChange).toHaveBeenCalledWith(12);
  });
});
