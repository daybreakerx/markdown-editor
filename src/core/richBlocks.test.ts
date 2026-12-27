import { describe, expect, it } from 'vitest';
import {
  normalizeCalloutType,
  parseCalloutFromBlockquoteText,
  parseCalloutHeaderLine,
} from './callout';
import { highlightCodeWithParser, loadLanguageParser } from './codeHighlight';
import { parseMarkdownHeadingsFromString } from './headingFold';
import {
  parseGfmTableText,
  parseTableDelimiterAlignments,
  renderInlineMarkdownToDom,
} from './tableParser';

describe('callout, table, headings-from-string, and codeHighlight core helpers', () => {
  it('parses Obsidian callout headers, fold flags, and aliases', () => {
    expect(parseCalloutHeaderLine('[!note]')).toMatchObject({
      normalizedType: 'note',
      fold: null,
      title: 'Note',
    });
    expect(parseCalloutHeaderLine('[!tip]+ Custom Tip')).toMatchObject({
      normalizedType: 'tip',
      fold: '+',
      title: 'Custom Tip',
    });
    expect(parseCalloutHeaderLine('[!warning]- Watch out')).toMatchObject({
      normalizedType: 'warning',
      fold: '-',
      title: 'Watch out',
    });
    expect(normalizeCalloutType('hint')).toBe('tip');
    expect(normalizeCalloutType('tldr')).toBe('abstract');
    expect(normalizeCalloutType('unknown-type')).toBe('note');

    const parsed = parseCalloutFromBlockquoteText(
      '> [!danger]- Alert\n> Line 1\n> Line 2'
    );
    expect(parsed?.header.normalizedType).toBe('danger');
    expect(parsed?.bodyMarkdown).toBe('Line 1\nLine 2');
  });

  it('parses GFM table alignments and exact cell offsets', () => {
    expect(parseTableDelimiterAlignments('| :--- | :---: | ---: | --- |')).toEqual([
      'left',
      'center',
      'right',
      null,
    ]);

    const md = '| Name | Score |\n| :--- | ---: |\n| Alice | 95 |';
    const table = parseGfmTableText(md, 100);
    expect(table).not.toBeNull();
    expect(table?.alignments).toEqual(['left', 'right']);
    expect(table?.header.cells.map((c) => c.text)).toEqual(['Name', 'Score']);
    expect(table?.rows).toHaveLength(1);
    expect(table?.rows[0]?.cells[0]?.text).toBe('Alice');
    const aliceCell = table!.rows[0]!.cells[0]!;
    expect(md.slice(aliceCell.from - 100, aliceCell.to - 100)).toBe('Alice');
  });

  it('parses headings directly from string while skipping frontmatter and code fences', () => {
    const md = [
      '---',
      'title: Doc',
      '---',
      '# Intro',
      '```md',
      '## Not a heading',
      '```',
      '## Details',
    ].join('\n');
    const headings = parseMarkdownHeadingsFromString(md);
    expect(headings.map((h) => ({ line: h.lineNumber, level: h.level, text: h.text }))).toEqual([
      { line: 4, level: 1, text: 'Intro' },
      { line: 8, level: 2, text: 'Details' },
    ]);
  });

  it('lazily loads Lezer parser and produces safe highlight tokens', async () => {
    const parser = await loadLanguageParser('ts');
    expect(parser).not.toBeNull();
    const tokens = highlightCodeWithParser('const x: number = 42;', parser!);
    expect(tokens.map((t) => t.text).join('')).toBe('const x: number = 42;');
    expect(tokens.some((t) => t.className === 'dme-tok-keyword')).toBe(true);
    expect(tokens.some((t) => t.className === 'dme-tok-number')).toBe(true);
  });

  it('renders inline markdown and math inside table cells even with list-like prefixes or detached containers', async () => {
    const cell = document.createElement('td');
    renderInlineMarkdownToDom(cell, '- **Bold item** with $x^2$');
    expect(cell.querySelector('strong')?.textContent).toBe('Bold item');
    await new Promise((r) => setTimeout(r, 30));
    expect(cell.querySelector('.katex')).not.toBeNull();
  });
});
