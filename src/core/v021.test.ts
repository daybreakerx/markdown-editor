// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import { createBlockPreviewExtension } from './blockPreview';
import { createLivePreviewExtension } from './livePreview';
import {
  parseObsidianCommentsInDoc,
  stripObsidianCommentsPreservingLines,
} from './comments';
import { parseFootnoteDefinitions, parseFootnoteRefsInLine } from './footnotes';
import { findDocumentAnchorLine, parseWikilinksInLine } from './wikilinks';
import { renderBlockMarkdownToDom } from './tableParser';

function createTestView(doc: string, cursor = 0, readOnly = false): EditorView {
  const host = document.createElement('div');
  host.className = 'dme-root dme-editor';
  document.body.appendChild(host);
  const state = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [
      markdown({ extensions: [GFM] }),
      EditorState.readOnly.of(readOnly),
      createLivePreviewExtension({}),
      createBlockPreviewExtension({}),
    ],
  });
  return new EditorView({ state, parent: host });
}

describe('v0.2.1 core: block widget shells & CSS zero-margin invariant', () => {
  it('wraps table, mermaid, math, and callout widgets in .cm-lp-block-shell with positive estimatedHeight', () => {
    const doc = [
      'Top line',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      '> [!tip] Heads up',
      '> Body text',
      '',
      '```mermaid',
      'graph TD',
      '  A --> B',
      '```',
      '',
      'Bottom line',
    ].join('\n');

    const view = createTestView(doc, 0);
    try {
      const shells = view.dom.querySelectorAll('.cm-lp-block-shell');
      expect(shells.length).toBeGreaterThanOrEqual(4);
      expect(view.dom.querySelector('.cm-lp-block-shell-table .cm-lp-table-wrap')).not.toBeNull();
      expect(view.dom.querySelector('.cm-lp-block-shell-math .dme-math-block')).not.toBeNull();
      expect(view.dom.querySelector('.cm-lp-block-shell-callout .dme-callout')).not.toBeNull();
      expect(view.dom.querySelector('.cm-lp-block-shell-mermaid .dme-mermaid-block')).not.toBeNull();

      // Verify styles.css enforces zero vertical margin on CM6 block shells and their inner cards
      const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
      expect(css).toMatch(/\.dme-editor\s+\.cm-lp-block-shell\s*\{[^}]*margin:\s*0;/);
      expect(css).toMatch(
        /\.dme-editor\s+\.cm-lp-block-shell\s*>\s*\.cm-lp-table-wrap[\s\S]*?margin:\s*0;/,
      );
    } finally {
      view.destroy();
      view.dom.parentElement?.remove();
    }
  });
});

describe('v0.2.1 core: Live Preview code block opening fence & toolbar (Option 1A)', () => {
  it('hides raw opening fence when cursor is away and shows lang + copy button; reveals raw fence without duplicate lang on line 1', () => {
    const doc = ['Intro', '', '```ts', 'const x = 1;', '```', '', 'Outro'].join('\n');

    // Cursor on line 1 ("Intro"), away from code block
    const viewAway = createTestView(doc, 0);
    try {
      const firstLine = viewAway.dom.querySelector('.cm-lp-codeblock-first');
      expect(firstLine).not.toBeNull();
      const toolbar = firstLine?.querySelector('.cm-lp-codeblock-toolbar');
      expect(toolbar).not.toBeNull();
      expect(toolbar?.querySelector('.cm-lp-codeblock-lang')?.textContent).toBe('ts');
      expect(toolbar?.querySelector('.cm-lp-codeblock-copy')).not.toBeNull();
      // Raw ```ts should be hidden when cursor is away
      expect(firstLine?.textContent).not.toContain('```ts');
      // Closing fence should be dimmed
      expect(viewAway.dom.querySelector('.cm-lp-codeblock-fence-dim')).not.toBeNull();
    } finally {
      viewAway.destroy();
      viewAway.dom.parentElement?.remove();
    }

    // Cursor on the opening fence line (` ```ts `)
    const openingFencePos = doc.indexOf('```ts') + 2;
    const viewOnFence = createTestView(doc, openingFencePos);
    try {
      const firstLine = viewOnFence.dom.querySelector('.cm-lp-codeblock-first');
      expect(firstLine).not.toBeNull();
      // Raw ```ts should be visible
      expect(firstLine?.textContent).toContain('```ts');
      // Toolbar still has copy button, but no duplicate lang badge
      const toolbar = firstLine?.querySelector('.cm-lp-codeblock-toolbar');
      expect(toolbar?.querySelector('.cm-lp-codeblock-copy')).not.toBeNull();
      expect(toolbar?.querySelector('.cm-lp-codeblock-lang')).toBeNull();
    } finally {
      viewOnFence.destroy();
      viewOnFence.dom.parentElement?.remove();
    }
  });
});

