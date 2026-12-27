import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Range } from '@codemirror/state';
import { StateEffect } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { createBlockPreviewExtension } from './blockPreview';
import {
  parseObsidianCommentsInDoc,
  type ObsidianCommentRange,
} from './comments';
import {
  parseFootnoteDefinitions,
  parseFootnoteRefsInLine,
  type FootnoteDefinition,
} from './footnotes';
import {
  createFrontmatterExtension,
  parseFrontmatterBlock,
} from './frontmatter';
import {
  isAllowedDirectImageSrc,
  isAllowedResolvedImageSrc,
  isSvgDataImageSrc,
  parseImagesInLine,
} from './images';
import {
  formatImageErrorLabel,
  resolveEditorFeatures,
  resolveEditorLabels,
} from './labels';
import { parseInlineMathInLine, renderKatexToElement } from './math';
import type { EditorFeatures, EditorLabels } from './types';
import {
  buildWikilinkDecorations,
  isPositionInCode,
  normalizeWikilinkTitle,
} from './wikilinks';

export interface LivePreviewOptions {
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  /** Returns the lowercase-normalized set of existing note titles. */
  getExistingTitles?: () => ReadonlySet<string>;
  /** Resolves an image source (relative path or remote URL) to a renderable URL. */
  resolveImageSrc?: (src: string) => Promise<string | null>;
  /** Dynamic getter for resolveImageSrc (overrides static resolveImageSrc). */
  getResolveImageSrc?: () => ((src: string) => Promise<string | null>) | undefined;
  /** Allow `data:image/svg+xml` images (default: false). */
  allowSvgImages?: boolean;
  /** Dynamic getter for `allowSvgImages` (overrides static `allowSvgImages`). */
  getAllowSvgImages?: () => boolean;
  /** Dynamic getter for localized UI labels. */
  getLabels?: () => Required<EditorLabels>;
  /** Feature toggles for rich preview blocks. */
  features?: EditorFeatures;
  /** Dynamic getter for feature toggles (overrides static `features`). */
  getFeatures?: () => Required<EditorFeatures>;
}

/** Lightweight effect used to force decoration recomputation (e.g. note list or labels changes). */
export const refreshLivePreviewEffect = StateEffect.define<null>();

const EMPTY_TITLE_SET: ReadonlySet<string> = new Set<string>();

function overlapsRanges(
  from: number,
  to: number,
  ranges: readonly { from: number; to: number }[]
): boolean {
  return ranges.some((range) => from < range.to && to > range.from);
}

/**
 * Checks whether any selection cursor/range intersects [from, to].
 * When true, we reveal raw Markdown syntax (Obsidian Live Preview behavior).
 */
export function selectionIntersects(
  state: EditorState,
  from: number,
  to: number
): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

/**
 * Pure helper to toggle a Markdown task marker (`[ ]` <-> `[x]`) at a given offset.
 */
export function toggleTaskMarkerText(marker: string): string {
  return marker.toLowerCase() === '[x]' ? '[ ]' : '[x]';
}

/**
 * Validates whether a URL is a safe external HTTP/HTTPS link.
 */
export function isSafeHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  return /^https?:\/\/[^\s]+$/i.test(trimmed);
}

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-lp-bullet';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly from: number,
    private readonly to: number,
    private readonly readOnly: boolean,
    private readonly ariaLabel: string
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return (
      other.checked === this.checked &&
      other.from === this.from &&
      other.to === this.to &&
      other.readOnly === this.readOnly &&
      other.ariaLabel === this.ariaLabel
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.checked;
    input.disabled = this.readOnly;
    input.className = 'cm-lp-checkbox';
    input.setAttribute('aria-label', this.ariaLabel);
    input.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.readOnly || view.state.readOnly) return;
      const current = view.state.sliceDoc(this.from, this.to);
      view.dispatch({
        changes: {
          from: this.from,
          to: this.to,
          insert: toggleTaskMarkerText(current),
        },
      });
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export interface HighlightMatch {
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
}

/**
 * Finds inline `==highlighted text==` spans within a single line.
 * Skips escaped `\==`, empty `====`, and triple-or-more `===` sequences.
 */
export function parseHighlightsInLine(
  lineText: string,
  lineFrom: number
): HighlightMatch[] {
  const matches: HighlightMatch[] = [];
  const len = lineText.length;
  let i = 0;

  while (i < len - 3) {
    if (lineText[i] === '\\') {
      i += 2;
      continue;
    }
    if (
      lineText[i] === '=' &&
      lineText[i + 1] === '=' &&
      lineText[i + 2] !== '=' &&
      (i === 0 || lineText[i - 1] !== '=')
    ) {
      const start = i;
      const contentStart = i + 2;
      let j = contentStart;
      let foundEnd = -1;
      while (j < len - 1) {
        if (lineText[j] === '\\') {
          j += 2;
          continue;
        }
        if (
          lineText[j] === '=' &&
          lineText[j + 1] === '=' &&
          lineText[j + 2] !== '=' &&
          lineText[j - 1] !== '='
        ) {
          if (j > contentStart) {
            const inner = lineText.slice(contentStart, j);
            if (inner.trim().length > 0) {
              foundEnd = j;
              break;
            }
          }
          break;
        }
        j += 1;
      }
      if (foundEnd !== -1) {
        matches.push({
          from: lineFrom + start,
          to: lineFrom + foundEnd + 2,
          contentFrom: lineFrom + contentStart,
          contentTo: lineFrom + foundEnd,
        });
        i = foundEnd + 2;
        continue;
      }
    }
    i += 1;
  }

  return matches;
}

