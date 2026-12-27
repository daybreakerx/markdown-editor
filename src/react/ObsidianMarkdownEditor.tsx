import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  Annotation,
  Compartment,
  EditorState,
  Prec,
  type Extension,
} from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  codeLanguageDescriptions,
  createCodeHighlightExtension,
} from '../core/codeHighlight';
import { createFormatCommandsExtension } from '../core/formatCommands';
import { parseFrontmatterBlock } from '../core/frontmatter';
import {
  applyFoldedHeadingFingerprints,
  createHeadingFoldExtension,
} from '../core/headingFold';
import { applyInsertMarkdown } from '../core/insertMarkdown';
import {
  resolveEditorFeatures,
  resolveEditorLabels,
} from '../core/labels';
import {
  createLivePreviewExtension,
  refreshLivePreviewEffect,
} from '../core/livePreview';
import {
  createTodoExtension,
  toggleTaskAtIndex,
  toggleTodoOnSelection,
} from '../core/todoCommands';
import type {
  EditorFeatures,
  EditorLabels,
  EditorMode,
  InsertMarkdownPayload,
  UploadedImageResult,
} from '../core/types';
import {
  findDocumentAnchorLine,
  findWikilinkQueryAtCursor,
  getWikilinkCompletionItems,
  type WikilinkCompletionItem,
} from '../core/wikilinks';
import { MarkdownReadingView } from './MarkdownReadingView';

const externalSyncAnnotation = Annotation.define<boolean>();
const COMPOSITION_FLUSH_DELAY_MS = 50;
const COMPOSITION_BLUR_DELAY_MS = 20;
const MAX_COMPOSITION_FLUSH_RETRIES = 3;
const READING_LAYOUT_STABILIZE_MS = 700;

function isViewComposing(view: EditorView): boolean {
  return view.composing || view.compositionStarted;
}

function getContentEditContext(contentDOM: HTMLElement): EventTarget | null {
  const candidate = (contentDOM as HTMLElement & { editContext?: unknown })
    .editContext;
  if (
    candidate &&
    typeof (candidate as EventTarget).addEventListener === 'function' &&
    typeof (candidate as EventTarget).removeEventListener === 'function'
  ) {
    return candidate as EventTarget;
  }
  return null;
}

export interface ObsidianMarkdownEditorHandle {
  focus: () => void;
  insertMarkdown: (payload: InsertMarkdownPayload) => void;
  scrollToLine: (lineNumber: number) => void;
  getVisibleTopLine: () => number;
  requestMeasure: () => void;
}

export interface ObsidianMarkdownEditorProps {
  value: string;
  onChange?: (next: string) => void;
  mode?: EditorMode;
  readOnly?: boolean;
  showTodoFab?: boolean;
  allowSvgImages?: boolean;
  labels?: EditorLabels;
  features?: EditorFeatures;
  className?: string;
  noteTitles?: string[];
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  resolveImageSrc?: (src: string) => Promise<string | null>;
  onUploadImage?: (file: File) => Promise<UploadedImageResult | null>;
  initialFoldedHeadings?: string[];
  onFoldedHeadingsChange?: (fingerprints: string[]) => void;
  onVisibleLineChange?: (lineNumber: number) => void;
  extraExtensions?: Extension[];
}

interface ScrollAnchor {
  line: number;
  lineOffsetRatio: number;
  scrollRatio: number;
}

const VISIBLE_LINE_DEBOUNCE_MS = 80;

function getLiveScrollContainer(
  view: EditorView,
  host: HTMLElement | null
): HTMLElement {
  const scroller = view.scrollDOM;
  if (
    host &&
    scroller.scrollTop === 0 &&
    scroller.scrollHeight <= scroller.clientHeight + 1 &&
    host.scrollTop > 0
  ) {
    return host;
  }
  return scroller;
}

function getElementPaddingTop(el: HTMLElement): number {
  if (typeof getComputedStyle !== 'function') return 0;
  const parsed = Number.parseFloat(getComputedStyle(el).paddingTop || '0');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function captureLiveScrollAnchor(
  view: EditorView,
  host: HTMLElement | null
): ScrollAnchor {
  const container = getLiveScrollContainer(view, host);
  const scrollTop = Math.max(0, container.scrollTop);
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const scrollRatio = maxScroll > 0 ? Math.min(1, scrollTop / maxScroll) : 0;

  let topHeight = scrollTop;
  const scrollerRect = container.getBoundingClientRect();
  if (scrollerRect.height > 0 && Number.isFinite(view.documentTop)) {
    topHeight = Math.max(0, scrollerRect.top - view.documentTop);
  }

  try {
    const block = view.lineBlockAtHeight(topHeight);
    const line = view.state.doc.lineAt(
      Math.max(0, Math.min(block.from, view.state.doc.length))
    ).number;
    const lineOffsetRatio =
      block.height > 0
        ? Math.max(0, Math.min(1, (topHeight - block.top) / block.height))
        : 0;
    return { line, lineOffsetRatio, scrollRatio };
  } catch {
    return { line: 1, lineOffsetRatio: 0, scrollRatio };
  }
}

function captureReadingScrollAnchor(container: HTMLElement): ScrollAnchor {
  const scrollTop = Math.max(0, container.scrollTop);
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const scrollRatio = maxScroll > 0 ? Math.min(1, scrollTop / maxScroll) : 0;

  const nodes = Array.from(
    container.querySelectorAll<HTMLElement>('[data-source-line]')
  );
  if (nodes.length === 0) {
    return { line: 1, lineOffsetRatio: 0, scrollRatio };
  }

  const containerRect = container.getBoundingClientRect();
  const containerTop = containerRect.top;
  let bestNode: HTMLElement = nodes[0]!;
  let bestLine = Number.parseInt(bestNode.dataset.sourceLine ?? '1', 10) || 1;
  let bestRect = bestNode.getBoundingClientRect();

  for (const el of nodes) {
    const lineNum = Number.parseInt(el.dataset.sourceLine ?? '', 10);
    if (!Number.isFinite(lineNum) || lineNum < 1) continue;
    const rect = el.getBoundingClientRect();
    if (rect.top <= containerTop + 8) {
      bestNode = el;
      bestLine = lineNum;
      bestRect = rect;
    } else {
      break;
    }
  }

  const lineOffsetRatio =
    bestRect.height > 0
      ? Math.max(0, Math.min(1, (containerTop - bestRect.top) / bestRect.height))
      : 0;

  return { line: bestLine, lineOffsetRatio, scrollRatio };
}

function findReadingAnchorElement(
  container: HTMLElement,
  targetLine: number
): HTMLElement | null {
  const nodes = Array.from(
    container.querySelectorAll<HTMLElement>('[data-source-line]')
  );
  if (nodes.length === 0) return null;

  let bestBefore: HTMLElement | null = null;
  for (const el of nodes) {
    const lineNum = Number.parseInt(el.dataset.sourceLine ?? '', 10);
    if (!Number.isFinite(lineNum)) continue;
    if (lineNum === targetLine) return el;
    if (lineNum < targetLine) {
      bestBefore = el;
    } else {
      return bestBefore ?? el;
    }
  }
  return bestBefore ?? nodes[nodes.length - 1] ?? null;
}

interface CompletionState {
  items: WikilinkCompletionItem[];
  activeIndex: number;
  left: number;
  top: number;
  from: number;
  to: number;
  query: string;
}

function extractImageFiles(
  dataTransfer: DataTransfer | null
): File[] {
  if (!dataTransfer) return [];
  const files: File[] = [];
  const items = dataTransfer.items;
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item || !item.type || !item.type.startsWith('image/')) continue;
      const candidate =
        typeof item.getAsFile === 'function' ? item.getAsFile() : null;
      if (candidate) files.push(candidate);
    }
  }
  if (files.length === 0 && dataTransfer.files && dataTransfer.files.length > 0) {
    for (let i = 0; i < dataTransfer.files.length; i += 1) {
      const candidate = dataTransfer.files[i];
      if (candidate && candidate.type.startsWith('image/')) {
        files.push(candidate);
      }
    }
  }
  return files;
}

