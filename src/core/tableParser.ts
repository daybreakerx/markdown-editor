import { markdownLanguage } from '@codemirror/lang-markdown';
import type { Parser, SyntaxNode } from '@lezer/common';
import {
  createCalloutIconElement,
  parseCalloutFromBlockquoteText,
} from './callout';
import {
  getCachedLanguageParser,
  highlightCodeWithParser,
  loadLanguageParser,
} from './codeHighlight';
import { parseObsidianCommentsInDoc } from './comments';
import {
  parseBlockMathInDoc,
  parseInlineMathInLine,
  renderKatexToElement,
} from './math';
import { renderMermaidSvg, sanitizeSvgToElement } from './mermaid';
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

export interface DomBlockRenderOptions extends DomInlineRenderOptions {
  enableMermaid?: boolean;
  enableCodeHighlight?: boolean;
  enableCallouts?: boolean;
  mermaidLoadingLabel?: string;
  mermaidErrorLabel?: string;
  mathErrorLabel?: string;
  calloutToggleAria?: string;
  taskTodoAria?: string;
  taskDoneAria?: string;
  /** Internal recursion guard for nested callouts/blockquotes. */
  _depth?: number;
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
  'HardBreak',
  'Escape',
  'Link',
  'StrongEmphasis',
  'Emphasis',
  'Strikethrough',
]);

type DomInlineToken =
  | { kind: 'node'; from: number; to: number; node: SyntaxNode }
  | { kind: 'comment'; from: number; to: number }
  | {
      kind: 'wikilink';
      from: number;
      to: number;
      target: string;
      displayText: string;
    }
  | {
      kind: 'highlight';
      from: number;
      to: number;
      contentFrom: number;
      contentTo: number;
    }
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

  const overlaps = (
    a: number,
    b: number,
    ranges: { from: number; to: number }[]
  ) => ranges.some((r) => a < r.to && b > r.from);

  const sliceText = source.slice(from, to);

  // Detect inline Obsidian comments `%%...%%` so they render dimmed and exclude inner syntax
  const commentMatches = parseObsidianCommentsInDoc(sliceText, 0).map((c) => ({
    from: from + c.from,
    to: from + c.to,
  }));

  const lezerNodes = candidateNodes.filter((n) => {
    if (n.from < from || n.to > to) return false;
    if (!INLINE_DOM_NODES.has(n.name)) return false;
    if (n.name === 'Link' && !n.getChild('URL')) return false;
    if (overlaps(n.from, n.to, commentMatches)) return false;
    return true;
  });

  const atomicRanges = [
    ...commentMatches,
    ...lezerNodes
      .filter(
        (n) =>
          n.name === 'InlineCode' ||
          n.name === 'HTMLTag' ||
          n.name === 'Autolink' ||
          n.name === 'URL' ||
          n.name === 'HardBreak' ||
          n.name === 'Escape' ||
          n.name === 'Link'
      )
      .map((n) => ({ from: n.from, to: n.to })),
  ];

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
    ...commentMatches.map((c) => ({
      kind: 'comment' as const,
      from: c.from,
      to: c.to,
    })),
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
      target: m.target === '' && m.heading ? `#${m.heading}` : m.target,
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

    if (token.kind === 'comment') {
      const span = doc.createElement('span');
      span.className = 'cm-lp-comment';
      span.textContent = source.slice(token.from, token.to);
      container.appendChild(span);
      cursor = token.to;
      continue;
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
          if (event.button !== 0 || event.altKey) return;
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
    } else if (name === 'HardBreak') {
      container.appendChild(doc.createElement('br'));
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
 * wikilink, inline math, dimmed Obsidian comments) into a DOM container using
 * pure DOM APIs (zero innerHTML).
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

// ---------------------------------------------------------------------------
// Block-level Markdown DOM Renderer (used inside Live Preview Callouts, etc.)
// Pure DOM APIs — ZERO innerHTML.
// ---------------------------------------------------------------------------

const MAX_BLOCK_RENDER_DEPTH = 6;