class HorizontalRuleWidget extends WidgetType {
  constructor(
    private readonly lineTo: number,
    private readonly ariaLabel: string
  ) {
    super();
  }

  eq(other: HorizontalRuleWidget): boolean {
    return other.lineTo === this.lineTo && other.ariaLabel === this.ariaLabel;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-hr';
    wrap.setAttribute('role', 'separator');
    wrap.setAttribute('aria-label', this.ariaLabel);
    wrap.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || view.state.readOnly) return;
      event.preventDefault();
      event.stopPropagation();
      const pos = Math.max(0, Math.min(this.lineTo, view.state.doc.length));
      view.dispatch({
        selection: { anchor: pos },
        scrollIntoView: true,
      });
      view.focus();
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildHighlightDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  frontmatter: { from: number; to: number } | null,
  excludedRanges: readonly { from: number; to: number }[]
): Range<Decoration>[] {
  const decos: Range<Decoration>[] = [];
  const visitedLines = new Set<number>();

  for (const { from, to } of visibleRanges) {
    const startLine = state.doc.lineAt(from).number;
    const endLine = state.doc.lineAt(to).number;

    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber += 1) {
      if (visitedLines.has(lineNumber)) continue;
      visitedLines.add(lineNumber);

      const line = state.doc.line(lineNumber);
      if (
        frontmatter &&
        line.from < frontmatter.to &&
        line.to > frontmatter.from
      ) {
        continue;
      }

      const matches = parseHighlightsInLine(line.text, line.from);
      for (const match of matches) {
        if (
          frontmatter &&
          match.from < frontmatter.to &&
          match.to > frontmatter.from
        ) {
          continue;
        }
        if (
          isPositionInCode(state, match.from) ||
          isPositionInCode(state, match.to - 1)
        ) {
          continue;
        }
        if (overlapsRanges(match.from, match.to, excludedRanges)) {
          continue;
        }

        decos.push(
          Decoration.mark({ class: 'cm-lp-highlight' }).range(
            match.from,
            match.to
          )
        );
        if (!selectionIntersects(state, match.from, match.to)) {
          decos.push(Decoration.replace({}).range(match.from, match.contentFrom));
          decos.push(Decoration.replace({}).range(match.contentTo, match.to));
        }
      }
    }
  }

  return decos;
}

interface ImageWidgetOptions {
  src: string;
  alt: string;
  width?: number;
  from: number;
  to: number;
  allowSvgImages: boolean;
  loadingLabel: string;
  errorLabelTemplate: string;
  resolveImageSrc?: (src: string) => Promise<string | null>;
}

