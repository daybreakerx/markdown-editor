import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownReadingView } from './MarkdownReadingView';

afterEach(() => {
  cleanup();
});

describe('MarkdownReadingView', () => {
  it('renders headings, inline formatting, highlights, blockquotes, hr, code blocks, and tables', () => {
    const md = [
      '# Main Title',
      '## Subtitle',
      '',
      'Text with **bold**, *italic*, ~~strike~~, `inline()`, ==highlighted==, and [Docs](https://example.com/docs).',
      '',
      '> Quoted insight',
      '',
      '---',
      '',
      '```ts',
      'const answer = 42;',
      '```',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| A | 1 |',
    ].join('\n');

    const onOpenLink = vi.fn();
    const { container } = render(
      <MarkdownReadingView value={md} onOpenLink={onOpenLink} />
    );

    expect(container.querySelector('h1')?.textContent).toBe('Main Title');
    expect(container.querySelector('h2')?.textContent).toBe('Subtitle');
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('em')?.textContent).toBe('italic');
    expect(container.querySelector('del')?.textContent).toBe('strike');
    expect(container.querySelector('code.dme-inline-code')?.textContent).toBe(
      'inline()'
    );
    expect(container.querySelector('mark.dme-highlight')?.textContent).toBe(
      'highlighted'
    );
    expect(container.querySelector('blockquote')?.textContent).toContain(
      'Quoted insight'
    );
    expect(container.querySelector('hr')).not.toBeNull();
    expect(
      container
        .querySelector('pre.dme-code-block code')
        ?.getAttribute('data-language')
    ).toBe('ts');
    expect(
      container.querySelector('pre.dme-code-block code')?.textContent
    ).toBe('const answer = 42;');
    expect(container.querySelector('table th')?.textContent).toBe('Name');
    expect(container.querySelector('table td')?.textContent).toBe('A');

    const link = container.querySelector('a.dme-link') as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.getAttribute('href')).toBe('https://example.com/docs');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    fireEvent.click(link);
    expect(onOpenLink).toHaveBeenCalledWith('https://example.com/docs');
  });

  it('renders YAML frontmatter card with custom labels and clickable wikilinks', () => {
    const md = [
      '---',
      'title: Roadmap',
      'tags: [work, v1]',
      'published: true',
      'related: "[[Design Spec|Spec]]"',
      '---',
      '',
      'Body referencing [[Design Spec]] and [[Missing Note]].',
    ].join('\n');

    const onOpenWikilink = vi.fn();
    const { container } = render(
      <MarkdownReadingView
        value={md}
        noteTitles={['Design Spec']}
        onOpenWikilink={onOpenWikilink}
        labels={{ frontmatterTitle: 'Properties' }}
      />
    );

    expect(
      container.querySelector('.dme-frontmatter-title')?.textContent
    ).toBe('Properties');
    expect(
      Array.from(container.querySelectorAll('.dme-frontmatter-pill')).map(
        (el) => el.textContent
      )
    ).toEqual(['work', 'v1']);
    expect(
      container
        .querySelector('.dme-frontmatter-bool')
        ?.getAttribute('data-value')
    ).toBe('true');

    const fmLink = container.querySelector(
      '[data-frontmatter-wikilink="Design Spec"]'
    ) as HTMLElement;
    expect(fmLink?.textContent).toBe('Spec');
    fireEvent.click(fmLink);
    expect(onOpenWikilink).toHaveBeenCalledWith('Design Spec');

    const bodyLinks = container.querySelectorAll('button.dme-wikilink');
    expect(bodyLinks).toHaveLength(2);
    expect(bodyLinks[0]?.classList.contains('dme-wikilink-missing')).toBe(
      false
    );
    expect(bodyLinks[1]?.classList.contains('dme-wikilink-missing')).toBe(
      true
    );
    fireEvent.click(bodyLinks[1]!);
    expect(onOpenWikilink).toHaveBeenCalledWith('Missing Note');
  });

  it('supports interactive task toggling when onToggleTask is provided and disables checkboxes otherwise', () => {
    const md = ['- [ ] First task', '- [x] Second task'].join('\n');
    const onToggleTask = vi.fn();

    const { container, rerender } = render(
      <MarkdownReadingView
        value={md}
        onToggleTask={onToggleTask}
        labels={{ taskTodoAria: 'Todo item', taskDoneAria: 'Completed item' }}
      />
    );

    const checkboxes = container.querySelectorAll<HTMLInputElement>(
      'input.dme-checkbox'
    );
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]?.checked).toBe(false);
    expect(checkboxes[0]?.disabled).toBe(false);
    expect(checkboxes[0]?.getAttribute('aria-label')).toBe('Todo item');
    expect(checkboxes[1]?.checked).toBe(true);
    expect(checkboxes[1]?.getAttribute('aria-label')).toBe('Completed item');

    fireEvent.click(checkboxes[0]!);
    expect(onToggleTask).toHaveBeenCalledWith(0, true);

    fireEvent.click(checkboxes[1]!);
    expect(onToggleTask).toHaveBeenCalledWith(1, false);

    rerender(<MarkdownReadingView value={md} />);
    const disabledBoxes = container.querySelectorAll<HTMLInputElement>(
      'input.dme-checkbox'
    );
    expect(disabledBoxes[0]?.disabled).toBe(true);
    expect(disabledBoxes[1]?.disabled).toBe(true);
  });

  it('renders async images with loading, loaded, and error states', async () => {
    let resolveFn: ((url: string | null) => void) | null = null;
    const resolveImageSrc = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolveFn = resolve;
        })
    );

    const { container } = render(
      <MarkdownReadingView
        value="![[diagram.png|240]]"
        resolveImageSrc={resolveImageSrc}
        labels={{
          imageLoading: 'Loading image...',
          imageError: 'Failed: {src}',
        }}
      />
    );

    expect(
      container.querySelector('.dme-image-placeholder')?.textContent
    ).toBe('Loading image...');

    resolveFn!('https://cdn.example.com/diagram.png');

    await waitFor(() => {
      const img = container.querySelector('img.dme-image') as HTMLImageElement;
      expect(img).not.toBeNull();
      expect(img.getAttribute('src')).toBe(
        'https://cdn.example.com/diagram.png'
      );
      expect(img.style.maxWidth).toBe('min(100%, 240px)');
    });
  });

  it('blocks XSS vectors: <script>, <img onerror>, <svg onload>, javascript: links, and data:image/svg+xml', () => {
    const xssMarkdown = [
      '<script>window.__xss = 1;</script>',
      '',
      'Inline <img src="x" onerror="window.__xss = 2"> and <svg onload="window.__xss = 3"></svg> test.',
      '',
      '[Click me](javascript:alert(1))',
      '',
      '![bad svg raw](data:image/svg+xml,<svg onload=alert(1)>)',
      '',
      '![bad svg encoded](data:image/svg+xml;utf8,%3Csvg%20onload%3Dalert(1)%3E)',
      '',
      '![bad svg b64](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+)',
    ].join('\n');

    const { container } = render(
      <MarkdownReadingView
        value={xssMarkdown}
        labels={{ imageError: 'Blocked image: {src}' }}
      />
    );

    // No raw <script>, <svg>, or <img> elements rendered
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('img')).toBeNull();

    // No javascript: hrefs
    const anchors = Array.from(container.querySelectorAll('a'));
    expect(
      anchors.some((a) => a.getAttribute('href')?.startsWith('javascript:'))
    ).toBe(false);
    expect(container.querySelector('.dme-link-unsafe')?.textContent).toBe(
      'Click me'
    );

    // Raw HTML tags and blocks are escaped as plain text
    expect(container.textContent).toContain(
      '<script>window.__xss = 1;</script>'
    );
    expect(container.textContent).toContain(
      '<img src="x" onerror="window.__xss = 2">'
    );
    expect(container.textContent).toContain(
      '<svg onload="window.__xss = 3">'
    );

    // Encoded & base64 data:image/svg+xml render error placeholders by default
    const errors = container.querySelectorAll('.dme-image-error');
    expect(errors).toHaveLength(2);
    expect(errors[0]?.textContent).toContain('Blocked image:');
  });

  it('allows data:image/svg+xml only when allowSvgImages is explicitly true', () => {
    const svgMd = '![icon](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)';
    const { container } = render(
      <MarkdownReadingView value={svgMd} allowSvgImages />
    );

    const img = container.querySelector('img.dme-image') as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe(
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
    );
  });
});
