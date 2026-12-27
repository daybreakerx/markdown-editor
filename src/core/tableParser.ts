import { markdownLanguage } from '@codemirror/lang-markdown';
import type { SyntaxNode } from '@lezer/common';
import { parseInlineMathInLine, renderKatexToElement } from './math';
import { parseWikilinksInLine } from './wikilinks';

export type TableColumnAlign = 'left' | 'center' | 'right' | null;

export interface ParsedTableCell {
  text: string;
  from: number;
  to: number;
}

export interface ParsedTableRow {
  cells: ParsedTableCell[];
  from: number;
  to: number;
}

export interface ParsedGfmTable {
  from: number;
  to: number;
  alignments: TableColumnAlign[];
  header: ParsedTableRow;
  rows: ParsedTableRow[];
}

/**
 * Parses a GFM table delimiter line (e.g. `| :--- | :---: | ---: |`) into column alignments.
 */
export function parseTableDelimiterAlignments(
  delimiterLine: string
): TableColumnAlign[] {
  const trimmed = delimiterLine.trim();
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const parts = stripped.split('|');
  return parts.map((raw) => {
    const cell = raw.trim();
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function splitTableRowWithOffsets(
  lineText: string,
  lineFrom: number
): ParsedTableRow {
  const cells: ParsedTableCell[] = [];
  const len = lineText.length;

  let start = 0;
  let end = len;

  // Trim leading/trailing whitespace
  while (start < end && (lineText[start] === ' ' || lineText[start] === '\t')) {
    start += 1;
  }
  while (end > start && (lineText[end - 1] === ' ' || lineText[end - 1] === '\t')) {
    end -= 1;
  }

  // Strip optional leading and trailing unescaped pipe
  if (start < end && lineText[start] === '|') {
    start += 1;
  }
  if (
    end > start &&
    lineText[end - 1] === '|' &&
    (end - 2 < start || lineText[end - 2] !== '\\')
  ) {
    end -= 1;
  }

  let cellStart = start;
  let inCode = false;

  for (let i = start; i <= end; i += 1) {
    const ch = i < end ? lineText[i] : '|';
    if (ch === '\\' && i + 1 < end) {
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      continue;
    }
    if (ch === '|' && !inCode) {
      let cFrom = cellStart;
      let cTo = i;
      while (cFrom < cTo && (lineText[cFrom] === ' ' || lineText[cFrom] === '\t')) {
        cFrom += 1;
      }
      while (cTo > cFrom && (lineText[cTo - 1] === ' ' || lineText[cTo - 1] === '\t')) {
        cTo -= 1;
      }
      const rawText = lineText.slice(cFrom, cTo).replace(/\\\|/g, '|');
      cells.push({
        text: rawText,
        from: lineFrom + cFrom,
        to: lineFrom + cTo,
      });
      cellStart = i + 1;
    }
  }

  return {
    cells,
    from: lineFrom,
    to: lineFrom + len,
  };
}

/**
 * Parses a GFM table block text (with its document start offset) into header,
 * alignments, and body rows with exact cell document offsets for click-to-edit.
 */
export function parseGfmTableText(
  tableText: string,
  tableFrom: number
): ParsedGfmTable | null {
  const lines: { text: string; from: number; to: number }[] = [];
  let cursor = 0;
  while (cursor <= tableText.length) {
    const nl = tableText.indexOf('\n', cursor);
    const end = nl === -1 ? tableText.length : nl;
    const raw = tableText.slice(cursor, end);
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    lines.push({
      text,
      from: tableFrom + cursor,
      to: tableFrom + end,
    });
    if (nl === -1) break;
    cursor = nl + 1;
  }

  if (lines.length < 2) return null;

  const headerLine = lines[0]!;
  const delimiterLine = lines[1]!;
  const alignments = parseTableDelimiterAlignments(delimiterLine.text);
  const header = splitTableRowWithOffsets(headerLine.text, headerLine.from);
  const rows = lines
    .slice(2)
    .filter((line) => line.text.trim().length > 0)
    .map((line) => splitTableRowWithOffsets(line.text, line.from));

  return {
    from: tableFrom,
    to: tableFrom + tableText.length,
    alignments,
    header,
    rows,
  };
}

export interface DomInlineRenderOptions {
  enableMath?: boolean;
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  targetDocument?: Document;
  isDisposed?: () => boolean;
  onAsyncLayout?: () => void;
}

function isSafeHttpUrlLocal(url: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(url.trim());
}

function parseHighlightsSimple(
  text: string
): { from: number; to: number; contentFrom: number; contentTo: number }[] {
  const matches: {
    from: number;
    to: number;
    contentFrom: number;
    contentTo: number;
  }[] = [];
  let i = 0;
  while (i < text.length - 3) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (
      text[i] === '=' &&
      text[i + 1] === '=' &&
      text[i + 2] !== '=' &&
      (i === 0 || text[i - 1] !== '=')
    ) {
      const start = i;
      const contentStart = i + 2;
      let j = contentStart;
      let end = -1;
      while (j < text.length - 1) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (
          text[j] === '=' &&
          text[j + 1] === '=' &&
          text[j + 2] !== '=' &&
          text[j - 1] !== '='
        ) {
          if (j > contentStart && text.slice(contentStart, j).trim().length > 0) {
            end = j;
          }
          break;
        }
        j += 1;
      }
      if (end !== -1) {
        matches.push({
          from: start,
          to: end + 2,
          contentFrom: contentStart,
          contentTo: end,
        });
        i = end + 2;
        continue;
      }
    }
    i += 1;
  }
  return matches;
}

function getDirectChildren(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    out.push(child);
  }
  return out;
}