function extractBlockMathFromParagraphLocal(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('$$') || !trimmed.endsWith('$$')) return null;
  if (trimmed.length <= 4) return null;
  const inner = trimmed.slice(2, -2).trim();
  return inner.length > 0 && !inner.includes('$$') ? inner : null;
}

function appendCodeTokens(
  codeEl: HTMLElement,
  code: string,
  parser: Parser,
  doc: Document
): void {
  const tokens = highlightCodeWithParser(code, parser);
  const frag = doc.createDocumentFragment();
  for (const tok of tokens) {
    if (tok.className) {
      const span = doc.createElement('span');
      span.className = tok.className;
      span.textContent = tok.text;
      frag.appendChild(span);
    } else {
      frag.appendChild(doc.createTextNode(tok.text));
    }
  }
  codeEl.replaceChildren(frag);
}

function renderDomMathBlock(
  tex: string,
  doc: Document,
  options: DomBlockRenderOptions
): HTMLElement {
  const wrap = doc.createElement('div');
  wrap.className = 'dme-math-block';
  const fallback = doc.createElement('code');
  fallback.className = 'dme-math-fallback';
  fallback.textContent = tex;
  wrap.appendChild(fallback);

  void renderKatexToElement(tex, true, doc)
    .then((el) => {
      if (options.isDisposed?.()) return;
      wrap.replaceChildren(el);
      options.onAsyncLayout?.();
    })
    .catch(() => {
      if (options.isDisposed?.()) return;
      wrap.classList.add('is-error');
      const err = doc.createElement('span');
      err.className = 'dme-math-error';
      err.textContent = `${options.mathErrorLabel ?? 'Math error'}: ${tex}`;
      wrap.replaceChildren(err);
      options.onAsyncLayout?.();
    });

  return wrap;
}