describe('v0.2.1 core: Callout block-level Markdown DOM renderer (zero innerHTML)', () => {
  it('renders nested GFM tables, bullet/ordered/task lists, nested callouts, code blocks, and escapes HTML', () => {
    const body = [
      '### Subheading',
      '',
      '- item A',
      '- item B',
      '',
      '1. first',
      '2. second',
      '',
      '- [x] done task',
      '- [ ] open task',
      '',
      '| Key | Val |',
      '| --- | --- |',
      '| foo | **bar** |',
      '',
      '> [!warning] Nested Callout',
      '> Inner content',
      '',
      '```js',
      'console.log(42);',
      '```',
      '',
      '<script>alert(1)</script>',
    ].join('\n');

    const container = document.createElement('div');
    renderBlockMarkdownToDom(container, body, {});

    expect(container.querySelector('h3.dme-heading')).not.toBeNull();
    expect(container.querySelectorAll('ul.dme-list:not(.dme-task-list) li').length).toBe(2);
    expect(container.querySelectorAll('ol.dme-list li').length).toBe(2);
    expect(container.querySelectorAll('ul.dme-task-list input[type="checkbox"]').length).toBe(2);
    expect(container.querySelector('table.cm-lp-table')).not.toBeNull();
    expect(container.querySelector('.dme-callout-warning .dme-callout-title')?.textContent).toContain(
      'Nested Callout',
    );
    expect(container.querySelector('pre.dme-code-block code')?.textContent).toContain(
      'console.log(42);',
    );
    // Security: no real <script> element created
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });
});

describe('v0.2.1 core: Footnotes parser', () => {
  it('parses single-line and multi-line footnote definitions and inline refs, ignoring code spans/blocks', () => {
    const doc = [
      'Hello[^1] and `[^code]` and named[^note-a].',
      '',
      '```md',
      '[^ignored]: inside code block',
      '```',
      '',
      '[^1]: First footnote',
      '  continuation line',
      '[^note-a]: Second footnote',
    ].join('\n');

    const defs = parseFootnoteDefinitions(doc);
    expect(defs).toHaveLength(2);
    const byId = new Map(defs.map((d) => [d.id, d]));
    expect(byId.get('1')?.content).toBe('First footnote\ncontinuation line');
    expect(byId.get('1')?.lineNumber).toBe(7);
    expect(byId.get('note-a')?.content).toBe('Second footnote');

    const refs = parseFootnoteRefsInLine(doc.split('\n')[0]!, 0);
    expect(refs.map((r) => r.id)).toEqual(['1', 'note-a']);
  });
});

describe('v0.2.1 core: same-document wikilinks & anchor resolution', () => {
  it('parses [[#Heading]], [[#Heading|Alias]], and [[#^block-id]] and resolves anchor lines', () => {
    const line = 'See [[#Architecture]] and [[#Deep Dive|Details]] and [[#^key-point]].';
    const links = parseWikilinksInLine(line, 0);
    expect(links).toHaveLength(3);
    expect(links[0]).toMatchObject({ target: '', heading: 'Architecture', displayText: '#Architecture' });
    expect(links[1]).toMatchObject({ target: '', heading: 'Deep Dive', alias: 'Details', displayText: 'Details' });
    expect(links[2]).toMatchObject({ target: '', heading: '^key-point', displayText: '#^key-point' });

    const doc = [
      '# Intro',
      '',
      '## Architecture',
      '',
      'Important paragraph here. ^key-point',
      '',
      '```md',
      '## Fake Heading',
      '```',
      '',
      '### Deep Dive',
    ].join('\n');

    expect(findDocumentAnchorLine(doc, '#Architecture')).toBe(3);
    expect(findDocumentAnchorLine(doc, '#deep-dive')).toBe(11);
    expect(findDocumentAnchorLine(doc, '#^key-point')).toBe(5);
    expect(findDocumentAnchorLine(doc, '#Fake Heading')).toBeNull();
    expect(findDocumentAnchorLine(doc, '#Missing')).toBeNull();
  });
});