class ImageWidget extends WidgetType {
  constructor(private readonly options: ImageWidgetOptions) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return (
      other.options.src === this.options.src &&
      other.options.alt === this.options.alt &&
      other.options.width === this.options.width &&
      other.options.from === this.options.from &&
      other.options.to === this.options.to &&
      other.options.allowSvgImages === this.options.allowSvgImages &&
      other.options.loadingLabel === this.options.loadingLabel &&
      other.options.errorLabelTemplate === this.options.errorLabelTemplate &&
      other.options.resolveImageSrc === this.options.resolveImageSrc
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const {
      src,
      alt,
      width,
      to,
      allowSvgImages,
      loadingLabel,
      errorLabelTemplate,
      resolveImageSrc,
    } = this.options;
    const wrap = document.createElement('div');
    wrap.className = 'cm-lp-image-wrap is-loading';
    wrap.setAttribute('data-image-src', src);

    const loading = document.createElement('div');
    loading.className = 'cm-lp-image-placeholder';
    loading.textContent = loadingLabel;
    wrap.appendChild(loading);

    wrap.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || view.state.readOnly) return;
      event.preventDefault();
      event.stopPropagation();
      const pos = Math.max(0, Math.min(to, view.state.doc.length));
      view.dispatch({
        selection: { anchor: pos },
        scrollIntoView: true,
      });
      view.focus();
    });

    const isDisposed = () => wrap.dataset.lpDisposed === '1';

    const showError = () => {
      if (isDisposed()) return;
      wrap.classList.remove('is-loading', 'is-loaded');
      wrap.classList.add('is-error');
      const error = document.createElement('div');
      error.className = 'cm-lp-image-error';
      error.textContent = formatImageErrorLabel(errorLabelTemplate, src);
      wrap.replaceChildren(error);
      view.requestMeasure();
    };

    const showImage = (resolved: string) => {
      if (isDisposed()) return;
      const img = document.createElement('img');
      img.className = 'cm-lp-image';
      img.alt = alt || src;
      img.draggable = false;
      if (width !== undefined && Number.isFinite(width) && width > 0) {
        img.style.maxWidth = `min(100%, ${Math.round(width)}px)`;
      }
      img.addEventListener(
        'load',
        () => {
          if (!isDisposed()) {
            view.requestMeasure();
          }
        },
        { once: true }
      );
      img.addEventListener('error', () => showError(), { once: true });
      img.src = resolved;
      wrap.classList.remove('is-loading', 'is-error');
      wrap.classList.add('is-loaded');
      wrap.replaceChildren(img);
    };

    if (isSvgDataImageSrc(src) && !allowSvgImages) {
      showError();
      return wrap;
    }

    if (!resolveImageSrc) {
      if (isAllowedDirectImageSrc(src, allowSvgImages)) {
        showImage(src.trim());
      } else {
        showError();
      }
      return wrap;
    }

    Promise.resolve()
      .then(() => resolveImageSrc(src))
      .then((resolved) => {
        if (isDisposed()) return;
        if (resolved && isAllowedResolvedImageSrc(resolved, allowSvgImages)) {
          showImage(resolved);
        } else {
          showError();
        }
      })
      .catch(() => showError());

    return wrap;
  }

  destroy(dom: HTMLElement): void {
    dom.dataset.lpDisposed = '1';
    (dom as HTMLElement & { __lpCleanup?: () => void }).__lpCleanup?.();
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildImageDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  frontmatter: { from: number; to: number } | null,
  excludedRanges: readonly { from: number; to: number }[],
  allowSvgImages: boolean,
  labels: Required<EditorLabels>,
  resolveImageSrc?: (src: string) => Promise<string | null>
): Range<Decoration>[] {
  const decos: Range<Decoration>[] = [];
  const visitedLines = new Set<number>();

  for (const { from, to } of visibleRanges) {
    const startLine = state.doc.lineAt(from).number;
    const endLine = state.doc.lineAt(to).number;

    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber += 1) {
      if (visitedLines.has(lineNumber)) continue;
      visitedLines.add(lineNumber);

      const line = state.doc.line(lineNumber);
      if (
        frontmatter &&
        line.from < frontmatter.to &&
        line.to > frontmatter.from
      ) {
        continue;
      }

      const matches = parseImagesInLine(line.text, line.from);
      for (const match of matches) {
        if (
          frontmatter &&
          match.from < frontmatter.to &&
          match.to > frontmatter.from
        ) {
          continue;
        }
        if (overlapsRanges(match.from, match.to, excludedRanges)) continue;
        if (selectionIntersects(state, match.from, match.to)) continue;
        if (
          isPositionInCode(state, match.from) ||
          isPositionInCode(state, match.to - 1)
        ) {
          continue;
        }

        decos.push(
          Decoration.replace({
            widget: new ImageWidget({
              src: match.src,
              alt: match.alt,
              width: match.width,
              from: match.from,
              to: match.to,
              allowSvgImages,
              loadingLabel: labels.imageLoading,
              errorLabelTemplate: labels.imageError,
              resolveImageSrc,
            }),
          }).range(match.from, match.to)
        );
      }
    }
  }

  return decos;
}

class InlineMathWidget extends WidgetType {
  constructor(
    private readonly tex: string,
    private readonly from: number,
    private readonly readOnly: boolean,
    private readonly errorLabel: string
  ) {
    super();
  }