function renderDomTable(
  tableText: string,
  doc: Document,
  options: DomBlockRenderOptions
): HTMLElement | null {
  const parsed = parseGfmTableText(tableText, 0);
  if (!parsed) return null;

  const wrap = doc.createElement('div');
  wrap.className = 'cm-lp-table-wrap';
  const tableEl = doc.createElement('table');
  tableEl.className = 'cm-lp-table';

  const colCount = Math.max(
    parsed.header.cells.length,
    parsed.alignments.length,
    ...parsed.rows.map((r) => r.cells.length)
  );

  const thead = doc.createElement('thead');
  const headerTr = doc.createElement('tr');
  for (let c = 0; c < colCount; c += 1) {
    const cell = parsed.header.cells[c];
    const th = doc.createElement('th');
    const align = parsed.alignments[c];
    if (align) th.style.textAlign = align;
    if (cell) {
      renderInlineMarkdownToDom(th, cell.text, options);
    }
    headerTr.appendChild(th);
  }
  thead.appendChild(headerTr);
  tableEl.appendChild(thead);

  if (parsed.rows.length > 0) {
    const tbody = doc.createElement('tbody');
    for (const row of parsed.rows) {
      const tr = doc.createElement('tr');
      for (let c = 0; c < colCount; c += 1) {
        const cell = row.cells[c];
        const td = doc.createElement('td');
        const align = parsed.alignments[c];
        if (align) td.style.textAlign = align;
        if (cell) {
          renderInlineMarkdownToDom(td, cell.text, options);
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tableEl.appendChild(tbody);
  }

  wrap.appendChild(tableEl);
  return wrap;
}

function renderDomListItem(
  itemNode: SyntaxNode,
  source: string,
  doc: Document,
  options: DomBlockRenderOptions
): HTMLLIElement {
  const li = doc.createElement('li');
  const children = getDirectChildren(itemNode).filter(
    (c) => c.name !== 'ListMark'
  );

  let taskNode: SyntaxNode | null = null;
  let taskParentParagraph: SyntaxNode | null = null;

  for (const child of children) {
    if (child.name === 'Task') {
      taskNode = child;
      break;
    }
    if (child.name === 'Paragraph') {
      const nestedTask = child.getChild('Task');
      if (nestedTask) {
        taskNode = nestedTask;
        taskParentParagraph = child;
        break;
      }
    }
  }

  if (taskNode) {
    const marker = taskNode.getChild('TaskMarker');
    const markerText = marker ? source.slice(marker.from, marker.to) : '[ ]';
    const checked = markerText.toLowerCase() === '[x]';

    let textFrom = marker ? marker.to : taskNode.from;
    const textTo = taskParentParagraph ? taskParentParagraph.to : taskNode.to;
    if (source[textFrom] === ' ' || source[textFrom] === '\t') {
      textFrom += 1;
    }

    const inlineNodes = getDirectChildren(
      taskParentParagraph ?? taskNode
    ).filter(
      (c) =>
        c.name !== 'TaskMarker' &&
        c.name !== 'Task' &&
        c.from >= textFrom &&
        c.to <= textTo
    );
    if (taskParentParagraph) {
      for (const tc of getDirectChildren(taskNode)) {
        if (
          tc.name !== 'TaskMarker' &&
          tc.from >= textFrom &&
          tc.to <= textTo
        ) {
          inlineNodes.push(tc);
        }
      }
    }

    li.className = `dme-task-item${checked ? ' is-done' : ''}`;
    const row = doc.createElement('div');
    row.className = 'dme-task-row';
    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'cm-lp-checkbox';
    checkbox.checked = checked;
    checkbox.disabled = true;
    checkbox.setAttribute(
      'aria-label',
      checked
        ? (options.taskDoneAria ?? 'Done')
        : (options.taskTodoAria ?? 'Todo')
    );
    const labelSpan = doc.createElement('span');
    labelSpan.className = checked ? 'cm-lp-task-done' : 'dme-task-text';
    renderInlineDomSlice(
      labelSpan,
      source,
      textFrom,
      textTo,
      inlineNodes,
      options
    );
    row.append(checkbox, labelSpan);
    li.appendChild(row);

    const remainingBlocks = children.filter(
      (c) => c !== taskNode && c !== taskParentParagraph
    );
    if (remainingBlocks.length > 0) {
      renderDomBlockNodes(li, remainingBlocks, source, doc, options);
    }
    return li;
  }

  li.className = 'dme-list-item';
  if (children.length === 1 && children[0]?.name === 'Paragraph') {
    const p = children[0];
    renderInlineDomSlice(
      li,
      source,
      p.from,
      p.to,
      getDirectChildren(p),
      options
    );
    return li;
  }

  renderDomBlockNodes(li, children, source, doc, options);
  return li;
}

function renderDomBlockNode(
  node: SyntaxNode,
  source: string,
  doc: Document,
  options: DomBlockRenderOptions
): HTMLElement | null {
  const name = node.name;
  const depth = options._depth ?? 0;

  if (name.startsWith('ATXHeading') || name === 'SetextHeading1' || name === 'SetextHeading2') {
    const level = name.startsWith('ATXHeading')
      ? Math.min(6, Math.max(1, Number.parseInt(name.slice('ATXHeading'.length), 10) || 1))
      : name === 'SetextHeading1'
        ? 1
        : 2;
    let contentFrom = node.from;
    let contentTo = node.to;
    if (name.startsWith('ATXHeading')) {
      const marks = node.getChildren('HeaderMark');
      const openMark = marks[0];
      if (openMark) {
        contentFrom = openMark.to;
        while (
          contentFrom < contentTo &&
          (source[contentFrom] === ' ' || source[contentFrom] === '\t')
        ) {
          contentFrom += 1;
        }
      }
      if (marks.length > 1) {
        const closeMark = marks[marks.length - 1];
        if (closeMark && closeMark.from > contentFrom) {
          contentTo = closeMark.from;
          while (
            contentTo > contentFrom &&
            (source[contentTo - 1] === ' ' || source[contentTo - 1] === '\t')
          ) {
            contentTo -= 1;
          }
        }
      }
    } else {
      const underline = node.getChild('HeaderMark');
      if (underline) {
        contentTo = underline.from;
        while (
          contentTo > contentFrom &&
          (source[contentTo - 1] === '\n' || source[contentTo - 1] === '\r')
        ) {
          contentTo -= 1;
        }
      }
    }
    const h = doc.createElement(`h${level}`);
    h.className = `dme-heading dme-h${level}`;
    const inlineChildren = getDirectChildren(node).filter(
      (c) => c.name !== 'HeaderMark' && c.from >= contentFrom && c.to <= contentTo
    );
    renderInlineDomSlice(h, source, contentFrom, contentTo, inlineChildren, options);
    return h;
  }

  if (name === 'Paragraph') {
    if (options.enableMath !== false) {
      const raw = source.slice(node.from, node.to);
      const blockTex = extractBlockMathFromParagraphLocal(raw);
      if (blockTex !== null) {
        return renderDomMathBlock(blockTex, doc, options);
      }
    }
    const p = doc.createElement('p');
    p.className = 'dme-callout-paragraph';
    renderInlineDomSlice(
      p,
      source,
      node.from,
      node.to,
      getDirectChildren(node),
      options
    );
    return p;
  }

  if (name === 'Table') {
    return renderDomTable(source.slice(node.from, node.to), doc, options);
  }

  if (name === 'BulletList') {
    const items = node.getChildren('ListItem');
    const isTaskList = items.some(
      (item) =>
        item.getChild('Task') !== null ||
        item.getChild('Paragraph')?.getChild('Task') !== null
    );
    const ul = doc.createElement('ul');
    ul.className = isTaskList ? 'dme-list dme-task-list' : 'dme-list';
    for (const item of items) {
      ul.appendChild(renderDomListItem(item, source, doc, options));
    }
    return ul;
  }

  if (name === 'OrderedList') {
    const items = node.getChildren('ListItem');
    const ol = doc.createElement('ol');
    ol.className = 'dme-list dme-ordered-list';
    const firstMark = items[0]?.getChild('ListMark');
    if (firstMark) {
      const startNum = Number.parseInt(
        source.slice(firstMark.from, firstMark.to),
        10
      );
      if (Number.isFinite(startNum) && startNum !== 1) {
        ol.start = startNum;
      }
    }
    for (const item of items) {
      ol.appendChild(renderDomListItem(item, source, doc, options));
    }
    return ol;
  }

  if (name === 'Blockquote') {
    if (options.enableCallouts !== false && depth < MAX_BLOCK_RENDER_DEPTH) {
      const rawQuote = source.slice(node.from, node.to);
      const parsedCallout = parseCalloutFromBlockquoteText(rawQuote);
      if (parsedCallout) {
        const collapsible = parsedCallout.header.fold !== null;
        let collapsed = parsedCallout.header.fold === '-';

        const nested = doc.createElement('div');
        nested.className = `dme-callout dme-callout-${parsedCallout.header.normalizedType}${
          collapsed ? ' is-collapsed' : ''
        }`;
        nested.dataset.callout = parsedCallout.header.normalizedType;

        const headerEl: HTMLElement = doc.createElement(
          collapsible ? 'button' : 'div'
        );
        headerEl.className = `dme-callout-header${collapsible ? ' is-collapsible' : ''}`;
        if (collapsible) {
          (headerEl as HTMLButtonElement).type = 'button';
          headerEl.setAttribute('aria-expanded', String(!collapsed));
          headerEl.setAttribute(
            'aria-label',
            `${options.calloutToggleAria ?? 'Toggle'}: ${parsedCallout.header.title}`
          );
        }

        const iconSpan = doc.createElement('span');
        iconSpan.className = 'dme-callout-icon';
        iconSpan.appendChild(
          createCalloutIconElement(parsedCallout.header.normalizedType, doc)
        );
        const titleSpan = doc.createElement('span');
        titleSpan.className = 'dme-callout-title';
        renderInlineMarkdownToDom(titleSpan, parsedCallout.header.title, options);
        headerEl.append(iconSpan, titleSpan);

        if (collapsible) {
          const chevron = doc.createElement('span');
          chevron.className = 'dme-callout-fold';
          chevron.setAttribute('aria-hidden', 'true');
          const svgNs = 'http://www.w3.org/2000/svg';
          const svg = doc.createElementNS(svgNs, 'svg');
          svg.setAttribute('width', '12');
          svg.setAttribute('height', '12');
          svg.setAttribute('viewBox', '0 0 12 12');
          svg.setAttribute('fill', 'none');
          const path = doc.createElementNS(svgNs, 'path');
          path.setAttribute('d', 'M3 4.5L6 7.5L9 4.5');
          path.setAttribute('stroke', 'currentColor');
          path.setAttribute('stroke-width', '1.6');
          path.setAttribute('stroke-linecap', 'round');
          path.setAttribute('stroke-linejoin', 'round');
          svg.appendChild(path);
          chevron.appendChild(svg);
          headerEl.appendChild(chevron);
        }

        nested.appendChild(headerEl);

        const bodyEl = doc.createElement('div');
        bodyEl.className = 'dme-callout-content';
        if (parsedCallout.bodyMarkdown) {
          renderBlockMarkdownToDom(bodyEl, parsedCallout.bodyMarkdown, {
            ...options,
            _depth: depth + 1,
          });
        }
        if (collapsed) {
          bodyEl.hidden = true;
        }
        nested.appendChild(bodyEl);

        if (collapsible) {
          const toggle = () => {
            collapsed = !collapsed;
            nested.classList.toggle('is-collapsed', collapsed);
            headerEl.setAttribute('aria-expanded', String(!collapsed));
            bodyEl.hidden = collapsed;
            options.onAsyncLayout?.();
          };
          headerEl.addEventListener('mousedown', (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            toggle();
          });
          headerEl.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.stopPropagation();
            toggle();
          });
        }

        return nested;
      }
    }

    const bq = doc.createElement('blockquote');
    bq.className = 'dme-quote';
    const innerBlocks = getDirectChildren(node).filter(
      (c) => c.name !== 'QuoteMark'
    );
    renderDomBlockNodes(bq, innerBlocks, source, doc, {
      ...options,
      _depth: depth + 1,
    });
    return bq;
  }

  if (name === 'FencedCode') {
    const infoNode = node.getChild('CodeInfo');
    const textNode = node.getChild('CodeText');
    const lang = infoNode ? source.slice(infoNode.from, infoNode.to).trim() : '';
    const code = textNode ? source.slice(textNode.from, textNode.to) : '';

    if (options.enableMermaid !== false && lang.toLowerCase() === 'mermaid') {
      const wrap = doc.createElement('div');
      wrap.className = 'dme-mermaid-block';
      const body = doc.createElement('div');
      body.className = 'dme-mermaid-body';
      const loading = doc.createElement('div');
      loading.className = 'dme-mermaid-loading';
      loading.textContent = options.mermaidLoadingLabel ?? 'Rendering diagram…';
      body.appendChild(loading);
      wrap.appendChild(body);

      void renderMermaidSvg(code)
        .then((svgMarkup) => {
          if (options.isDisposed?.()) return;
          const svgEl = sanitizeSvgToElement(svgMarkup, doc);
          if (!svgEl) {
            wrap.classList.add('is-error');
            const err = doc.createElement('div');
            err.className = 'dme-mermaid-error';
            err.textContent = options.mermaidErrorLabel ?? 'Mermaid error';
            body.replaceChildren(err);
          } else {
            wrap.classList.add('is-loaded');
            body.replaceChildren(svgEl);
          }
          options.onAsyncLayout?.();
        })
        .catch(() => {
          if (options.isDisposed?.()) return;
          wrap.classList.add('is-error');
          const err = doc.createElement('div');
          err.className = 'dme-mermaid-error';
          err.textContent = options.mermaidErrorLabel ?? 'Mermaid error';
          body.replaceChildren(err);
          options.onAsyncLayout?.();
        });

      return wrap;
    }

    const pre = doc.createElement('pre');
    pre.className = 'dme-code-block';
    const codeEl = doc.createElement('code');
    if (lang) codeEl.dataset.language = lang;
    codeEl.textContent = code;
    pre.appendChild(codeEl);

    if (options.enableCodeHighlight !== false && lang) {
      const cached = getCachedLanguageParser(lang);
      if (cached) {
        appendCodeTokens(codeEl, code, cached, doc);
      } else if (cached === undefined) {
        void loadLanguageParser(lang).then((loaded) => {
          if (!loaded || options.isDisposed?.()) return;
          appendCodeTokens(codeEl, code, loaded, doc);
        });
      }
    }

    return pre;
  }

  if (name === 'CodeBlock') {
    const raw = source.slice(node.from, node.to);
    const dedented = raw
      .split('\n')
      .map((line) => line.replace(/^(?: {4}|\t)/, ''))
      .join('\n');
    const pre = doc.createElement('pre');
    pre.className = 'dme-code-block';
    const codeEl = doc.createElement('code');
    codeEl.textContent = dedented;
    pre.appendChild(codeEl);
    return pre;
  }

  if (name === 'HorizontalRule') {
    const hr = doc.createElement('hr');
    hr.className = 'dme-hr';
    return hr;
  }

  if (name === 'HTMLBlock') {
    const pre = doc.createElement('pre');
    pre.className = 'dme-html-text';
    pre.textContent = source.slice(node.from, node.to);
    return pre;
  }

  if (name === 'CommentBlock' || name === 'LinkReference') {
    return null;
  }

  const fallback = source.slice(node.from, node.to).trim();
  if (!fallback) return null;
  const p = doc.createElement('p');
  p.className = 'dme-callout-paragraph';
  p.textContent = fallback;
  return p;
}

function renderDomBlockNodes(
  container: HTMLElement,
  nodes: SyntaxNode[],
  source: string,
  doc: Document,
  options: DomBlockRenderOptions
): void {
  const commentRanges = parseObsidianCommentsInDoc(source, 0);
  const blockMathMatches =
    options.enableMath !== false && nodes.length > 0
      ? parseBlockMathInDoc(source, 0).filter(
          (m) => !commentRanges.some((c) => m.from < c.to && m.to > c.from)
        )
      : [];

  if (blockMathMatches.length === 0) {
    for (const node of nodes) {
      const el = renderDomBlockNode(node, source, doc, options);
      if (el) container.appendChild(el);
    }
    return;
  }

  const emittedMathIndices = new Set<number>();
  for (const node of nodes) {
    const mathIdx = blockMathMatches.findIndex(
      (m) => node.from >= m.from && node.to <= m.to
    );
    if (mathIdx !== -1) {
      if (!emittedMathIndices.has(mathIdx)) {
        emittedMathIndices.add(mathIdx);
        const match = blockMathMatches[mathIdx]!;
        container.appendChild(renderDomMathBlock(match.tex, doc, options));
      }
      continue;
    }
    const el = renderDomBlockNode(node, source, doc, options);
    if (el) container.appendChild(el);
  }
}

/**
 * Safely renders full block-level Markdown (paragraphs, GFM tables, bullet/ordered/task
 * lists, nested blockquotes & Obsidian Callouts, fenced/indented code blocks, Mermaid,
 * block math, headings, horizontal rules, dimmed Obsidian comments) into a DOM container
 * using pure DOM APIs (zero innerHTML).
 */
export function renderBlockMarkdownToDom(
  container: HTMLElement,
  markdown: string,
  options: DomBlockRenderOptions = {}
): void {
  if (!markdown) return;
  const doc = options.targetDocument ?? document;
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const tree = markdownLanguage.parser.parse(normalized);
  renderDomBlockNodes(
    container,
    getDirectChildren(tree.topNode),
    normalized,
    doc,
    options
  );
}
