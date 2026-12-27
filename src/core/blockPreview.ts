import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Range } from '@codemirror/state';
import { StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
} from '@codemirror/view';
import {
  createCalloutIconElement,
  parseCalloutFromBlockquoteText,
  type ParsedCalloutHeader,
} from './callout';
import { parseObsidianCommentsInDoc } from './comments';
import { parseFrontmatterBlock } from './frontmatter';
import { resolveEditorFeatures, resolveEditorLabels } from './labels';
import { parseBlockMathInDoc, renderKatexToElement } from './math';
import { renderMermaidSvg, sanitizeSvgToElement } from './mermaid';
import {
  parseGfmTableText,
  renderBlockMarkdownToDom,
  renderInlineMarkdownToDom,
  type ParsedGfmTable,
} from './tableParser';
import type { EditorFeatures, EditorLabels } from './types';

export interface BlockPreviewOptions {
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  getLabels?: () => Required<EditorLabels>;
  getFeatures?: () => Required<EditorFeatures>;
  /** StateEffect constructor/instance whose presence triggers a rebuild (e.g. refreshLivePreviewEffect). */
  isRefreshEffect?: (effect: { is: (type: never) => boolean }) => boolean;
}

function selectionTouchesRange(
  state: EditorState,
  from: number,
  to: number
): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function focusEditorAt(view: EditorView, pos: number): void {
  if (view.state.readOnly) return;
  const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
  view.dispatch({
    selection: { anchor: clamped },
    scrollIntoView: true,
  });
  view.focus();
}

function createBlockShell(
  kind: 'table' | 'mermaid' | 'math' | 'callout'
): HTMLDivElement {
  const shell = document.createElement('div');
  shell.className = `cm-lp-block-shell cm-lp-block-shell-${kind}`;
  return shell;
}

// ---------------------------------------------------------------------------
// 1. GFM Table Block Widget
// ---------------------------------------------------------------------------

class TableBlockWidget extends WidgetType {
  constructor(
    private readonly table: ParsedGfmTable,
    private readonly rawText: string,
    private readonly readOnly: boolean,
    private readonly editHint: string,
    private readonly enableMath: boolean,
    private readonly onOpenLink?: (url: string) => void,
    private readonly onOpenWikilink?: (target: string) => void
  ) {
    super();
  }

  override get estimatedHeight(): number {
    return 40 + this.table.rows.length * 34;
  }