  eq(other: InlineMathWidget): boolean {
    return (
      other.tex === this.tex &&
      other.from === this.from &&
      other.readOnly === this.readOnly &&
      other.errorLabel === this.errorLabel
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-lp-math-inline dme-math-inline';
    span.dataset.mathInline = 'true';
    span.textContent = `$${this.tex}$`;

    const isDisposed = () => span.dataset.lpDisposed === '1';

    void renderKatexToElement(this.tex, false, document)
      .then((el) => {
        if (isDisposed()) return;
        span.replaceChildren(el);
        view.requestMeasure();
      })
      .catch(() => {
        if (isDisposed()) return;
        span.classList.add('is-error');
        span.title = this.errorLabel;
      });

    if (!this.readOnly) {
      span.addEventListener('mousedown', (event) => {
        if (event.button !== 0 || view.state.readOnly) return;
        event.preventDefault();
        event.stopPropagation();
        const pos = Math.max(0, Math.min(this.from + 1, view.state.doc.length));
        view.dispatch({
          selection: { anchor: pos },
          scrollIntoView: true,
        });
        view.focus();
      });
    }

    return span;
  }

  destroy(dom: HTMLElement): void {
    dom.dataset.lpDisposed = '1';
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class CodeBlockToolbarWidget extends WidgetType {
  constructor(
    private readonly language: string,
    private readonly showLanguage: boolean,
    private readonly code: string,
    private readonly copyLabel: string,
    private readonly copiedLabel: string
  ) {
    super();
  }

  eq(other: CodeBlockToolbarWidget): boolean {
    return (
      other.language === this.language &&
      other.showLanguage === this.showLanguage &&
      other.code === this.code &&
      other.copyLabel === this.copyLabel &&
      other.copiedLabel === this.copiedLabel
    );
  }

  toDOM(): HTMLElement {
    const bar = document.createElement('span');
    bar.className = 'cm-lp-codeblock-toolbar';
    bar.setAttribute('contenteditable', 'false');

    if (this.showLanguage && this.language) {
      const langBadge = document.createElement('span');
      langBadge.className = 'cm-lp-codeblock-lang';
      langBadge.textContent = this.language;
      bar.appendChild(langBadge);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-lp-codeblock-copy';
    btn.textContent = this.copyLabel;
    btn.setAttribute('aria-label', this.copyLabel);

    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    const isDisposed = () => bar.dataset.lpDisposed === '1';
    const clearResetTimer = () => {
      if (resetTimer !== null) {
        clearTimeout(resetTimer);
        resetTimer = null;
      }
    };
    (bar as HTMLElement & { __lpCleanup?: () => void }).__lpCleanup = clearResetTimer;
    btn.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const write = navigator.clipboard?.writeText;
      if (typeof write === 'function') {
        void Promise.resolve(write.call(navigator.clipboard, this.code))
          .then(() => {
            if (isDisposed()) return;
            btn.textContent = this.copiedLabel;
            btn.classList.add('is-copied');
            if (resetTimer !== null) clearTimeout(resetTimer);
            resetTimer = setTimeout(() => {
              resetTimer = null;
              if (isDisposed()) return;
              btn.textContent = this.copyLabel;
              btn.classList.remove('is-copied');
            }, 1500);
          })
          .catch(() => {});
      }
    });

    bar.appendChild(btn);
    return bar;
  }

  destroy(dom: HTMLElement): void {
    dom.dataset.lpDisposed = '1';
    (dom as HTMLElement & { __lpCleanup?: () => void }).__lpCleanup?.();
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class FootnoteRefWidget extends WidgetType {
  constructor(
    private readonly id: string,
    private readonly displayLabel: string,
    private readonly previewTitle: string,
    private readonly from: number,
    private readonly defPos: number | null,
    private readonly readOnly: boolean
  ) {
    super();
  }

  eq(other: FootnoteRefWidget): boolean {
    return (
      other.id === this.id &&
      other.displayLabel === this.displayLabel &&
      other.previewTitle === this.previewTitle &&
      other.from === this.from &&
      other.defPos === this.defPos &&
      other.readOnly === this.readOnly
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const sup = document.createElement('sup');
    sup.className = `cm-lp-footnote-ref${
      this.defPos === null ? ' is-undefined' : ''
    }`;
    sup.dataset.footnoteRef = this.id;
    sup.textContent = `[${this.displayLabel}]`;
    if (this.previewTitle) {
      sup.title = this.previewTitle;
    }

    sup.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.altKey && this.defPos !== null) {
        const targetPos = Math.max(
          0,
          Math.min(this.defPos, view.state.doc.length)
        );
        view.dispatch({
          selection: this.readOnly ? undefined : { anchor: targetPos },
          effects: EditorView.scrollIntoView(targetPos, {
            y: 'center',
          }),
        });
        if (!this.readOnly) view.focus();
        return;
      }
      if (!this.readOnly && !view.state.readOnly) {
        const editPos = Math.max(0, Math.min(this.from, view.state.doc.length));
        view.dispatch({
          selection: { anchor: editPos },
          scrollIntoView: true,
        });
        view.focus();
      }
    });

    return sup;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildCommentDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  commentRanges: readonly ObsidianCommentRange[]
): Range<Decoration>[] {
  if (commentRanges.length === 0) return [];
  const decos: Range<Decoration>[] = [];
  const mark = Decoration.mark({ class: 'cm-lp-comment' });

  for (const comment of commentRanges) {
    if (!overlapsRanges(comment.from, comment.to, visibleRanges)) continue;
    const startLine = state.doc.lineAt(
      Math.max(0, Math.min(comment.from, state.doc.length))
    ).number;
    const endLine = state.doc.lineAt(
      Math.max(0, Math.min(comment.to, state.doc.length))
    ).number;
    for (let ln = startLine; ln <= endLine; ln += 1) {
      const line = state.doc.line(ln);
      const segFrom = Math.max(comment.from, line.from);
      const segTo = Math.min(comment.to, line.to);
      if (segTo > segFrom) {
        decos.push(mark.range(segFrom, segTo));
      }
    }
  }

  return decos;
}

function buildFootnoteDecorations(
  state: EditorState,
  docText: string,
  visibleRanges: readonly { from: number; to: number }[],
  frontmatter: { from: number; to: number } | null,
  commentRanges: readonly ObsidianCommentRange[],
  excludedRanges: readonly { from: number; to: number }[]
): Range<Decoration>[] {
  const decos: Range<Decoration>[] = [];
  const frontmatterEnd = frontmatter ? frontmatter.to : 0;
  const defs = parseFootnoteDefinitions(docText, frontmatterEnd).filter(
    (def) =>
      !commentRanges.some(
        (c) => c.from <= def.markerFrom && def.markerTo <= c.to
      )
  );

  const defById = new Map<string, FootnoteDefinition>();
  for (const def of defs) {
    if (!defById.has(def.id)) {
      defById.set(def.id, def);
    }
  }

  // Assign 1-based numbers by first appearance in the document body (matching Reading Mode),
  // then append any unreferenced definitions at the end.
  const indexById = new Map<string, number>();
  let nextIdx = 1;
  for (let ln = 1; ln <= state.doc.lines; ln += 1) {
    const lineObj = state.doc.line(ln);
    if (
      frontmatter &&
      lineObj.from < frontmatter.to &&
      lineObj.to > frontmatter.from
    ) {
      continue;
    }
    const lineRefs = parseFootnoteRefsInLine(lineObj.text, lineObj.from);
    for (const ref of lineRefs) {
      if (!defById.has(ref.id) || indexById.has(ref.id)) continue;
      if (overlapsRanges(ref.from, ref.to, excludedRanges)) continue;
      if (isPositionInCode(state, ref.from)) continue;
      indexById.set(ref.id, nextIdx);
      nextIdx += 1;
    }
  }
  for (const def of defs) {
    if (!indexById.has(def.id)) {
      indexById.set(def.id, nextIdx);
      nextIdx += 1;
    }
  }

  // 1. Style visible footnote definition lines & `[^id]:` markers
  const defLineDeco = Decoration.line({ class: 'cm-lp-footnote-def-line' });
  const defMarkDeco = Decoration.mark({ class: 'cm-lp-footnote-def-mark' });
  for (const def of defs) {
    if (!overlapsRanges(def.from, def.to, visibleRanges)) continue;
    const startLine = state.doc.lineAt(
      Math.max(0, Math.min(def.from, state.doc.length))
    ).number;
    const endLine = state.doc.lineAt(
      Math.max(0, Math.min(def.to, state.doc.length))
    ).number;
    for (let ln = startLine; ln <= endLine; ln += 1) {
      decos.push(defLineDeco.range(state.doc.line(ln).from));
    }
    if (def.markerTo > def.markerFrom && def.markerTo <= state.doc.length) {
      decos.push(defMarkDeco.range(def.markerFrom, def.markerTo));
    }
  }

  // 2. Replace visible inline `[^id]` references when cursor is away
  const visitedLines = new Set<number>();
  for (const { from, to } of visibleRanges) {
    const startLine = state.doc.lineAt(from).number;
    const endLine = state.doc.lineAt(to).number;

    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber += 1) {
      if (visitedLines.has(lineNumber)) continue;
      visitedLines.add(lineNumber);

      const line = state.doc.line(lineNumber);
      if (
        frontmatter &&
        line.from < frontmatter.to &&
        line.to > frontmatter.from
      ) {
        continue;
      }

      const matches = parseFootnoteRefsInLine(line.text, line.from);
      for (const match of matches) {
        if (
          frontmatter &&
          match.from < frontmatter.to &&
          match.to > frontmatter.from
        ) {
          continue;
        }
        if (overlapsRanges(match.from, match.to, excludedRanges)) continue;
        if (selectionIntersects(state, match.from, match.to)) continue;
        if (
          isPositionInCode(state, match.from) ||
          isPositionInCode(state, match.to - 1)
        ) {
          continue;
        }

        const def = defById.get(match.id);
        const num = indexById.get(match.id);
        const displayLabel = num !== undefined ? String(num) : match.id;
        const previewTitle = def ? def.content.replace(/\s+/g, ' ').trim() : '';

        decos.push(
          Decoration.replace({
            widget: new FootnoteRefWidget(
              match.id,
              displayLabel,
              previewTitle,
              match.from,
              def ? def.from : null,
              state.readOnly
            ),
          }).range(match.from, match.to)
        );
      }
    }
  }

  return decos;
}

function buildInlineMathDecorations(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  frontmatter: { from: number; to: number } | null,
  excludedRanges: readonly { from: number; to: number }[],
  labels: Required<EditorLabels>
): Range<Decoration>[] {
  const decos: Range<Decoration>[] = [];
  const visitedLines = new Set<number>();

  for (const { from, to } of visibleRanges) {
    const startLine = state.doc.lineAt(from).number;
    const endLine = state.doc.lineAt(to).number;

    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber += 1) {
      if (visitedLines.has(lineNumber)) continue;
      visitedLines.add(lineNumber);

      const line = state.doc.line(lineNumber);
      if (
        frontmatter &&
        line.from < frontmatter.to &&
        line.to > frontmatter.from
      ) {
        continue;
      }

      const matches = parseInlineMathInLine(line.text, line.from);
      for (const match of matches) {
        if (
          frontmatter &&
          match.from < frontmatter.to &&
          match.to > frontmatter.from
        ) {
          continue;
        }
        if (selectionIntersects(state, match.from, match.to)) continue;
        if (
          isPositionInCode(state, match.from) ||
          isPositionInCode(state, match.to - 1)
        ) {
          continue;
        }
        if (overlapsRanges(match.from, match.to, excludedRanges)) {
          continue;
        }

        decos.push(
          Decoration.replace({
            widget: new InlineMathWidget(
              match.tex,
              match.from,
              state.readOnly,
              labels.mathError
            ),
          }).range(match.from, match.to)
        );
      }
    }
  }

  return decos;
}

function buildDecorations(
  view: EditorView,
  options: LivePreviewOptions
): DecorationSet {
  const { state } = view;
  const decos: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  const labels = options.getLabels ? options.getLabels() : resolveEditorLabels();
  const features = options.getFeatures
    ? options.getFeatures()
    : resolveEditorFeatures(options.features);
  const allowSvgImages = options.getAllowSvgImages
    ? options.getAllowSvgImages()
    : Boolean(options.allowSvgImages);

  const docText = state.doc.toString();
  const frontmatter = parseFrontmatterBlock(docText);
  const frontmatterRange = frontmatter
    ? {
        from: frontmatter.from,
        to: state.doc.lineAt(Math.min(frontmatter.to, state.doc.length)).to,
      }
    : null;

  const commentRanges = parseObsidianCommentsInDoc(
    docText,
    frontmatterRange?.to ?? 0
  );

  const existingTitles = options.getExistingTitles?.() ?? EMPTY_TITLE_SET;
  const hasNote = (target: string): boolean =>
    existingTitles.has(normalizeWikilinkTitle(target));

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        const name = node.name;

        if (frontmatterRange && node.from < frontmatterRange.to) {
          return;
        }

        if (name === 'Image') {
          return false;
        }

        // Skip syntax decorations that fall inside Obsidian `%%...%%` comments
        if (
          name !== 'Document' &&
          name !== 'Paragraph' &&
          name !== 'BulletList' &&
          name !== 'OrderedList' &&
          name !== 'ListItem' &&
          name !== 'Blockquote' &&
          overlapsRanges(node.from, node.to, commentRanges)
        ) {
          return false;
        }

        // 0. Fenced code block styling & copy toolbar (Option 1A — Obsidian style)
        if (name === 'FencedCode') {
          const infoNode = node.node.getChild('CodeInfo');
          const lang = infoNode
            ? state.sliceDoc(infoNode.from, infoNode.to).trim()
            : '';
          const isCollapsedMermaid =
            features.mermaid &&
            lang.toLowerCase() === 'mermaid' &&
            (state.readOnly || !selectionIntersects(state, node.from, node.to));

          if (!isCollapsedMermaid && features.codeHighlight) {
            const startLine = state.doc.lineAt(node.from).number;
            const endLine = state.doc.lineAt(
              Math.min(node.to, state.doc.length)
            ).number;
            for (let ln = startLine; ln <= endLine; ln += 1) {
              const line = state.doc.line(ln);
              const classes = ['cm-lp-codeblock-line'];
              if (ln === startLine) classes.push('cm-lp-codeblock-first');
              if (ln === endLine) classes.push('cm-lp-codeblock-last');
              decos.push(
                Decoration.line({ class: classes.join(' ') }).range(line.from)
              );
            }
            const textNode = node.node.getChild('CodeText');
            const codeText = textNode
              ? state.sliceDoc(textNode.from, textNode.to)
              : '';
            const firstLine = state.doc.line(startLine);
            const firstLineActive = selectionIntersects(
              state,
              firstLine.from,
              firstLine.to
            );

            if (!firstLineActive && firstLine.to > firstLine.from) {
              decos.push(
                Decoration.replace({}).range(firstLine.from, firstLine.to)
              );
            }

            decos.push(
              Decoration.widget({
                widget: new CodeBlockToolbarWidget(
                  lang,
                  !firstLineActive,
                  codeText,
                  labels.copyCode,
                  labels.copiedCode
                ),
                side: 1,
              }).range(firstLine.to)
            );

            if (endLine > startLine) {
              const lastLine = state.doc.line(endLine);
              const isClosingFenceLine = /^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*$/.test(
                lastLine.text
              );
              if (
                isClosingFenceLine &&
                !selectionIntersects(state, lastLine.from, lastLine.to) &&
                lastLine.to > lastLine.from
              ) {
                decos.push(
                  Decoration.mark({ class: 'cm-lp-codeblock-fence-dim' }).range(
                    lastLine.from,
                    lastLine.to
                  )
                );
              }
            }
          }
          return false;
        }

        // 1. Interactive task checkboxes: `- [ ] ` / `- [x] `
        if (name === 'TaskMarker') {
          const text = state.sliceDoc(node.from, node.to);
          const checked = text.toLowerCase() === '[x]';
          const line = state.doc.lineAt(node.from);
          if (checked) {
            const markFrom = Math.min(node.to + 1, line.to);
            if (markFrom < line.to) {
              decos.push(
                Decoration.mark({ class: 'cm-lp-task-done' }).range(
                  markFrom,
                  line.to
                )
              );
            }
          }
          const listItem = node.node.parent?.parent;
          const listMark = listItem?.getChild('ListMark');
          const replaceFrom =
            listMark && listMark.to <= node.from ? listMark.from : node.from;
          if (!selectionIntersects(state, replaceFrom, node.to)) {
            decos.push(
              Decoration.replace({
                widget: new CheckboxWidget(
                  checked,
                  node.from,
                  node.to,
                  state.readOnly,
                  checked ? labels.taskDoneAria : labels.taskTodoAria
                ),
              }).range(replaceFrom, node.to)
            );
          }
          return;
        }

        // 1.5 Unordered list bullets (`- `, `* `, `+ `) -> solid dot, ordered list markers (`1. `, `1) `) -> bold marker
        if (name === 'ListMark') {
          const listItem = node.node.parent;
          const listParent = listItem?.parent;
          if (listItem?.name === 'ListItem' && !listItem.getChild('Task')) {
            if (listParent?.name === 'BulletList') {
              const markerText = state.sliceDoc(node.from, node.to);
              if (
                markerText === '-' ||
                markerText === '*' ||
                markerText === '+'
              ) {
                if (!selectionIntersects(state, node.from, node.to)) {
                  decos.push(
                    Decoration.replace({
                      widget: new BulletWidget(),
                    }).range(node.from, node.to)
                  );
                }
              }
            } else if (listParent?.name === 'OrderedList') {
              decos.push(
                Decoration.mark({ class: 'cm-lp-ordered-mark' }).range(
                  node.from,
                  node.to
                )
              );
            }
          }
          return;
        }

        // 2. Headings (# .. ######)
        if (name.startsWith('ATXHeading')) {
          const level = name.slice('ATXHeading'.length);
          const line = state.doc.lineAt(node.from);
          decos.push(
            Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(
              line.from
            )
          );
          if (!selectionIntersects(state, line.from, line.to)) {
            const mark = node.node.getChild('HeaderMark');
            if (mark) {
              const hideTo =
                state.sliceDoc(mark.to, mark.to + 1) === ' '
                  ? mark.to + 1
                  : mark.to;
              decos.push(Decoration.replace({}).range(mark.from, hideTo));
            }
          }
          return;
        }

        // 3. Blockquotes (> ...)
        if (name === 'Blockquote') {
          const startLine = state.doc.lineAt(node.from).number;
          const endLine = state.doc.lineAt(node.to).number;
          for (let ln = startLine; ln <= endLine; ln += 1) {
            const line = state.doc.line(ln);
            decos.push(
              Decoration.line({ class: 'cm-lp-quote' }).range(line.from)
            );
          }
          return;
        }

        if (name === 'QuoteMark') {
          const line = state.doc.lineAt(node.from);
          if (!selectionIntersects(state, line.from, line.to)) {
            const hideTo =
              state.sliceDoc(node.to, node.to + 1) === ' '
                ? node.to + 1
                : node.to;
            decos.push(Decoration.replace({}).range(node.from, hideTo));
          }
          return;
        }

        // 4. Inline formatting: Strong, Emphasis, Strikethrough, InlineCode
        if (
          name === 'StrongEmphasis' ||
          name === 'Emphasis' ||
          name === 'Strikethrough' ||
          name === 'InlineCode'
        ) {
          const cls =
            name === 'StrongEmphasis'
              ? 'cm-lp-strong'
              : name === 'Emphasis'
                ? 'cm-lp-em'
                : name === 'Strikethrough'
                  ? 'cm-lp-strike'
                  : 'cm-lp-code';

          decos.push(Decoration.mark({ class: cls }).range(node.from, node.to));

          if (!selectionIntersects(state, node.from, node.to)) {
            const markName =
              name === 'InlineCode'
                ? 'CodeMark'
                : name === 'Strikethrough'
                  ? 'StrikethroughMark'
                  : 'EmphasisMark';
            const marks = node.node.getChildren(markName);
            for (const m of marks) {
              decos.push(Decoration.replace({}).range(m.from, m.to));
            }
          }
          return;
        }

        // 4.5 Horizontal Rule (`---`, `***`, `___`)
        if (name === 'HorizontalRule') {
          const line = state.doc.lineAt(node.from);
          decos.push(
            Decoration.line({ class: 'cm-lp-hr-line' }).range(line.from)
          );
          if (!selectionIntersects(state, line.from, line.to)) {
            decos.push(
              Decoration.replace({
                widget: new HorizontalRuleWidget(line.to, labels.hrAria),
              }).range(node.from, node.to)
            );
          }
          return false;
        }

        // 5. Links: [label](url)
        if (name === 'Link') {
          if (node.node.parent?.name === 'Image') return;
          const active = selectionIntersects(state, node.from, node.to);
          if (!active) {
            const marks = node.node.getChildren('LinkMark');
            const urlNode = node.node.getChild('URL');
            const openBracket = marks[0];
            const closeBracket = marks[1];
            if (openBracket && closeBracket && urlNode) {
              const rawUrl = state.sliceDoc(urlNode.from, urlNode.to);
              decos.push(
                Decoration.replace({}).range(openBracket.from, openBracket.to)
              );
              decos.push(
                Decoration.mark({
                  class: 'cm-lp-link',
                  attributes: isSafeHttpUrl(rawUrl)
                    ? { 'data-href': rawUrl }
                    : undefined,
                }).range(openBracket.to, closeBracket.from)
              );
              decos.push(
                Decoration.replace({}).range(closeBracket.from, node.to)
              );
            }
          }
        }
      },
    });
  }

  const commentDecos = buildCommentDecorations(
    state,
    view.visibleRanges,
    commentRanges
  );

  const activeResolveImageSrc = options.getResolveImageSrc
    ? options.getResolveImageSrc()
    : options.resolveImageSrc;
  const imageDecos = buildImageDecorations(
    state,
    view.visibleRanges,
    frontmatterRange,
    commentRanges,
    allowSvgImages,
    labels,
    activeResolveImageSrc
  );
  const imageRanges = imageDecos.map((deco) => ({
    from: deco.from,
    to: deco.to,
  }));

  const wikilinkExcludedRanges = [...commentRanges, ...imageRanges];
  const wikilinkDecos = buildWikilinkDecorations({
    state,
    visibleRanges: view.visibleRanges,
    frontmatter: frontmatterRange,
    hasNote,
    excludedRanges: wikilinkExcludedRanges,
  });

  const highlightExcludedRanges = [
    ...wikilinkExcludedRanges,
    ...wikilinkDecos.map((deco) => ({ from: deco.from, to: deco.to })),
  ];
  const highlightDecos = buildHighlightDecorations(
    state,
    view.visibleRanges,
    frontmatterRange,
    highlightExcludedRanges
  );

  const inlineMathExcludedRanges = [
    ...highlightExcludedRanges,
    ...highlightDecos.map((deco) => ({ from: deco.from, to: deco.to })),
  ];
  const inlineMathDecos = features.math
    ? buildInlineMathDecorations(
        state,
        view.visibleRanges,
        frontmatterRange,
        inlineMathExcludedRanges,
        labels
      )
    : [];

  const footnoteExcludedRanges = [
    ...inlineMathExcludedRanges,
    ...inlineMathDecos.map((deco) => ({ from: deco.from, to: deco.to })),
  ];
  const footnoteDecos = features.footnotes
    ? buildFootnoteDecorations(
        state,
        docText,
        view.visibleRanges,
        frontmatterRange,
        commentRanges,
        footnoteExcludedRanges
      )
    : [];

  decos.push(...commentDecos);
  decos.push(...wikilinkDecos);
  decos.push(...imageDecos);
  decos.push(...highlightDecos);
  decos.push(...inlineMathDecos);
  decos.push(...footnoteDecos);

  return Decoration.set(decos, true);
}