function sanitizeImageAlt(alt?: string): string {
  if (!alt) return '';
  return alt.replace(/[\[\]\r\n]/g, '').trim();
}

export const ObsidianMarkdownEditor = forwardRef<
  ObsidianMarkdownEditorHandle,
  ObsidianMarkdownEditorProps
>(function ObsidianMarkdownEditor(
  {
    value,
    onChange,
    mode = 'live',
    readOnly = false,
    showTodoFab = true,
    allowSvgImages = false,
    labels,
    features,
    className,
    noteTitles,
    onOpenLink,
    onOpenWikilink,
    resolveImageSrc,
    onUploadImage,
    initialFoldedHeadings,
    onFoldedHeadingsChange,
    onVisibleLineChange,
    extraExtensions,
  },
  ref
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const readingRef = useRef<HTMLElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const uploadSeqRef = useRef(0);
  const lastScrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const prevModeRef = useRef<EditorMode>(mode);
  const lastEmittedVisibleLineRef = useRef<number | null>(null);
  const pendingExternalValueRef = useRef<string | null>(null);
  const editedDuringCompositionRef = useRef(false);
  const inCompositionRef = useRef(false);
  const compositionFlushPendingRef = useRef(false);
  const staleComposingAfterBlurRef = useRef(false);

  const readOnlyCompartmentRef = useRef(new Compartment());
  const placeholderCompartmentRef = useRef(new Compartment());
  const codeHighlightCompartmentRef = useRef(new Compartment());
  const extraExtensionsCompartmentRef = useRef(new Compartment());

  const resolvedLabels = useMemo(() => resolveEditorLabels(labels), [labels]);
  const labelsSignature = JSON.stringify(resolvedLabels);
  const resolvedFeatures = useMemo(
    () => resolveEditorFeatures(features),
    [features]
  );
  const featuresSignature = JSON.stringify(resolvedFeatures);

  const valueRef = useRef(value);
  const modeRef = useRef(mode);
  const onChangeRef = useRef(onChange);
  const readOnlyRef = useRef(readOnly);
  const allowSvgImagesRef = useRef(allowSvgImages);
  const labelsRef = useRef(resolvedLabels);
  const featuresRef = useRef(resolvedFeatures);
  const onOpenLinkRef = useRef(onOpenLink);
  const onOpenWikilinkRef = useRef(onOpenWikilink);
  const resolveImageSrcRef = useRef(resolveImageSrc);
  const onUploadImageRef = useRef(onUploadImage);
  const onFoldedHeadingsChangeRef = useRef(onFoldedHeadingsChange);
  const onVisibleLineChangeRef = useRef(onVisibleLineChange);
  const initialFoldedHeadingsRef = useRef(initialFoldedHeadings);
  const extraExtensionsRef = useRef(extraExtensions);

  valueRef.current = value;
  modeRef.current = mode;
  onChangeRef.current = onChange;
  readOnlyRef.current = readOnly;
  allowSvgImagesRef.current = allowSvgImages;
  labelsRef.current = resolvedLabels;
  featuresRef.current = resolvedFeatures;
  onOpenLinkRef.current = onOpenLink;
  onOpenWikilinkRef.current = onOpenWikilink;
  resolveImageSrcRef.current = resolveImageSrc;
  onUploadImageRef.current = onUploadImage;
  onFoldedHeadingsChangeRef.current = onFoldedHeadingsChange;
  onVisibleLineChangeRef.current = onVisibleLineChange;
  initialFoldedHeadingsRef.current = initialFoldedHeadings;
  extraExtensionsRef.current = extraExtensions;

  const normalizedTitles = (noteTitles ?? [])
    .map((title) => title.trim())
    .filter(Boolean);
  const noteTitlesListRef = useRef<string[]>(normalizedTitles);
  const noteTitlesRef = useRef<ReadonlySet<string>>(new Set());
  noteTitlesListRef.current = normalizedTitles;
  noteTitlesRef.current = new Set(
    normalizedTitles.map((title) => title.toLowerCase())
  );
  const noteTitlesSignature = normalizedTitles
    .map((title) => title.toLowerCase())
    .join('\u0000');

  const completionRef = useRef<CompletionState | null>(null);
  const [completion, setCompletion] = useState<CompletionState | null>(null);
  const [editorFocused, setEditorFocused] = useState(false);

  const scrollToLineImpl = useCallback((lineNumber: number) => {
    const safeLine = Math.max(1, Math.floor(lineNumber || 1));
    if (modeRef.current === 'live') {
      const view = viewRef.current;
      if (!view) return;
      const clamped = Math.min(safeLine, view.state.doc.lines);
      const line = view.state.doc.line(clamped);
      view.dispatch({
        ...(view.state.readOnly ? {} : { selection: { anchor: line.from } }),
        effects: EditorView.scrollIntoView(line.from, {
          y: 'start',
          yMargin: 12,
        }),
      });
      lastScrollAnchorRef.current = {
        line: clamped,
        lineOffsetRatio: 0,
        scrollRatio: 0,
      };
      if (lastEmittedVisibleLineRef.current !== clamped) {
        lastEmittedVisibleLineRef.current = clamped;
        onVisibleLineChangeRef.current?.(clamped);
      }
      return;
    }
    const readingEl = readingRef.current;
    if (!readingEl) return;
    const target = findReadingAnchorElement(readingEl, safeLine);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    lastScrollAnchorRef.current = {
      line: safeLine,
      lineOffsetRatio: 0,
      scrollRatio: 0,
    };
    if (lastEmittedVisibleLineRef.current !== safeLine) {
      lastEmittedVisibleLineRef.current = safeLine;
      onVisibleLineChangeRef.current?.(safeLine);
    }
  }, []);

  const handleWikilinkClick = useCallback(
    (rawTarget: string) => {
      if (rawTarget.startsWith('#')) {
        const currentDocText =
          modeRef.current === 'live' && viewRef.current
            ? viewRef.current.state.doc.toString()
            : valueRef.current;
        const lineNumber = findDocumentAnchorLine(
          currentDocText,
          rawTarget.slice(1)
        );
        if (lineNumber !== null) {
          scrollToLineImpl(lineNumber);
          return;
        }
      }
      onOpenWikilinkRef.current?.(rawTarget);
    },
    [scrollToLineImpl]
  );

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        viewRef.current?.focus();
      },
      insertMarkdown(payload: InsertMarkdownPayload) {
        const view = viewRef.current;
        if (!view || readOnlyRef.current || view.state.readOnly) return;
        applyInsertMarkdown(view, payload);
      },
      scrollToLine(lineNumber: number) {
        scrollToLineImpl(lineNumber);
      },
      getVisibleTopLine() {
        if (modeRef.current === 'live') {
          const view = viewRef.current;
          if (!view) return 1;
          return captureLiveScrollAnchor(view, hostRef.current).line;
        }
        const readingEl = readingRef.current;
        if (!readingEl) return 1;
        return captureReadingScrollAnchor(readingEl).line;
      },
      requestMeasure() {
        viewRef.current?.requestMeasure();
      },
    }),
    [scrollToLineImpl]
  );

  const handleToggleTodo = useCallback(() => {
    const view = viewRef.current;
    if (!view || readOnlyRef.current || view.state.readOnly) return;
    toggleTodoOnSelection(view);
    view.focus();
  }, []);

  const applyCompletion = useCallback((next: CompletionState | null) => {
    completionRef.current = next;
    setCompletion(next);
  }, []);

  const applyExternalSync = useCallback(
    (view: EditorView, normalizedValue: string) => {
      const current = view.state.doc.toString();
      if (current !== normalizedValue) {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: normalizedValue },
          annotations: externalSyncAnnotation.of(true),
          userEvent: 'sync.external',
        });
        if (initialFoldedHeadingsRef.current?.length) {
          applyFoldedHeadingFingerprints(view, initialFoldedHeadingsRef.current);
        }
      }
    },
    []
  );

  const refreshCompletion = useCallback(
    (view: EditorView) => {
      const host = hostRef.current;
      if (!host || !view.hasFocus || view.state.readOnly) {
        if (completionRef.current) applyCompletion(null);
        return;
      }

      const trigger = findWikilinkQueryAtCursor(view.state);
      if (!trigger) {
        if (completionRef.current) applyCompletion(null);
        return;
      }

      const items = getWikilinkCompletionItems(
        trigger.query,
        noteTitlesListRef.current,
        6,
        labelsRef.current.wikilinkCreatePrefix
      );
      if (items.length === 0) {
        if (completionRef.current) applyCompletion(null);
        return;
      }

      const coords = view.coordsAtPos(trigger.to);
      if (!coords) {
        if (completionRef.current) applyCompletion(null);
        return;
      }

      const hostRect = host.getBoundingClientRect();
      const rawLeft = coords.left - hostRect.left;
      const rawTop = coords.bottom - hostRect.top + 6;
      const maxLeft = Math.max(8, hostRect.width - 244);
      const left = Math.min(Math.max(8, rawLeft), maxLeft);
      const estimatedHeight = items.length * 31 + 12;
      let top = rawTop;
      const aboveTop = coords.top - hostRect.top - estimatedHeight - 6;
      if (top + estimatedHeight > hostRect.height && aboveTop >= 8) {
        top = aboveTop;
      }
      const maxTop = Math.max(8, hostRect.height - estimatedHeight);
      top = Math.min(Math.max(8, top), maxTop);
      const prev = completionRef.current;
      const sameTrigger =
        prev !== null &&
        prev.from === trigger.from &&
        prev.query === trigger.query;
      const activeIndex = sameTrigger
        ? Math.min(prev.activeIndex, items.length - 1)
        : 0;

      applyCompletion({
        items,
        activeIndex,
        left,
        top,
        from: trigger.from,
        to: trigger.to,
        query: trigger.query,
      });
    },
    [applyCompletion]
  );

  const acceptCompletionItem = useCallback(
    (view: EditorView, index: number): boolean => {
      if (view.state.readOnly) return false;
      const current = completionRef.current;
      if (!current) return false;
      const item = current.items[index];
      if (!item) return false;

      const doc = view.state.doc;
      const to = Math.min(current.to, doc.length);
      const from = Math.min(current.from, to);
      const hasClosing =
        doc.sliceString(to, Math.min(to + 2, doc.length)) === ']]';
      const insert = hasClosing ? `[[${item.title}` : `[[${item.title}]]`;
      const cursor = from + insert.length + (hasClosing ? 2 : 0);

      applyCompletion(null);
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: cursor },
        scrollIntoView: true,
      });
      view.focus();
      return true;
    },
    [applyCompletion]
  );

  useEffect(() => {
    if (mode !== 'live') {
      return;
    }
    const host = hostRef.current;
    if (!host) return;

    const normalizedInitialValue = valueRef.current.replace(/\r\n?/g, '\n');

    const initialFrontmatter = parseFrontmatterBlock(normalizedInitialValue);
    let initialAnchor: number | null = null;
    if (initialFrontmatter) {
      let cursor = initialFrontmatter.to;
      if (normalizedInitialValue[cursor] === '\n') cursor += 1;
      if (cursor > initialFrontmatter.to) {
        initialAnchor = Math.min(cursor, normalizedInitialValue.length);
      }
    }

    const completionKeymap = Prec.high(
      keymap.of([
        {
          key: 'ArrowDown',
          run: () => {
            const current = completionRef.current;
            if (!current) return false;
            const nextActive = (current.activeIndex + 1) % current.items.length;
            applyCompletion({ ...current, activeIndex: nextActive });
            return true;
          },
        },
        {
          key: 'ArrowUp',
          run: () => {
            const current = completionRef.current;
            if (!current) return false;
            const nextActive =
              (current.activeIndex - 1 + current.items.length) %
              current.items.length;
            applyCompletion({ ...current, activeIndex: nextActive });
            return true;
          },
        },
        {
          key: 'Enter',
          run: (view) => {
            const current = completionRef.current;
            if (!current) return false;
            return acceptCompletionItem(view, current.activeIndex);
          },
        },
        {
          key: 'Tab',
          run: (view) => {
            const current = completionRef.current;
            if (!current) return false;
            return acceptCompletionItem(view, current.activeIndex);
          },
        },
        {
          key: 'Escape',
          run: () => {
            if (!completionRef.current) return false;
            applyCompletion(null);
            return true;
          },
        },
      ])
    );

    let disposed = false;
    let compositionSeq = 0;
    let wasComposing = false;
    let compositionFlushTimer: ReturnType<typeof setTimeout> | null = null;
    let compositionBlurTimer: ReturnType<typeof setTimeout> | null = null;

    const clearCompositionFlushTimer = () => {
      if (compositionFlushTimer !== null) {
        clearTimeout(compositionFlushTimer);
        compositionFlushTimer = null;
      }
    };

    const clearCompositionBlurTimer = () => {
      if (compositionBlurTimer !== null) {
        clearTimeout(compositionBlurTimer);
        compositionBlurTimer = null;
      }
    };

    const clearCompositionTimers = () => {
      clearCompositionFlushTimer();
      clearCompositionBlurTimer();
      compositionFlushPendingRef.current = false;
    };

    let scheduleCompositionFinalize = (_seq: number) => {};

    const uploadImagesAt = (
      view: EditorView,
      files: File[],
      initialFrom: number,
      initialTo: number
    ) => {
      const uploader = onUploadImageRef.current;
      if (!uploader || readOnlyRef.current || view.state.readOnly) return;

      const entries = files.map((file) => {
        uploadSeqRef.current += 1;
        const uploadId = uploadSeqRef.current;
        const placeholderText = `[${labelsRef.current.imageUploading} (#${uploadId})]`;
        return { file, placeholderText };
      });

      const combinedPlaceholder = entries
        .map((entry) => entry.placeholderText)
        .join('\n');

      const docLen = view.state.doc.length;
      const from = Math.max(0, Math.min(initialFrom, docLen));
      const to = Math.max(from, Math.min(initialTo, docLen));

      view.dispatch({
        changes: { from, to, insert: combinedPlaceholder },
        selection: { anchor: from + combinedPlaceholder.length },
        scrollIntoView: true,
        userEvent: 'input.upload.placeholder',
      });

      const replacePlaceholder = (
        token: string,
        replacement: string
      ) => {
        if (disposed || view.state.readOnly) return;
        const docText = view.state.doc.toString();
        const index = docText.indexOf(token);
        if (index < 0) return;
        view.dispatch({
          changes: { from: index, to: index + token.length, insert: replacement },
          userEvent: 'input.upload.complete',
        });
      };

      for (const { file, placeholderText } of entries) {
        let uploadPromise: Promise<UploadedImageResult | null>;
        try {
          uploadPromise = Promise.resolve(uploader(file));
        } catch {
          replacePlaceholder(placeholderText, '');
          continue;
        }
        uploadPromise
          .then((result) => {
            if (result?.refPath) {
              const alt = sanitizeImageAlt(result.alt);
              replacePlaceholder(placeholderText, `![${alt}](${result.refPath})`);
            } else {
              replacePlaceholder(placeholderText, '');
            }
          })
          .catch(() => {
            replacePlaceholder(placeholderText, '');
          });
      }
    };

    const mediaHandler = EditorView.domEventHandlers({
      paste(event, view) {
        if (readOnlyRef.current || view.state.readOnly) return false;
        if (!onUploadImageRef.current) return false;
        const files = extractImageFiles(event.clipboardData);
        if (files.length === 0) return false;

        event.preventDefault();
        const selection = view.state.selection.main;
        uploadImagesAt(view, files, selection.from, selection.to);
        return true;
      },
      drop(event, view) {
        if (readOnlyRef.current || view.state.readOnly) return false;
        if (!onUploadImageRef.current) return false;
        const files = extractImageFiles(event.dataTransfer);
        if (files.length === 0) return false;

        event.preventDefault();
        const pos =
          view.posAtCoords({ x: event.clientX, y: event.clientY }) ??
          view.state.selection.main.from;
        uploadImagesAt(view, files, pos, pos);
        return true;
      },
    });

    const state = EditorState.create({
      doc: normalizedInitialValue,
      selection:
        initialAnchor !== null ? { anchor: initialAnchor } : undefined,
      extensions: [
        readOnlyCompartmentRef.current.of([
          EditorState.readOnly.of(readOnlyRef.current),
          EditorView.editable.of(!readOnlyRef.current),
        ]),
        history(),
        completionKeymap,
        createTodoExtension(),
        createFormatCommandsExtension(),
        createHeadingFoldExtension({
          onFoldedHeadingsChange: (fingerprints) =>
            onFoldedHeadingsChangeRef.current?.(fingerprints),
          getLabels: () => labelsRef.current,
        }),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        codeHighlightCompartmentRef.current.of(
          featuresRef.current.codeHighlight
            ? [
                markdown({
                  base: markdownLanguage,
                  codeLanguages: codeLanguageDescriptions,
                }),
                createCodeHighlightExtension(),
              ]
            : [markdown({ base: markdownLanguage })]
        ),
        EditorView.lineWrapping,
        mediaHandler,
        placeholderCompartmentRef.current.of(
          placeholder(labelsRef.current.placeholder)
        ),
        createLivePreviewExtension({
          onOpenLink: (url) => onOpenLinkRef.current?.(url),
          onOpenWikilink: handleWikilinkClick,
          getExistingTitles: () => noteTitlesRef.current,
          getAllowSvgImages: () => allowSvgImagesRef.current,
          getLabels: () => labelsRef.current,
          getFeatures: () => featuresRef.current,
          getResolveImageSrc: () => resolveImageSrcRef.current,
        }),
        extraExtensionsCompartmentRef.current.of(
          extraExtensionsRef.current ?? []
        ),
        EditorView.updateListener.of((update) => {
          const currentlyComposing = isViewComposing(update.view);
          const isExternalSync =
            update.transactions.length > 0 &&
            update.transactions.every((tr) =>
              Boolean(tr.annotation(externalSyncAnnotation))
            );
          if (update.docChanged && !isExternalSync) {
            if (
              currentlyComposing ||
              inCompositionRef.current ||
              compositionFlushPendingRef.current ||
              update.transactions.some((tr) =>
                tr.isUserEvent('input.type.compose')
              )
            ) {
              editedDuringCompositionRef.current = true;
              if (compositionFlushPendingRef.current) {
                clearCompositionTimers();
                pendingExternalValueRef.current = null;
                if (!currentlyComposing) {
                  inCompositionRef.current = false;
                  editedDuringCompositionRef.current = false;
                }
              }
            }
            onChangeRef.current?.(update.state.doc.toString());
          }

          const exitedComposition =
            (wasComposing && !currentlyComposing) ||
            (!currentlyComposing &&
              inCompositionRef.current &&
              !compositionFlushPendingRef.current);
          wasComposing = currentlyComposing;
          if (exitedComposition && !compositionFlushPendingRef.current) {
            scheduleCompositionFinalize(compositionSeq);
          }

          if (update.focusChanged) {
            setEditorFocused(update.view.hasFocus);
          }
          if (
            update.docChanged ||
            update.selectionSet ||
            update.focusChanged
          ) {
            refreshCompletion(update.view);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    if (initialFoldedHeadingsRef.current?.length) {
      applyFoldedHeadingFingerprints(view, initialFoldedHeadingsRef.current);
    }

    // Re-measure CM6 HeightMap when contentDOM width or height changes
    // (e.g. host app changes --dme-font-size or --dme-content-max-width)
    let contentResizeObserver: ResizeObserver | null = null;
    let contentMeasureRafId: number | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      let lastWidth = -1;
      let lastHeight = -1;
      contentResizeObserver = new ResizeObserver((entries) => {
        if (disposed) return;
        const entry = entries[0];
        if (!entry) return;
        const nextWidth = Math.round(entry.contentRect.width);
        const nextHeight = Math.round(entry.contentRect.height);
        if (nextWidth === lastWidth && nextHeight === lastHeight) return;
        lastWidth = nextWidth;
        lastHeight = nextHeight;
        if (contentMeasureRafId !== null) {
          cancelAnimationFrame(contentMeasureRafId);
        }
        contentMeasureRafId = requestAnimationFrame(() => {
          contentMeasureRafId = null;
          if (!disposed) {
            view.requestMeasure();
          }
        });
      });
      contentResizeObserver.observe(view.contentDOM);
    }

    const finalizeCompositionSync = (
      seq: number,
      attempt = 0,
      waitedPostEndWindow = false
    ) => {
      if (disposed || seq !== compositionSeq) return;
      if (isViewComposing(view)) {
        if (attempt < MAX_COMPOSITION_FLUSH_RETRIES) {
          clearCompositionFlushTimer();
          compositionFlushPendingRef.current = true;
          compositionFlushTimer = setTimeout(() => {
            compositionFlushTimer = null;
            finalizeCompositionSync(seq, attempt + 1, waitedPostEndWindow);
          }, COMPOSITION_FLUSH_DELAY_MS);
          return;
        }
        // Retry limit exhausted: release inCompositionRef so subsequent external
        // syncs are never permanently deadlocked.
        compositionFlushPendingRef.current = false;
        inCompositionRef.current = false;
        wasComposing = false;
        pendingExternalValueRef.current = null;
        editedDuringCompositionRef.current = false;
        return;
      }

      const pending = pendingExternalValueRef.current;
      const hadLocalEdit = editedDuringCompositionRef.current;

      if (!hadLocalEdit && pending !== null && !waitedPostEndWindow) {
        clearCompositionFlushTimer();
        compositionFlushPendingRef.current = true;
        compositionFlushTimer = setTimeout(() => {
          compositionFlushTimer = null;
          finalizeCompositionSync(seq, attempt, true);
        }, COMPOSITION_FLUSH_DELAY_MS);
        return;
      }

      compositionFlushPendingRef.current = false;
      inCompositionRef.current = false;
      staleComposingAfterBlurRef.current = false;
      wasComposing = false;
      pendingExternalValueRef.current = null;
      editedDuringCompositionRef.current = false;
      if (hadLocalEdit) {
        return;
      }
      if (pending !== null) {
        applyExternalSync(view, pending);
      }
    };

    scheduleCompositionFinalize = (seq: number) => {
      compositionFlushPendingRef.current = true;
      queueMicrotask(() => {
        finalizeCompositionSync(seq);
      });
    };

    const handleCompositionStart = () => {
      clearCompositionTimers();
      compositionSeq += 1;
      staleComposingAfterBlurRef.current = false;
      if (editedDuringCompositionRef.current) {
        pendingExternalValueRef.current = null;
      }
      inCompositionRef.current = true;
      editedDuringCompositionRef.current = false;
      wasComposing = true;
    };

    const handleCompositionEnd = () => {
      staleComposingAfterBlurRef.current = false;
      scheduleCompositionFinalize(compositionSeq);
    };

    const handleCompositionFocus = () => {
      staleComposingAfterBlurRef.current = false;
    };

    const handleCompositionBlur = () => {
      if (
        !inCompositionRef.current &&
        !isViewComposing(view) &&
        pendingExternalValueRef.current === null
      ) {
        return;
      }
      const seq = compositionSeq;
      clearCompositionBlurTimer();
      compositionFlushPendingRef.current = true;
      compositionBlurTimer = setTimeout(() => {
        compositionBlurTimer = null;
        if (disposed || seq !== compositionSeq) return;
        if (view.hasFocus) {
          compositionFlushPendingRef.current = compositionFlushTimer !== null;
          return;
        }
        clearCompositionFlushTimer();
        compositionFlushPendingRef.current = false;
        inCompositionRef.current = false;
        wasComposing = false;
        staleComposingAfterBlurRef.current = isViewComposing(view);
        const pending = pendingExternalValueRef.current;
        const hadLocalEdit = editedDuringCompositionRef.current;
        pendingExternalValueRef.current = null;
        editedDuringCompositionRef.current = false;
        if (hadLocalEdit) {
          return;
        }
        if (pending !== null) {
          applyExternalSync(view, pending);
        }
      }, COMPOSITION_BLUR_DELAY_MS);
    };

    const editContext = getContentEditContext(view.contentDOM);
    view.contentDOM.addEventListener('compositionstart', handleCompositionStart);
    view.contentDOM.addEventListener('compositionend', handleCompositionEnd);
    view.contentDOM.addEventListener('blur', handleCompositionBlur);
    view.contentDOM.addEventListener('focus', handleCompositionFocus);
    editContext?.addEventListener('compositionstart', handleCompositionStart);
    editContext?.addEventListener('compositionend', handleCompositionEnd);

    let visibleLineTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleVisibleLineEmit = () => {
      if (!onVisibleLineChangeRef.current) return;
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      visibleLineTimer = setTimeout(() => {
        visibleLineTimer = null;
        if (disposed) return;
        const anchor = captureLiveScrollAnchor(view, host);
        lastScrollAnchorRef.current = anchor;
        if (lastEmittedVisibleLineRef.current !== anchor.line) {
          lastEmittedVisibleLineRef.current = anchor.line;
          onVisibleLineChangeRef.current?.(anchor.line);
        }
      }, VISIBLE_LINE_DEBOUNCE_MS);
    };

    const handleScroll = () => {
      if (completionRef.current) refreshCompletion(view);
      lastScrollAnchorRef.current = captureLiveScrollAnchor(view, host);
      scheduleVisibleLineEmit();
    };
    host.addEventListener('scroll', handleScroll, { passive: true });
    view.scrollDOM.addEventListener('scroll', handleScroll, { passive: true });

    let restoreRafId: number | null = null;
    let restoreRefineRafId: number | null = null;
    if (prevModeRef.current === 'reading' && lastScrollAnchorRef.current) {
      const anchorToRestore = lastScrollAnchorRef.current;
      restoreRafId = requestAnimationFrame(() => {
        restoreRafId = null;
        if (disposed) return;
        const clampedLine = Math.max(
          1,
          Math.min(anchorToRestore.line, view.state.doc.lines)
        );
        const line = view.state.doc.line(clampedLine);
        view.requestMeasure();
        view.dispatch({
          effects: EditorView.scrollIntoView(line.from, {
            y: 'start',
            yMargin: 0,
          }),
        });
        if (lastEmittedVisibleLineRef.current !== clampedLine) {
          lastEmittedVisibleLineRef.current = clampedLine;
          onVisibleLineChangeRef.current?.(clampedLine);
        }
        restoreRefineRafId = requestAnimationFrame(() => {
          restoreRefineRafId = null;
          if (disposed) return;
          const scroller = getLiveScrollContainer(view, host);
          const paddingTop =
            getElementPaddingTop(scroller) +
            getElementPaddingTop(view.contentDOM);
          try {
            const block = view.lineBlockAt(line.from);
            if (block.height > 0 || block.top > 0) {
              scroller.scrollTop = Math.max(
                0,
                block.top +
                  anchorToRestore.lineOffsetRatio * block.height +
                  paddingTop
              );
            } else {
              const maxScroll = Math.max(
                0,
                scroller.scrollHeight - scroller.clientHeight
              );
              if (maxScroll > 0 && anchorToRestore.scrollRatio > 0) {
                scroller.scrollTop = maxScroll * anchorToRestore.scrollRatio;
              }
            }
          } catch {
            // Keep scrollIntoView position
          }
        });
      });
    }
    prevModeRef.current = 'live';

    return () => {
      disposed = true;
      if (restoreRafId !== null) cancelAnimationFrame(restoreRafId);
      if (restoreRefineRafId !== null) cancelAnimationFrame(restoreRefineRafId);
      if (contentMeasureRafId !== null) {
        cancelAnimationFrame(contentMeasureRafId);
      }
      contentResizeObserver?.disconnect();
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      const scroller = getLiveScrollContainer(view, host);
      if (
        view.dom.isConnected &&
        scroller.isConnected &&
        scroller.clientHeight > 0
      ) {
        lastScrollAnchorRef.current = captureLiveScrollAnchor(view, host);
      }
      clearCompositionTimers();
      host.removeEventListener('scroll', handleScroll);
      view.scrollDOM.removeEventListener('scroll', handleScroll);
      editContext?.removeEventListener(
        'compositionstart',
        handleCompositionStart
      );
      editContext?.removeEventListener('compositionend', handleCompositionEnd);
      view.contentDOM.removeEventListener(
        'compositionstart',
        handleCompositionStart
      );
      view.contentDOM.removeEventListener(
        'compositionend',
        handleCompositionEnd
      );
      view.contentDOM.removeEventListener('blur', handleCompositionBlur);
      view.contentDOM.removeEventListener('focus', handleCompositionFocus);
      inCompositionRef.current = false;
      compositionFlushPendingRef.current = false;
      staleComposingAfterBlurRef.current = false;
      pendingExternalValueRef.current = null;
      editedDuringCompositionRef.current = false;
      view.destroy();
      viewRef.current = null;
      completionRef.current = null;
      setCompletion(null);
      setEditorFocused(false);
    };
  }, [
    mode,
    applyCompletion,
    acceptCompletionItem,
    refreshCompletion,
    applyExternalSync,
    handleWikilinkClick,
  ]);

  // Sync external value changes in live mode
  useEffect(() => {
    if (mode !== 'live') return;
    const view = viewRef.current;
    if (!view) return;
    const normalizedValue = value.replace(/\r\n?/g, '\n');
    const viewComposing =
      isViewComposing(view) && !staleComposingAfterBlurRef.current;
    if (!viewComposing && !compositionFlushPendingRef.current) {
      inCompositionRef.current = false;
    }
    if (
      viewComposing ||
      inCompositionRef.current ||
      compositionFlushPendingRef.current
    ) {
      pendingExternalValueRef.current = normalizedValue;
      return;
    }
    pendingExternalValueRef.current = null;
    editedDuringCompositionRef.current = false;
    applyExternalSync(view, normalizedValue);
  }, [value, mode, applyExternalSync]);

  // Dynamically reconfigure readOnly
  useEffect(() => {
    if (mode !== 'live') return;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        readOnlyCompartmentRef.current.reconfigure([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        refreshLivePreviewEffect.of(null),
      ],
    });
    if (readOnly && completionRef.current) {
      applyCompletion(null);
    }
  }, [readOnly, mode, applyCompletion]);

  // Dynamically reconfigure placeholder and refresh labels/SVG/titles decorations
  useEffect(() => {
    if (mode !== 'live') return;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        placeholderCompartmentRef.current.reconfigure(
          placeholder(resolvedLabels.placeholder)
        ),
        refreshLivePreviewEffect.of(null),
      ],
    });
    refreshCompletion(view);
  }, [
    mode,
    labelsSignature,
    allowSvgImages,
    noteTitlesSignature,
    resolveImageSrc,
    resolvedLabels.placeholder,
    refreshCompletion,
  ]);

  // Dynamically reconfigure code highlighting and refresh rich preview decorations on feature changes
  useEffect(() => {
    if (mode !== 'live') return;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        codeHighlightCompartmentRef.current.reconfigure(
          resolvedFeatures.codeHighlight
            ? [
                markdown({
                  base: markdownLanguage,
                  codeLanguages: codeLanguageDescriptions,
                }),
                createCodeHighlightExtension(),
              ]
            : [markdown({ base: markdownLanguage })]
        ),
        refreshLivePreviewEffect.of(null),
      ],
    });
  }, [featuresSignature, resolvedFeatures.codeHighlight, mode]);

  // Dynamically reconfigure extraExtensions
  useEffect(() => {
    if (mode !== 'live') return;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: extraExtensionsCompartmentRef.current.reconfigure(
        extraExtensions ?? []
      ),
    });
  }, [extraExtensions, mode]);

  // Reading mode scroll position restore & visible-line tracking
  useEffect(() => {
    if (mode !== 'reading') return;
    const container = readingRef.current;
    if (!container) return;

    let disposed = false;
    let visibleLineTimer: ReturnType<typeof setTimeout> | null = null;
    let restoreRafId: number | null = null;
    let stabilizeObserver: ResizeObserver | null = null;
    let stabilizeTimer: ReturnType<typeof setTimeout> | null = null;
    let stopStabilizing: (() => void) | null = null;

    const applyReadingRestore = (anchorToRestore: ScrollAnchor) => {
      const targetEl = findReadingAnchorElement(
        container,
        anchorToRestore.line
      );
      if (targetEl) {
        const containerRect = container.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();
        const relativeTop = targetRect.top - containerRect.top;
        if (
          targetRect.height > 0 ||
          relativeTop !== 0 ||
          container.scrollTop > 0
        ) {
          container.scrollTop = Math.max(
            0,
            container.scrollTop +
              relativeTop +
              anchorToRestore.lineOffsetRatio * targetRect.height
          );
        } else {
          const maxScroll = Math.max(
            0,
            container.scrollHeight - container.clientHeight
          );
          if (maxScroll > 0 && anchorToRestore.scrollRatio > 0) {
            container.scrollTop = maxScroll * anchorToRestore.scrollRatio;
          } else if (typeof targetEl.scrollIntoView === 'function') {
            targetEl.scrollIntoView({ block: 'start' });
          }
        }
      } else {
        const maxScroll = Math.max(
          0,
          container.scrollHeight - container.clientHeight
        );
        if (maxScroll > 0 && anchorToRestore.scrollRatio > 0) {
          container.scrollTop = maxScroll * anchorToRestore.scrollRatio;
        }
      }
    };

    if (prevModeRef.current === 'live' && lastScrollAnchorRef.current) {
      const anchorToRestore = lastScrollAnchorRef.current;
      restoreRafId = requestAnimationFrame(() => {
        restoreRafId = null;
        if (disposed) return;
        applyReadingRestore(anchorToRestore);
        if (lastEmittedVisibleLineRef.current !== anchorToRestore.line) {
          lastEmittedVisibleLineRef.current = anchorToRestore.line;
          onVisibleLineChangeRef.current?.(anchorToRestore.line);
        }

        // Re-pin anchor briefly while async Mermaid/KaTeX/images above it settle
        const readingBody = container.querySelector<HTMLElement>(
          '.dme-reading-body'
        );
        if (readingBody && typeof ResizeObserver !== 'undefined') {
          const disconnectStabilizer = () => {
            stabilizeObserver?.disconnect();
            stabilizeObserver = null;
            if (stabilizeTimer !== null) {
              clearTimeout(stabilizeTimer);
              stabilizeTimer = null;
            }
            container.removeEventListener('wheel', disconnectStabilizer);
            container.removeEventListener('pointerdown', disconnectStabilizer);
            container.removeEventListener('touchstart', disconnectStabilizer);
            container.removeEventListener('keydown', disconnectStabilizer);
          };
          stopStabilizing = disconnectStabilizer;

          stabilizeObserver = new ResizeObserver(() => {
            if (disposed) return;
            applyReadingRestore(anchorToRestore);
          });
          stabilizeObserver.observe(readingBody);

          container.addEventListener('wheel', disconnectStabilizer, {
            passive: true,
          });
          container.addEventListener('pointerdown', disconnectStabilizer, {
            passive: true,
          });
          container.addEventListener('touchstart', disconnectStabilizer, {
            passive: true,
          });
          container.addEventListener('keydown', disconnectStabilizer);

          stabilizeTimer = setTimeout(
            disconnectStabilizer,
            READING_LAYOUT_STABILIZE_MS
          );
        }
      });
    }
    prevModeRef.current = 'reading';

    const handleReadingScroll = () => {
      const anchor = captureReadingScrollAnchor(container);
      lastScrollAnchorRef.current = anchor;
      if (!onVisibleLineChangeRef.current) return;
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      visibleLineTimer = setTimeout(() => {
        visibleLineTimer = null;
        if (disposed) return;
        const latest = captureReadingScrollAnchor(container);
        lastScrollAnchorRef.current = latest;
        if (lastEmittedVisibleLineRef.current !== latest.line) {
          lastEmittedVisibleLineRef.current = latest.line;
          onVisibleLineChangeRef.current?.(latest.line);
        }
      }, VISIBLE_LINE_DEBOUNCE_MS);
    };

    container.addEventListener('scroll', handleReadingScroll, { passive: true });

    return () => {
      disposed = true;
      if (restoreRafId !== null) cancelAnimationFrame(restoreRafId);
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      stopStabilizing?.();
      if (container.isConnected && container.clientHeight > 0) {
        lastScrollAnchorRef.current = captureReadingScrollAnchor(container);
      }
      container.removeEventListener('scroll', handleReadingScroll);
    };
  }, [mode]);

  const handleReadingToggleTask = useCallback(
    (taskIndex: number, nextChecked: boolean) => {
      if (readOnlyRef.current || !onChangeRef.current) return;
      const next = toggleTaskAtIndex(valueRef.current, taskIndex, nextChecked);
      if (next !== valueRef.current) {
        onChangeRef.current(next);
      }
    },
    []
  );

  if (mode === 'reading') {
    return (
      <MarkdownReadingView
        ref={readingRef}
        value={value}
        className={className}
        allowSvgImages={allowSvgImages}
        labels={labels}
        features={features}
        noteTitles={noteTitles}
        onOpenLink={onOpenLink}
        onOpenWikilink={handleWikilinkClick}
        resolveImageSrc={resolveImageSrc}
        onToggleTask={!readOnly && onChange ? handleReadingToggleTask : undefined}
      />
    );
  }

  const rootClassName = className
    ? `dme-root dme-editor ${className}`
    : 'dme-root dme-editor';

  return (
    <div
      className={rootClassName}
      data-focused={editorFocused ? 'true' : 'false'}
      data-readonly={readOnly ? 'true' : 'false'}
    >
      <div ref={hostRef} className="dme-editor-host" />
      {showTodoFab && !readOnly ? (
        <div className="dme-todo-fab-wrap">
          <button
            type="button"
            className="dme-todo-fab"
            title={resolvedLabels.todoFabTooltip}
            aria-label={resolvedLabels.todoFabTooltip}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={handleToggleTodo}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3" y="5" width="6" height="6" rx="1" />
              <path d="m3 17 2 2 4-4" />
              <path d="M13 6h8" />
              <path d="M13 12h8" />
              <path d="M13 18h8" />
            </svg>
          </button>
        </div>
      ) : null}
      {completion && !readOnly ? (
        <div
          className="cm-wikilink-complete"
          style={{
            left: `${completion.left}px`,
            top: `${completion.top}px`,
          }}
          role="listbox"
          aria-label={resolvedLabels.wikilinkListAria}
        >
          {completion.items.map((item, index) => {
            const active = index === completion.activeIndex;
            return (
              <button
                key={`${item.isNew ? 'new' : 'note'}:${item.title}:${index}`}
                type="button"
                role="option"
                aria-selected={active}
                className={`cm-wikilink-complete-item${
                  active ? ' is-active' : ''
                }${item.isNew ? ' is-new' : ''}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  const view = viewRef.current;
                  if (view) acceptCompletionItem(view, index);
                }}
                onMouseEnter={() => {
                  const current = completionRef.current;
                  if (!current || current.activeIndex === index) return;
                  applyCompletion({ ...current, activeIndex: index });
                }}
              >
                <span
                  className="cm-wikilink-complete-icon"
                  aria-hidden="true"
                >
                  {item.isNew ? '＋' : '↗'}
                </span>
                <span className="cm-wikilink-complete-label">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
});