describe('v0.2.1 core: Obsidian comments %%...%%', () => {
  it('parses inline and multi-line comments while ignoring code blocks and inline code', () => {
    const doc = [
      'Visible %%hidden%% text and `%%code%%`',
      '%%',
      'multi-line',
      'secret',
      '%%',
      '```',
      '%%inside-fence%%',
      '```',
      'After',
    ].join('\n');

    const ranges = parseObsidianCommentsInDoc(doc);
    expect(ranges).toHaveLength(2);
    expect(doc.slice(ranges[0]!.from, ranges[0]!.to)).toBe('%%hidden%%');
    expect(doc.slice(ranges[1]!.from, ranges[1]!.to)).toBe('%%\nmulti-line\nsecret\n%%');

    const stripped = stripObsidianCommentsPreservingLines(doc);
    // Exact line count preserved
    expect(stripped.split('\n').length).toBe(doc.split('\n').length);
    expect(stripped).not.toContain('hidden');
    expect(stripped).not.toContain('secret');
    expect(stripped).toContain('`%%code%%`');
    expect(stripped).toContain('%%inside-fence%%');
    expect(stripped.split('\n')[8]).toBe('After');
  });

  it('decorates comments with .cm-lp-comment in Live Preview', () => {
    const doc = 'Keep %%draft note%% visible dimmed';
    const view = createTestView(doc, 0);
    try {
      const commentEl = view.dom.querySelector('.cm-lp-comment');
      expect(commentEl).not.toBeNull();
      expect(commentEl?.textContent).toBe('%%draft note%%');
    } finally {
      view.destroy();
      view.dom.parentElement?.remove();
    }
  });
});

describe('v0.2.1 core: review regression guards', () => {
  it('renders block widgets in frontmatter-less documents containing %%...%% comments, while skipping blocks inside comments', () => {
    const doc = [
      'Intro %%inline note%%',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 %%cell note%% | 2 |',
      '',
      '> [!info] Callout with %%muted%% text',
      '> Body line',
      '',
      '%%',
      '| Hidden | Table |',
      '| ------ | ----- |',
      '| x | y |',
      '%%',
      '',
      'After',
    ].join('\n');

    const view = createTestView(doc, 0);
    try {
      const tables = view.dom.querySelectorAll('.cm-lp-block-shell-table');
      expect(tables.length).toBe(1);
      expect(tables[0]?.querySelector('.cm-lp-comment')?.textContent).toBe('%%cell note%%');

      const callouts = view.dom.querySelectorAll('.cm-lp-block-shell-callout');
      expect(callouts.length).toBe(1);
      expect(callouts[0]?.querySelector('.cm-lp-comment')?.textContent).toBe('%%muted%%');
    } finally {
      view.destroy();
      view.dom.parentElement?.remove();
    }
  });

  it('does not dim the last code line of an unclosed fenced code block', () => {
    const doc = ['Intro', '', '```ts', 'const stillTyping = 1;'].join('\n');
    const view = createTestView(doc, 0);
    try {
      expect(view.dom.querySelector('.cm-lp-codeblock-fence-dim')).toBeNull();
    } finally {
      view.destroy();
      view.dom.parentElement?.remove();
    }
  });

  it('keeps footnote definition styling when definition contains an inline %%comment%%', () => {
    const doc = [
      'Body ref[^1].',
      '',
      '[^1]: Footnote body %%internal note%%',
    ].join('\n');
    const view = createTestView(doc, 0);
    try {
      expect(view.dom.querySelector('.cm-lp-footnote-ref')?.textContent).toBe('[1]');
      expect(view.dom.querySelector('.cm-lp-footnote-def-line')).not.toBeNull();
      expect(view.dom.querySelector('.cm-lp-footnote-def-mark')?.textContent).toBe('[^1]:');
    } finally {
      view.destroy();
      view.dom.parentElement?.remove();
    }
  });
});