export function createLivePreviewExtension(
  onOpenLinkOrOptions?: ((url: string) => void) | LivePreviewOptions,
  onOpenWikilink?: (target: string) => void,
  getExistingTitles?: () => ReadonlySet<string>
): Extension {
  const options: LivePreviewOptions =
    typeof onOpenLinkOrOptions === 'function'
      ? {
          onOpenLink: onOpenLinkOrOptions,
          onOpenWikilink,
          getExistingTitles,
        }
      : (onOpenLinkOrOptions ?? {});

  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, options);
      }

      update(update: ViewUpdate) {
        const refreshed = update.transactions.some((transaction) =>
          transaction.effects.some((effect) =>
            effect.is(refreshLivePreviewEffect)
          )
        );
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          refreshed
        ) {
          this.decorations = buildDecorations(update.view, options);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );

  const linkHandler = EditorView.domEventHandlers({
    mousedown(event) {
      const target = event.target as HTMLElement | null;

      if (!event.altKey) {
        const wikilinkEl = target?.closest<HTMLElement>('[data-wikilink]');
        const wikilinkTarget = wikilinkEl?.dataset.wikilink;
        if (wikilinkTarget && options.onOpenWikilink) {
          event.preventDefault();
          options.onOpenWikilink(wikilinkTarget);
          return true;
        }
      }

      if (!options.onOpenLink || !(event.ctrlKey || event.metaKey)) {
        return false;
      }
      const linkEl = target?.closest<HTMLElement>('[data-href]');
      const href = linkEl?.dataset.href;
      if (href && isSafeHttpUrl(href)) {
        event.preventDefault();
        options.onOpenLink(href);
        return true;
      }
      return false;
    },
  });

  return [
    plugin,
    linkHandler,
    createFrontmatterExtension({
      onOpenWikilink: options.onOpenWikilink,
      getLabels: options.getLabels,
    }),
    createBlockPreviewExtension({
      onOpenLink: options.onOpenLink,
      onOpenWikilink: options.onOpenWikilink,
      getLabels: options.getLabels,
      getFeatures:
        options.getFeatures ??
        (() => resolveEditorFeatures(options.features)),
      isRefreshEffect: (effect) =>
        effect.is(refreshLivePreviewEffect as never),
    }),
  ];
}

export const livePreviewExtension = createLivePreviewExtension();