const INLINE_DOM_NODES = new Set([
  'InlineCode',
  'HTMLTag',
  'Autolink',
  'URL',
  'Escape',
  'Link',
  'StrongEmphasis',
  'Emphasis',
  'Strikethrough',
]);

type DomInlineToken =
  | { kind: 'node'; from: number; to: number; node: SyntaxNode }
  | { kind: 'wikilink'; from: number; to: number; target: string; displayText: string }
  | { kind: 'highlight'; from: number; to: number; contentFrom: number; contentTo: number }
  | { kind: 'math'; from: number; to: number; tex: string };

function renderInlineDomSlice(
  container: HTMLElement,
  source: string,
  from: number,
  to: number,
  candidateNodes: SyntaxNode[],
  options: DomInlineRenderOptions
): void {
  const doc = options.targetDocument ?? document;
  if (from >= to) return;

  const lezerNodes = candidateNodes.filter((n) => {
    if (n.from < from || n.to > to) return false;
    if (!INLINE_DOM_NODES.has(n.name)) return false;
    if (n.name === 'Link' && !n.getChild('URL')) return false;
    return true;
  });

  const atomicRanges = lezerNodes
    .filter(
      (n) =>
        n.name === 'InlineCode' ||
        n.name === 'HTMLTag' ||
        n.name === 'Autolink' ||
        n.name === 'URL' ||
        n.name === 'Escape' ||
        n.name === 'Link'
    )
    .map((n) => ({ from: n.from, to: n.to }));

  const overlaps = (a: number, b: number, ranges: { from: number; to: number }[]) =>
    ranges.some((r) => a < r.to && b > r.from);

  const sliceText = source.slice(from, to);

  const mathMatches =
    options.enableMath !== false
      ? parseInlineMathInLine(sliceText, from).filter(
          (m) => !overlaps(m.from, m.to, atomicRanges)
        )
      : [];

  const protectedAfterMath = [
    ...atomicRanges,
    ...mathMatches.map((m) => ({ from: m.from, to: m.to })),
  ];

  const wikilinks = parseWikilinksInLine(sliceText, from).filter(
    (m) => !overlaps(m.from, m.to, protectedAfterMath)
  );

  const protectedAfterWiki = [
    ...protectedAfterMath,
    ...wikilinks.map((m) => ({ from: m.from, to: m.to })),
  ];

  const highlights = parseHighlightsSimple(sliceText)
    .map((m) => ({
      from: from + m.from,
      to: from + m.to,
      contentFrom: from + m.contentFrom,
      contentTo: from + m.contentTo,
    }))
    .filter((m) => !overlaps(m.from, m.to, protectedAfterWiki));

  const tokens: DomInlineToken[] = [
    ...lezerNodes.map((node) => ({
      kind: 'node' as const,
      from: node.from,
      to: node.to,
      node,
    })),
    ...mathMatches.map((m) => ({
      kind: 'math' as const,
      from: m.from,
      to: m.to,
      tex: m.tex,
    })),
    ...wikilinks.map((m) => ({
      kind: 'wikilink' as const,
      from: m.from,
      to: m.to,
      target: m.target,
      displayText: m.displayText,
    })),
    ...highlights.map((m) => ({
      kind: 'highlight' as const,
      from: m.from,
      to: m.to,
      contentFrom: m.contentFrom,
      contentTo: m.contentTo,
    })),
  ];

  const topTokens = tokens
    .filter(
      (t) =>
        !tokens.some(
          (o) =>
            t.from >= o.from &&
            t.to <= o.to &&
            (t.from > o.from || t.to < o.to)
        )
    )
    .sort((a, b) => a.from - b.from || b.to - a.to);

  let cursor = from;

  for (const token of topTokens) {
    if (token.from < cursor) continue;
    if (token.from > cursor) {
      container.appendChild(doc.createTextNode(source.slice(cursor, token.from)));
    }

    if (token.kind === 'math') {
      const span = doc.createElement('span');
      span.className = 'cm-lp-math-inline';
      span.textContent = `$${token.tex}$`;
      void renderKatexToElement(token.tex, false, doc)
        .then((el) => {
          if (options.isDisposed?.()) return;
          span.replaceChildren(el);
          options.onAsyncLayout?.();
        })
        .catch(() => {
          // Keep plain TeX fallback
        });
      container.appendChild(span);
      cursor = token.to;
      continue;
    }

    if (token.kind === 'wikilink') {
      const link = doc.createElement('span');
      link.className = 'cm-lp-wikilink';
      link.dataset.wikilink = token.target;
      link.textContent = token.displayText;
      if (options.onOpenWikilink) {
        link.addEventListener('mousedown', (event) => {
          event.preventDefault();
          event.stopPropagation();
          options.onOpenWikilink?.(token.target);
        });
      }
      container.appendChild(link);
      cursor = token.to;
      continue;
    }

    if (token.kind === 'highlight') {
      const mark = doc.createElement('mark');
      mark.className = 'cm-lp-highlight';
      const innerNodes = lezerNodes.filter(
        (n) => n.from >= token.contentFrom && n.to <= token.contentTo
      );
      renderInlineDomSlice(
        mark,
        source,
        token.contentFrom,
        token.contentTo,
        innerNodes,
        options
      );
      container.appendChild(mark);
      cursor = token.to;
      continue;
    }

    const { node } = token;
    const name = node.name;
    if (name === 'InlineCode') {
      const marks = node.getChildren('CodeMark');
      const open = marks[0];
      const close = marks[marks.length - 1];
      const codeFrom = open ? open.to : node.from;
      const codeTo = close && close !== open ? close.from : node.to;
      const code = doc.createElement('code');
      code.className = 'cm-lp-code';
      code.textContent = source.slice(codeFrom, Math.max(codeFrom, codeTo));
      container.appendChild(code);
    } else if (name === 'HTMLTag') {
      container.appendChild(doc.createTextNode(source.slice(node.from, node.to)));
    } else if (name === 'Escape') {
      const raw = source.slice(node.from, node.to);
      container.appendChild(doc.createTextNode(raw.length > 1 ? raw.slice(1) : raw));
    } else if (name === 'Autolink' || name === 'URL') {
      const raw = source.slice(node.from, node.to);
      const url =
        name === 'Autolink' && raw.startsWith('<') && raw.endsWith('>')
          ? raw.slice(1, -1).trim()
          : raw.trim();
      if (isSafeHttpUrlLocal(url)) {
        const a = doc.createElement('a');
        a.className = 'cm-lp-link';
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = url;
        a.addEventListener('mousedown', (event) => {
          if (options.onOpenLink) {
            event.preventDefault();
            event.stopPropagation();
            options.onOpenLink(url);
          }
        });
        container.appendChild(a);
      } else {
        container.appendChild(doc.createTextNode(raw));
      }
    } else if (name === 'Link') {
      const marks = node.getChildren('LinkMark');
      const urlNode = node.getChild('URL');
      const openBracket = marks[0];
      const closeBracket = marks[1];
      const rawUrl = urlNode ? source.slice(urlNode.from, urlNode.to).trim() : '';
      const labelFrom = openBracket ? openBracket.to : node.from;
      const labelTo = closeBracket ? closeBracket.from : node.to;
      const labelChildren = getDirectChildren(node).filter(
        (c) => c.from >= labelFrom && c.to <= labelTo
      );
      if (isSafeHttpUrlLocal(rawUrl)) {
        const a = doc.createElement('a');
        a.className = 'cm-lp-link';
        a.href = rawUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        renderInlineDomSlice(a, source, labelFrom, labelTo, labelChildren, options);
        a.addEventListener('mousedown', (event) => {
          if (options.onOpenLink) {
            event.preventDefault();
            event.stopPropagation();
            options.onOpenLink(rawUrl);
          }
        });
        container.appendChild(a);
      } else {
        const span = doc.createElement('span');
        renderInlineDomSlice(span, source, labelFrom, labelTo, labelChildren, options);
        container.appendChild(span);
      }
    } else if (
      name === 'StrongEmphasis' ||
      name === 'Emphasis' ||
      name === 'Strikethrough'
    ) {
      const markName =
        name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
      const marks = node.getChildren(markName);
      const open = marks[0];
      const close = marks[marks.length - 1];
      const innerFrom = open ? open.to : node.from;
      const innerTo = close && close !== open ? close.from : node.to;
      const innerChildren = getDirectChildren(node).filter(
        (c) => c.name !== markName
      );
      const tag =
        name === 'StrongEmphasis' ? 'strong' : name === 'Emphasis' ? 'em' : 'del';
      const el = doc.createElement(tag);
      renderInlineDomSlice(
        el,
        source,
        innerFrom,
        Math.max(innerFrom, innerTo),
        innerChildren,
        options
      );
      container.appendChild(el);
    }

    cursor = token.to;
  }

  if (cursor < to) {
    container.appendChild(doc.createTextNode(source.slice(cursor, to)));
  }
}

/**
 * Safely renders inline Markdown (bold, italic, strike, code, highlight, link,
 * wikilink, inline math) into a DOM container using pure DOM APIs (zero innerHTML).
 */
export function renderInlineMarkdownToDom(
  container: HTMLElement,
  text: string,
  options: DomInlineRenderOptions = {}
): void {
  if (!text) return;
  const tree = markdownLanguage.parser.parse(text);
  const candidateNodes: SyntaxNode[] = [];
  tree.iterate({
    enter(nodeRef) {
      if (INLINE_DOM_NODES.has(nodeRef.name)) {
        candidateNodes.push(nodeRef.node);
        return false;
      }
      return undefined;
    },
  });
  renderInlineDomSlice(container, text, 0, text.length, candidateNodes, options);
}