  eq(other: TableBlockWidget): boolean {
    return (
      other.rawText === this.rawText &&
      other.table.from === this.table.from &&
      other.readOnly === this.readOnly &&
      other.editHint === this.editHint &&
      other.enableMath === this.enableMath &&
      other.onOpenLink === this.onOpenLink &&
      other.onOpenWikilink === this.onOpenWikilink
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const shell = createBlockShell('table');
    const wrap = document.createElement('div');
    wrap.className = `cm-lp-table-wrap${this.readOnly ? ' is-readonly' : ''}`;
    wrap.dataset.blockPreview = 'table';
    const isDisposed = () => shell.dataset.lpDisposed === '1';
    const onAsyncLayout = () => view.requestMeasure();

    if (!this.readOnly && this.editHint) {
      wrap.title = this.editHint;
    }

    const tableEl = document.createElement('table');
    tableEl.className = 'cm-lp-table';

    const colCount = Math.max(
      this.table.header.cells.length,
      this.table.alignments.length,
      ...this.table.rows.map((r) => r.cells.length)
    );

    const bindCellClick = (el: HTMLElement, offset: number) => {
      if (this.readOnly) return;
      el.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-wikilink], a.cm-lp-link')) return;
        event.preventDefault();
        event.stopPropagation();
        focusEditorAt(view, offset);
      });
    };

    const thead = document.createElement('thead');
    const headerTr = document.createElement('tr');
    for (let c = 0; c < colCount; c += 1) {
      const cell = this.table.header.cells[c];
      const th = document.createElement('th');
      const align = this.table.alignments[c];
      if (align) th.style.textAlign = align;
      const cellOffset = cell ? cell.from : this.table.header.to;
      th.dataset.cellFrom = String(cellOffset);
      if (cell) {
        renderInlineMarkdownToDom(th, cell.text, {
          enableMath: this.enableMath,
          onOpenLink: this.onOpenLink,
          onOpenWikilink: this.onOpenWikilink,
          isDisposed,
          onAsyncLayout,
        });
      }
      bindCellClick(th, cellOffset);
      headerTr.appendChild(th);
    }
    thead.appendChild(headerTr);
    tableEl.appendChild(thead);

    if (this.table.rows.length > 0) {
      const tbody = document.createElement('tbody');
      for (const row of this.table.rows) {
        const tr = document.createElement('tr');
        for (let c = 0; c < colCount; c += 1) {
          const cell = row.cells[c];
          const td = document.createElement('td');
          const align = this.table.alignments[c];
          if (align) td.style.textAlign = align;
          const cellOffset = cell ? cell.from : row.to;
          td.dataset.cellFrom = String(cellOffset);
          if (cell) {
            renderInlineMarkdownToDom(td, cell.text, {
              enableMath: this.enableMath,
              onOpenLink: this.onOpenLink,
              onOpenWikilink: this.onOpenWikilink,
              isDisposed,
              onAsyncLayout,
            });
          }
          bindCellClick(td, cellOffset);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tableEl.appendChild(tbody);
    }

    wrap.appendChild(tableEl);

    if (!this.readOnly) {
      wrap.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-wikilink], a.cm-lp-link')) return;
        event.preventDefault();
        event.stopPropagation();
        focusEditorAt(view, this.table.from);
      });
    }

    shell.appendChild(wrap);
    return shell;
  }

  destroy(dom: HTMLElement): void {
    dom.dataset.lpDisposed = '1';
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// ---------------------------------------------------------------------------
// 2. Mermaid Block Widget (Pele lazy)
// ---------------------------------------------------------------------------

class MermaidBlockWidget extends WidgetType {
  constructor(
    private readonly source: string,
    private readonly editPos: number,
    private readonly readOnly: boolean,
    private readonly loadingLabel: string,
    private readonly errorLabel: string,
    private readonly editHint: string
  ) {
    super();
  }

  override get estimatedHeight(): number {
    return 180;
  }

  eq(other: MermaidBlockWidget): boolean {
    return (
      other.source === this.source &&
      other.editPos === this.editPos &&
      other.readOnly === this.readOnly &&
      other.loadingLabel === this.loadingLabel &&
      other.errorLabel === this.errorLabel &&
      other.editHint === this.editHint
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const shell = createBlockShell('mermaid');
    const wrap = document.createElement('div');
    wrap.className = `cm-lp-mermaid-wrap dme-mermaid-block${this.readOnly ? ' is-readonly' : ''}`;
    wrap.dataset.blockPreview = 'mermaid';

    if (!this.readOnly && this.editHint) {
      const hint = document.createElement('span');
      hint.className = 'dme-mermaid-hint';
      hint.textContent = this.editHint;
      wrap.appendChild(hint);
    }

    const body = document.createElement('div');
    body.className = 'dme-mermaid-body';
    const loading = document.createElement('div');
    loading.className = 'dme-mermaid-loading';
    loading.textContent = this.loadingLabel;
    body.appendChild(loading);
    wrap.appendChild(body);

    const isDisposed = () => shell.dataset.lpDisposed === '1';

    const showError = (errMsg?: string) => {
      if (isDisposed()) return;
      wrap.classList.add('is-error');
      const errBox = document.createElement('div');
      errBox.className = 'dme-mermaid-error';
      const title = document.createElement('div');
      title.className = 'dme-mermaid-error-title';
      title.textContent = errMsg ? `${this.errorLabel}: ${errMsg}` : this.errorLabel;
      const pre = document.createElement('pre');
      pre.className = 'dme-mermaid-error-source';
      const code = document.createElement('code');
      code.textContent = this.source;
      pre.appendChild(code);
      errBox.append(title, pre);
      body.replaceChildren(errBox);
      view.requestMeasure();
    };

    void renderMermaidSvg(this.source)
      .then((svgMarkup) => {
        if (isDisposed()) return;
        const svgEl = sanitizeSvgToElement(svgMarkup, document);
        if (!svgEl) {
          showError();
          return;
        }
        wrap.classList.remove('is-error');
        wrap.classList.add('is-loaded');
        body.replaceChildren(svgEl);
        view.requestMeasure();
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : undefined;
        showError(msg);
      });

    if (!this.readOnly) {
      wrap.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        focusEditorAt(view, this.editPos);
      });
    }

    shell.appendChild(wrap);
    return shell;
  }

  destroy(dom: HTMLElement): void {
    dom.dataset.lpDisposed = '1';
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// ---------------------------------------------------------------------------
// 3. Block Math (`$$...$$`) Widget (KaTeX lazy)
// ---------------------------------------------------------------------------

class MathBlockWidget extends WidgetType {
  constructor(
    private readonly tex: string,
    private readonly editPos: number,
    private readonly readOnly: boolean,
    private readonly errorLabel: string
  ) {
    super();
  }

  override get estimatedHeight(): number {
    return 68;
  }

  eq(other: MathBlockWidget): boolean {
    return (
      other.tex === this.tex &&
      other.editPos === this.editPos &&
      other.readOnly === this.readOnly &&
      other.errorLabel === this.errorLabel
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const shell = createBlockShell('math');
    const wrap = document.createElement('div');
    wrap.className = `cm-lp-math-block dme-math-block${this.readOnly ? ' is-readonly' : ''}`;
    wrap.dataset.blockPreview = 'math';

    const fallback = document.createElement('code');
    fallback.className = 'dme-math-fallback';
    fallback.textContent = this.tex;
    wrap.appendChild(fallback);

    const isDisposed = () => shell.dataset.lpDisposed === '1';

    void renderKatexToElement(this.tex, true, document)
      .then((el) => {
        if (isDisposed()) return;
        wrap.replaceChildren(el);
        view.requestMeasure();
      })
      .catch(() => {
        if (isDisposed()) return;
        wrap.classList.add('is-error');
        const err = document.createElement('span');
        err.className = 'dme-math-error';
        err.textContent = `${this.errorLabel}: ${this.tex}`;
        wrap.replaceChildren(err);
        view.requestMeasure();
      });

    if (!this.readOnly) {
      wrap.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        focusEditorAt(view, this.editPos);
      });
    }

    shell.appendChild(wrap);
    return shell;
  }

  destroy(dom: HTMLElement): void {
    dom.dataset.lpDisposed = '1';
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// ---------------------------------------------------------------------------
// 4. Obsidian Callout Block Widget
// ---------------------------------------------------------------------------

class CalloutBlockWidget extends WidgetType {
  constructor(
    private readonly header: ParsedCalloutHeader,
    private readonly bodyMarkdown: string,
    private readonly editPos: number,
    private readonly readOnly: boolean,
    private readonly labels: Required<EditorLabels>,
    private readonly features: Required<EditorFeatures>,
    private readonly onOpenLink?: (url: string) => void,
    private readonly onOpenWikilink?: (target: string) => void
  ) {
    super();
  }

  override get estimatedHeight(): number {
    if (this.header.fold === '-') return 44;
    const lineCount = this.bodyMarkdown
      ? this.bodyMarkdown.split('\n').length
      : 0;
    return 68 + lineCount * 22;
  }

  eq(other: CalloutBlockWidget): boolean {
    return (
      other.header.rawType === this.header.rawType &&
      other.header.fold === this.header.fold &&
      other.header.title === this.header.title &&
      other.bodyMarkdown === this.bodyMarkdown &&
      other.editPos === this.editPos &&
      other.readOnly === this.readOnly &&
      other.labels.calloutToggleAria === this.labels.calloutToggleAria &&
      other.labels.mermaidLoading === this.labels.mermaidLoading &&
      other.labels.mermaidError === this.labels.mermaidError &&
      other.labels.mathError === this.labels.mathError &&
      other.features.math === this.features.math &&
      other.features.mermaid === this.features.mermaid &&
      other.features.codeHighlight === this.features.codeHighlight &&
      other.features.callouts === this.features.callouts &&
      other.onOpenLink === this.onOpenLink &&
      other.onOpenWikilink === this.onOpenWikilink
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const shell = createBlockShell('callout');
    const collapsible = this.header.fold !== null;
    let collapsed = this.header.fold === '-';

    const card = document.createElement('div');
    card.className = `dme-callout cm-lp-callout dme-callout-${this.header.normalizedType}${
      collapsed ? ' is-collapsed' : ''
    }${this.readOnly ? ' is-readonly' : ''}`;
    card.dataset.callout = this.header.normalizedType;
    card.dataset.blockPreview = 'callout';
    const isDisposed = () => shell.dataset.lpDisposed === '1';
    const onAsyncLayout = () => view.requestMeasure();

    const headerEl: HTMLElement = document.createElement(collapsible ? 'button' : 'div');
    headerEl.className = `dme-callout-header${collapsible ? ' is-collapsible' : ''}`;
    if (collapsible) {
      (headerEl as HTMLButtonElement).type = 'button';
      headerEl.setAttribute('aria-expanded', String(!collapsed));
      headerEl.setAttribute(
        'aria-label',
        `${this.labels.calloutToggleAria}: ${this.header.title}`
      );
    }

    const iconSpan = document.createElement('span');
    iconSpan.className = 'dme-callout-icon';
    iconSpan.appendChild(createCalloutIconElement(this.header.normalizedType, document));

    const titleSpan = document.createElement('span');
    titleSpan.className = 'dme-callout-title';
    renderInlineMarkdownToDom(titleSpan, this.header.title, {
      enableMath: this.features.math,
      onOpenLink: this.onOpenLink,
      onOpenWikilink: this.onOpenWikilink,
      isDisposed,
      onAsyncLayout,
    });

    headerEl.append(iconSpan, titleSpan);

    if (collapsible) {
      const chevron = document.createElement('span');
      chevron.className = 'dme-callout-fold';
      chevron.setAttribute('aria-hidden', 'true');
      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNs, 'svg');
      svg.setAttribute('width', '12');
      svg.setAttribute('height', '12');
      svg.setAttribute('viewBox', '0 0 12 12');
      svg.setAttribute('fill', 'none');
      const path = document.createElementNS(svgNs, 'path');
      path.setAttribute('d', 'M3 4.5L6 7.5L9 4.5');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.6');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
      chevron.appendChild(svg);
      headerEl.appendChild(chevron);
    }

    card.appendChild(headerEl);

    const contentEl = document.createElement('div');
    contentEl.className = 'dme-callout-content';
    if (this.bodyMarkdown) {
      renderBlockMarkdownToDom(contentEl, this.bodyMarkdown, {
        enableMath: this.features.math,
        enableMermaid: this.features.mermaid,
        enableCodeHighlight: this.features.codeHighlight,
        enableCallouts: this.features.callouts,
        mermaidLoadingLabel: this.labels.mermaidLoading,
        mermaidErrorLabel: this.labels.mermaidError,
        mathErrorLabel: this.labels.mathError,
        calloutToggleAria: this.labels.calloutToggleAria,
        taskTodoAria: this.labels.taskTodoAria,
        taskDoneAria: this.labels.taskDoneAria,
        onOpenLink: this.onOpenLink,
        onOpenWikilink: this.onOpenWikilink,
        isDisposed,
        onAsyncLayout,
      });
    }
    if (collapsed) {
      contentEl.hidden = true;
    }
    card.appendChild(contentEl);

    if (collapsible) {
      const toggleCollapse = () => {
        collapsed = !collapsed;
        card.classList.toggle('is-collapsed', collapsed);
        headerEl.setAttribute('aria-expanded', String(!collapsed));
        contentEl.hidden = collapsed;
        view.requestMeasure();
      };
      headerEl.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        toggleCollapse();
      });
      headerEl.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        toggleCollapse();
      });
    } else if (!this.readOnly) {
      headerEl.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-wikilink], a.cm-lp-link')) return;
        event.preventDefault();
        event.stopPropagation();
        focusEditorAt(view, this.editPos);
      });
    }

    if (!this.readOnly) {
      contentEl.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (
          target?.closest(
            '[data-wikilink], a.cm-lp-link, .dme-callout-header.is-collapsible'
          )
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        focusEditorAt(view, this.editPos);
      });
    }

    shell.appendChild(card);
    return shell;
  }

  destroy(dom: HTMLElement): void {
    dom.dataset.lpDisposed = '1';
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// ---------------------------------------------------------------------------
// Unified StateField builder
// ---------------------------------------------------------------------------

function overlapsAny(
  from: number,
  to: number,
  ranges: readonly { from: number; to: number }[]
): boolean {
  return ranges.some((r) => from < r.to && to > r.from);
}

function isContainedInAny(
  from: number,
  to: number,
  ranges: readonly { from: number; to: number }[]
): boolean {
  return ranges.some((r) => r.from <= from && to <= r.to);
}

function buildBlockPreviewDecorations(
  state: EditorState,
  options: BlockPreviewOptions
): DecorationSet {
  const features = options.getFeatures
    ? options.getFeatures()
    : resolveEditorFeatures();
  const labels = options.getLabels ? options.getLabels() : resolveEditorLabels();

  if (
    !features.tables &&
    !features.mermaid &&
    !features.math &&
    !features.callouts
  ) {
    return Decoration.none;
  }

  const docText = state.doc.toString();
  const frontmatter = parseFrontmatterBlock(docText);
  const frontmatterEnd = frontmatter
    ? state.doc.lineAt(Math.min(frontmatter.to, state.doc.length)).to
    : 0;
  const commentRanges = parseObsidianCommentsInDoc(docText, frontmatterEnd);

  const tree = syntaxTree(state);
  const decos: Range<Decoration>[] = [];
  const claimedRanges: { from: number; to: number }[] = [];

  if (frontmatterEnd > 0) {
    claimedRanges.push({ from: 0, to: frontmatterEnd });
  }

  tree.iterate({
    enter(node) {
      if (node.name === 'Document') return;
      if (node.from < frontmatterEnd) return;
      if (overlapsAny(node.from, node.to, claimedRanges)) return false;
      if (isContainedInAny(node.from, node.to, commentRanges)) return false;

      // 1. GFM Table
      if (features.tables && node.name === 'Table') {
        const from = node.from;
        const to = Math.min(node.to, state.doc.length);
        if (!state.readOnly && selectionTouchesRange(state, from, to)) {
          claimedRanges.push({ from, to });
          return false;
        }
        const rawText = state.sliceDoc(from, to);
        const parsed = parseGfmTableText(rawText, from);
        if (parsed) {
          decos.push(
            Decoration.replace({
              block: true,
              widget: new TableBlockWidget(
                parsed,
                rawText,
                state.readOnly,
                labels.tableEditHint,
                features.math,
                options.onOpenLink,
                options.onOpenWikilink
              ),
            }).range(from, to)
          );
          claimedRanges.push({ from, to });
        }
        return false;
      }

      // 2. Mermaid FencedCode
      if (features.mermaid && node.name === 'FencedCode') {
        const infoNode = node.node.getChild('CodeInfo');
        const lang = infoNode
          ? state.sliceDoc(infoNode.from, infoNode.to).trim().toLowerCase()
          : '';
        if (lang !== 'mermaid') {
          claimedRanges.push({ from: node.from, to: node.to });
          return false;
        }

        const from = node.from;
        const to = Math.min(node.to, state.doc.length);
        if (!state.readOnly && selectionTouchesRange(state, from, to)) {
          claimedRanges.push({ from, to });
          return false;
        }

        const textNode = node.node.getChild('CodeText');
        const source = textNode ? state.sliceDoc(textNode.from, textNode.to) : '';
        const editPos = textNode ? textNode.from : from;

        decos.push(
          Decoration.replace({
            block: true,
            widget: new MermaidBlockWidget(
              source,
              editPos,
              state.readOnly,
              labels.mermaidLoading,
              labels.mermaidError,
              labels.mermaidEditHint
            ),
          }).range(from, to)
        );
        claimedRanges.push({ from, to });
        return false;
      }

      // 3. Obsidian Callout (`> [!type]`)
      if (features.callouts && node.name === 'Blockquote') {
        const from = node.from;
        const to = Math.min(node.to, state.doc.length);
        const rawText = state.sliceDoc(from, to);
        const parsed = parseCalloutFromBlockquoteText(rawText);
        if (!parsed) return;

        if (!state.readOnly && selectionTouchesRange(state, from, to)) {
          claimedRanges.push({ from, to });
          return false;
        }

        decos.push(
          Decoration.replace({
            block: true,
            widget: new CalloutBlockWidget(
              parsed.header,
              parsed.bodyMarkdown,
              from,
              state.readOnly,
              labels,
              features,
              options.onOpenLink,
              options.onOpenWikilink
            ),
          }).range(from, to)
        );
        claimedRanges.push({ from, to });
        return false;
      }
    },
  });

  // 4. Block Math (`$$...$$`)
  if (features.math) {
    const mathBlocks = parseBlockMathInDoc(docText, frontmatterEnd);
    for (const block of mathBlocks) {
      const from = Math.max(0, block.from);
      const to = Math.min(block.to, state.doc.length);
      if (from >= to) continue;
      if (overlapsAny(from, to, claimedRanges)) continue;
      if (overlapsAny(from, to, commentRanges)) continue;
      if (!state.readOnly && selectionTouchesRange(state, from, to)) continue;

      decos.push(
        Decoration.replace({
          block: true,
          widget: new MathBlockWidget(
            block.tex,
            block.contentFrom,
            state.readOnly,
            labels.mathError
          ),
        }).range(from, to)
      );
      claimedRanges.push({ from, to });
    }
  }

  return Decoration.set(decos, true);
}

/**
 * CodeMirror 6 `StateField` extension that provides all multi-line block preview
 * widgets (GFM Tables, Mermaid diagrams, Block Math, and Obsidian Callouts).
 * Using a StateField avoids CodeMirror 6's ViewPlugin line-break replacement restriction.
 */
export function createBlockPreviewExtension(
  options: BlockPreviewOptions = {}
): Extension {
  return StateField.define<DecorationSet>({
    create(state) {
      return buildBlockPreviewDecorations(state, options);
    },
    update(decorations, transaction) {
      const refreshed =
        options.isRefreshEffect &&
        transaction.effects.some((effect) =>
          options.isRefreshEffect!(
            effect as unknown as { is: (type: never) => boolean }
          )
        );
      if (
        transaction.docChanged ||
        transaction.selection ||
        refreshed ||
        syntaxTree(transaction.state) !== syntaxTree(transaction.startState)
      ) {
        return buildBlockPreviewDecorations(transaction.state, options);
      }
      return decorations;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}
