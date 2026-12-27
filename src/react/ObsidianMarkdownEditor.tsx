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
import {
  anchorDisplayLine,
  captureLiveScrollAnchor,
  captureReadingScrollAnchor,
  computeLiveRestoreScrollTop,
  computeReadingRestoreScrollTop,
  findReadingAnchorElement,
  getLiveScrollContainer,
  type ScrollAnchor,
} from './scrollSync';

const externalSyncAnnotation = Annotation.define<boolean>();
const COMPOSITION_FLUSH_DELAY_MS = 50;
const COMPOSITION_BLUR_DELAY_MS = 20;
const MAX_COMPOSITION_FLUSH_RETRIES = 3;
const LAYOUT_STABILIZE_MS = 700;
const PROGRAMMATIC_SCROLL_GRACE_MS = 160;
const SMOOTH_JUMP_GRACE_MS = 650;
const USER_INPUT_RECENCY_MS = 180;
const VISIBLE_LINE_DEBOUNCE_MS = 80;

interface ScrollMetricsSnapshot {
  scrollHeight: number;
  clientHeight: number;
}

function isLayoutShrinkClamp(
  prev: ScrollMetricsSnapshot | null,
  scroller: HTMLElement,
  lastUserInputAt: number
): boolean {
  if (!prev) return false;
  if (Date.now() - lastUserInputAt <= USER_INPUT_RECENCY_MS) return false;
  const prevMax = Math.max(0, prev.scrollHeight - prev.clientHeight);
  const currMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (currMax >= prevMax - 1) return false;
  return scroller.scrollTop >= currMax - 4;
}

interface ProgrammaticScrollGuard {
  applying: boolean;
  active: boolean;
  expectedTop: number;
  ignoreAllUntil: number;
  timer: ReturnType<typeof setTimeout> | null;
}

function createProgrammaticScrollGuard(): ProgrammaticScrollGuard {
  return {
    applying: false,
    active: false,
    expectedTop: 0,
    ignoreAllUntil: 0,
    timer: null,
  };
}

function clearProgrammaticScrollGuard(guard: ProgrammaticScrollGuard): void {
  if (guard.timer !== null) {
    clearTimeout(guard.timer);
    guard.timer = null;
  }
  guard.applying = false;
  guard.active = false;
  guard.ignoreAllUntil = 0;
}

function armProgrammaticScrollGuard(
  guard: ProgrammaticScrollGuard,
  actualScrollTop: number,
  graceMs = PROGRAMMATIC_SCROLL_GRACE_MS,
  ignoreAll = false
): void {
  if (guard.timer !== null) {
    clearTimeout(guard.timer);
    guard.timer = null;
  }
  guard.active = true;
  guard.expectedTop = actualScrollTop;
  guard.ignoreAllUntil = ignoreAll ? Date.now() + graceMs : 0;
  guard.timer = setTimeout(() => {
    guard.timer = null;
    guard.active = false;
    guard.ignoreAllUntil = 0;
  }, graceMs);
}

function shouldIgnoreGuardedScroll(
  guard: ProgrammaticScrollGuard,
  currentScrollTop: number
): boolean {
  if (guard.applying) return true;
  if (!guard.active) return false;
  if (guard.ignoreAllUntil > 0 && Date.now() < guard.ignoreAllUntil) {
    return true;
  }
  if (Math.abs(currentScrollTop - guard.expectedTop) <= 4) {
    return true;
  }
  // Scroll moved meaningfully away from the programmatic target: user scrolled.
  clearProgrammaticScrollGuard(guard);
  return false;
}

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

export interface RequestMeasureOptions {
  /** Re-anchor scroll position to the shared line/edge anchor after layout recalculation. */
  preserveScroll?: boolean;
}

export interface ObsidianMarkdownEditorHandle {
  focus: () => void;
  insertMarkdown: (payload: InsertMarkdownPayload) => void;
  scrollToLine: (lineNumber: number) => void;
  getVisibleTopLine: () => number;
  requestMeasure: (options?: RequestMeasureOptions) => void;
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
  const shellRef = useRef<HTMLDivElement | null>(null);
  const editorLayerRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const readingRef = useRef<HTMLElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const uploadSeqRef = useRef(0);
  const anchorVersionRef = useRef(0);
  const sharedAnchorRef = useRef<ScrollAnchor | null>(null);
  const liveSyncedVersionRef = useRef(0);
  const readingSyncedVersionRef = useRef(0);
  const liveLayoutDirtyRef = useRef(false);
  const liveGuardRef = useRef<ProgrammaticScrollGuard>(
    createProgrammaticScrollGuard()
  );
  const readingGuardRef = useRef<ProgrammaticScrollGuard>(
    createProgrammaticScrollGuard()
  );
  const stopLiveStabilizerRef = useRef<(() => void) | null>(null);
  const stopReadingStabilizerRef = useRef<(() => void) | null>(null);
  const liveRestoreRafRef = useRef<number | null>(null);
  const liveRestoreRefineRafRef = useRef<number | null>(null);
  const readingRestoreRafRef = useRef<number | null>(null);
  const lastShellSizeRef = useRef<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const shellWasHiddenRef = useRef(false);
  const lastLiveMetricsRef = useRef<ScrollMetricsSnapshot | null>(null);
  const lastReadingMetricsRef = useRef<ScrollMetricsSnapshot | null>(null);
  const lastLiveUserInputAtRef = useRef(0);
  const lastReadingUserInputAtRef = useRef(0);
  const lastEmittedVisibleLineRef = useRef<number | null>(null);
  const pendingExternalValueRef = useRef<string | null>(null);
  const editedDuringCompositionRef = useRef(false);
  const inCompositionRef = useRef(false);
  const compositionFlushPendingRef = useRef(false);
  const staleComposingAfterBlurRef = useRef(false);

  // Lazily mount EditorView on first visit to live mode, then keep it alive across mode switches.
  const [liveMounted, setLiveMounted] = useState<boolean>(
    () => mode === 'live'
  );
  useEffect(() => {
    if (mode === 'live' && !liveMounted) {
      setLiveMounted(true);
    }
  }, [mode, liveMounted]);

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

  const cancelLiveRestore = useCallback(() => {
    if (liveRestoreRafRef.current !== null) {
      cancelAnimationFrame(liveRestoreRafRef.current);
      liveRestoreRafRef.current = null;
    }
    if (liveRestoreRefineRafRef.current !== null) {
      cancelAnimationFrame(liveRestoreRefineRafRef.current);
      liveRestoreRefineRafRef.current = null;
    }
    stopLiveStabilizerRef.current?.();
    stopLiveStabilizerRef.current = null;
  }, []);

  const cancelReadingRestore = useCallback(() => {
    if (readingRestoreRafRef.current !== null) {
      cancelAnimationFrame(readingRestoreRafRef.current);
      readingRestoreRafRef.current = null;
    }
    stopReadingStabilizerRef.current?.();
    stopReadingStabilizerRef.current = null;
  }, []);

  const applyLiveAnchorNow = useCallback(
    (view: EditorView, anchor: ScrollAnchor, allowScrollIntoView: boolean) => {
      const host = hostRef.current;
      const scroller = getLiveScrollContainer(view, host);
      const guard = liveGuardRef.current;
      let usedScrollIntoView = false;
      guard.applying = true;
      try {
        if (anchor.edge === 'top') {
          scroller.scrollTop = 0;
        } else if (anchor.edge === 'bottom') {
          const maxScroll = Math.max(
            0,
            scroller.scrollHeight - scroller.clientHeight
          );
          if (maxScroll > 0) {
            scroller.scrollTop = scroller.scrollHeight;
          }
        } else {
          const clampedLine = Math.max(
            1,
            Math.min(Math.floor(anchor.exactLine), view.state.doc.lines)
          );
          const line = view.state.doc.line(clampedLine);
          const outsideViewport =
            line.from < view.viewport.from || line.from > view.viewport.to;
          if (allowScrollIntoView && outsideViewport) {
            usedScrollIntoView = true;
            view.dispatch({
              effects: EditorView.scrollIntoView(line.from, {
                y: 'start',
                yMargin: 0,
              }),
            });
          } else {
            const targetTop = computeLiveRestoreScrollTop(view, host, anchor);
            if (targetTop !== null) {
              scroller.scrollTop = targetTop;
            } else if (allowScrollIntoView) {
              usedScrollIntoView = true;
              view.dispatch({
                effects: EditorView.scrollIntoView(line.from, {
                  y: 'start',
                  yMargin: 0,
                }),
              });
            }
          }
        }
      } finally {
        guard.applying = false;
        // EditorView.scrollIntoView updates scrollTop asynchronously on CM6's measure RAF,
        // so ignore all scroll events during that brief window until the refinement RAF sets scrollTop directly.
        armProgrammaticScrollGuard(
          guard,
          scroller.scrollTop,
          PROGRAMMATIC_SCROLL_GRACE_MS,
          usedScrollIntoView
        );
        lastLiveMetricsRef.current = {
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
        };
      }
    },
    []
  );

  const scheduleLiveRestore = useCallback(
    (anchor: ScrollAnchor, withStabilizer: boolean) => {
      cancelLiveRestore();
      const view = viewRef.current;
      if (!view) return;
      const displayLine = anchorDisplayLine(anchor);
      if (lastEmittedVisibleLineRef.current !== displayLine) {
        lastEmittedVisibleLineRef.current = displayLine;
        onVisibleLineChangeRef.current?.(displayLine);
      }
      liveRestoreRafRef.current = requestAnimationFrame(() => {
        liveRestoreRafRef.current = null;
        const activeView = viewRef.current;
        if (!activeView || modeRef.current !== 'live') return;
        activeView.requestMeasure();
        applyLiveAnchorNow(activeView, anchor, true);
        liveSyncedVersionRef.current = anchor.version;
        liveLayoutDirtyRef.current = false;

        liveRestoreRefineRafRef.current = requestAnimationFrame(() => {
          liveRestoreRefineRafRef.current = null;
          const refinedView = viewRef.current;
          if (!refinedView || modeRef.current !== 'live') return;
          applyLiveAnchorNow(refinedView, anchor, false);
          liveSyncedVersionRef.current = anchor.version;
          liveLayoutDirtyRef.current = false;

          if (!withStabilizer || typeof ResizeObserver === 'undefined') {
            return;
          }
          const scroller = getLiveScrollContainer(refinedView, hostRef.current);
          let observer: ResizeObserver | null = null;
          let timer: ReturnType<typeof setTimeout> | null = null;
          const disconnect = () => {
            observer?.disconnect();
            observer = null;
            if (timer !== null) {
              clearTimeout(timer);
              timer = null;
            }
            scroller.removeEventListener('wheel', disconnect);
            scroller.removeEventListener('pointerdown', disconnect);
            scroller.removeEventListener('touchstart', disconnect);
            scroller.removeEventListener('keydown', disconnect);
            if (stopLiveStabilizerRef.current === disconnect) {
              stopLiveStabilizerRef.current = null;
            }
          };
          stopLiveStabilizerRef.current = disconnect;

          observer = new ResizeObserver(() => {
            const currentView = viewRef.current;
            if (!currentView || modeRef.current !== 'live') {
              disconnect();
              return;
            }
            applyLiveAnchorNow(currentView, anchor, false);
          });
          observer.observe(refinedView.contentDOM);
          scroller.addEventListener('wheel', disconnect, { passive: true });
          scroller.addEventListener('pointerdown', disconnect, {
            passive: true,
          });
          scroller.addEventListener('touchstart', disconnect, {
            passive: true,
          });
          scroller.addEventListener('keydown', disconnect);
          timer = setTimeout(disconnect, LAYOUT_STABILIZE_MS);
        });
      });
    },
    [applyLiveAnchorNow, cancelLiveRestore]
  );

  const applyReadingAnchorNow = useCallback(
    (container: HTMLElement, anchor: ScrollAnchor) => {
      const guard = readingGuardRef.current;
      guard.applying = true;
      try {
        const targetTop = computeReadingRestoreScrollTop(container, anchor);
        if (targetTop !== null) {
          container.scrollTop = targetTop;
        } else {
          const targetEl = findReadingAnchorElement(
            container,
            anchorDisplayLine(anchor)
          );
          if (targetEl && typeof targetEl.scrollIntoView === 'function') {
            targetEl.scrollIntoView({ block: 'start' });
          }
        }
      } finally {
        guard.applying = false;
        armProgrammaticScrollGuard(guard, container.scrollTop);
        lastReadingMetricsRef.current = {
          scrollHeight: container.scrollHeight,
          clientHeight: container.clientHeight,
        };
      }
    },
    []
  );

  const scheduleReadingRestore = useCallback(
    (anchor: ScrollAnchor, withStabilizer: boolean) => {
      cancelReadingRestore();
      const container = readingRef.current;
      if (!container) return;
      const displayLine = anchorDisplayLine(anchor);
      if (lastEmittedVisibleLineRef.current !== displayLine) {
        lastEmittedVisibleLineRef.current = displayLine;
        onVisibleLineChangeRef.current?.(displayLine);
      }
      readingRestoreRafRef.current = requestAnimationFrame(() => {
        readingRestoreRafRef.current = null;
        const activeContainer = readingRef.current;
        if (!activeContainer || modeRef.current !== 'reading') return;
        applyReadingAnchorNow(activeContainer, anchor);
        readingSyncedVersionRef.current = anchor.version;

        if (!withStabilizer || typeof ResizeObserver === 'undefined') {
          return;
        }
        const readingBody =
          activeContainer.querySelector<HTMLElement>('.dme-reading-body');
        if (!readingBody) return;

        let observer: ResizeObserver | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const disconnect = () => {
          observer?.disconnect();
          observer = null;
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          activeContainer.removeEventListener('wheel', disconnect);
          activeContainer.removeEventListener('pointerdown', disconnect);
          activeContainer.removeEventListener('touchstart', disconnect);
          activeContainer.removeEventListener('keydown', disconnect);
          if (stopReadingStabilizerRef.current === disconnect) {
            stopReadingStabilizerRef.current = null;
          }
        };
        stopReadingStabilizerRef.current = disconnect;

        observer = new ResizeObserver(() => {
          const cur = readingRef.current;
          if (!cur || modeRef.current !== 'reading') {
            disconnect();
            return;
          }
          applyReadingAnchorNow(cur, anchor);
        });
        observer.observe(readingBody);
        activeContainer.addEventListener('wheel', disconnect, {
          passive: true,
        });
        activeContainer.addEventListener('pointerdown', disconnect, {
          passive: true,
        });
        activeContainer.addEventListener('touchstart', disconnect, {
          passive: true,
        });
        activeContainer.addEventListener('keydown', disconnect);
        timer = setTimeout(disconnect, LAYOUT_STABILIZE_MS);
      });
    },
    [applyReadingAnchorNow, cancelReadingRestore]
  );

  const scrollToLineImpl = useCallback(
    (lineNumber: number) => {
      const safeLine = Math.max(1, Math.floor(lineNumber || 1));
      const nextVersion = anchorVersionRef.current + 1;
      anchorVersionRef.current = nextVersion;

      if (modeRef.current === 'live') {
        cancelLiveRestore();
        const view = viewRef.current;
        if (!view) {
          sharedAnchorRef.current = {
            exactLine: safeLine,
            edge: safeLine === 1 ? 'top' : 'none',
            version: nextVersion,
            source: 'jump',
            scrollRatio: 0,
          };
          return;
        }
        const clamped = Math.min(safeLine, view.state.doc.lines);
        const line = view.state.doc.line(clamped);
        const scroller = getLiveScrollContainer(view, hostRef.current);
        const guard = liveGuardRef.current;
        guard.applying = true;
        try {
          view.dispatch({
            ...(view.state.readOnly
              ? {}
              : { selection: { anchor: line.from } }),
            effects: EditorView.scrollIntoView(line.from, {
              y: 'start',
              yMargin: 12,
            }),
          });
        } finally {
          guard.applying = false;
          armProgrammaticScrollGuard(
            guard,
            scroller.scrollTop,
            PROGRAMMATIC_SCROLL_GRACE_MS,
            true
          );
        }
        sharedAnchorRef.current = {
          exactLine: clamped,
          edge: clamped === 1 ? 'top' : 'none',
          version: nextVersion,
          source: 'jump',
          scrollRatio: 0,
        };
        liveSyncedVersionRef.current = nextVersion;
        liveLayoutDirtyRef.current = false;
        if (lastEmittedVisibleLineRef.current !== clamped) {
          lastEmittedVisibleLineRef.current = clamped;
          onVisibleLineChangeRef.current?.(clamped);
        }
        return;
      }

      cancelReadingRestore();
      const readingEl = readingRef.current;
      sharedAnchorRef.current = {
        exactLine: safeLine,
        edge: safeLine === 1 ? 'top' : 'none',
        version: nextVersion,
        source: 'jump',
        scrollRatio: 0,
      };
      readingSyncedVersionRef.current = nextVersion;
      if (readingEl) {
        const target = findReadingAnchorElement(readingEl, safeLine);
        const guard = readingGuardRef.current;
        guard.applying = true;
        try {
          if (target && typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else {
            const top = computeReadingRestoreScrollTop(
              readingEl,
              sharedAnchorRef.current
            );
            if (top !== null) readingEl.scrollTop = top;
          }
        } finally {
          guard.applying = false;
          armProgrammaticScrollGuard(
            guard,
            readingEl.scrollTop,
            SMOOTH_JUMP_GRACE_MS,
            true
          );
        }
      }
      if (lastEmittedVisibleLineRef.current !== safeLine) {
        lastEmittedVisibleLineRef.current = safeLine;
        onVisibleLineChangeRef.current?.(safeLine);
      }
    },
    [cancelLiveRestore, cancelReadingRestore]
  );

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
          if (!view) return anchorDisplayLine(sharedAnchorRef.current);
          return anchorDisplayLine(
            captureLiveScrollAnchor(
              view,
              hostRef.current,
              anchorVersionRef.current
            )
          );
        }
        const readingEl = readingRef.current;
        if (!readingEl) return anchorDisplayLine(sharedAnchorRef.current);
        return anchorDisplayLine(
          captureReadingScrollAnchor(readingEl, anchorVersionRef.current)
        );
      },
      requestMeasure(options?: RequestMeasureOptions) {
        viewRef.current?.requestMeasure();
        if (!options?.preserveScroll) return;
        const anchor = sharedAnchorRef.current;
        if (modeRef.current === 'live') {
          if (anchor && (anchor.version > 0 || anchor.edge === 'bottom')) {
            const view = viewRef.current;
            if (view) {
              const scroller = getLiveScrollContainer(view, hostRef.current);
              armProgrammaticScrollGuard(
                liveGuardRef.current,
                scroller.scrollTop,
                PROGRAMMATIC_SCROLL_GRACE_MS,
                true
              );
            }
            scheduleLiveRestore(anchor, false);
          }
        } else {
          liveLayoutDirtyRef.current = true;
          if (anchor && (anchor.version > 0 || anchor.edge === 'bottom')) {
            const readingEl = readingRef.current;
            if (readingEl) {
              armProgrammaticScrollGuard(
                readingGuardRef.current,
                readingEl.scrollTop,
                PROGRAMMATIC_SCROLL_GRACE_MS,
                true
              );
            }
            scheduleReadingRestore(anchor, false);
          }
        }
      },
    }),
    [scrollToLineImpl, scheduleLiveRestore, scheduleReadingRestore]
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
    if (!liveMounted) {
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
            stopLiveStabilizerRef.current?.();
            clearProgrammaticScrollGuard(liveGuardRef.current);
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
    const scheduleVisibleLineEmit = (lineNumber: number) => {
      if (!onVisibleLineChangeRef.current) return;
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      visibleLineTimer = setTimeout(() => {
        visibleLineTimer = null;
        if (disposed || modeRef.current !== 'live') return;
        const currentView = viewRef.current;
        const latestLine = currentView
          ? anchorDisplayLine(
              captureLiveScrollAnchor(
                currentView,
                host,
                anchorVersionRef.current
              )
            )
          : lineNumber;
        if (lastEmittedVisibleLineRef.current !== latestLine) {
          lastEmittedVisibleLineRef.current = latestLine;
          onVisibleLineChangeRef.current?.(latestLine);
        }
      }, VISIBLE_LINE_DEBOUNCE_MS);
    };

    const handleUserInputLive = () => {
      if (modeRef.current !== 'live') return;
      lastLiveUserInputAtRef.current = Date.now();
      stopLiveStabilizerRef.current?.();
      clearProgrammaticScrollGuard(liveGuardRef.current);
    };

    const handleScroll = () => {
      if (modeRef.current !== 'live') return;
      const scroller = getLiveScrollContainer(view, host);
      if (scroller.clientHeight <= 0) return;
      const prevMetrics = lastLiveMetricsRef.current;
      const currMetrics: ScrollMetricsSnapshot = {
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
      };
      lastLiveMetricsRef.current = currMetrics;
      if (shouldIgnoreGuardedScroll(liveGuardRef.current, scroller.scrollTop)) {
        return;
      }
      if (
        isLayoutShrinkClamp(
          prevMetrics,
          scroller,
          lastLiveUserInputAtRef.current
        )
      ) {
        return;
      }
      if (completionRef.current) refreshCompletion(view);
      const nextVersion = anchorVersionRef.current + 1;
      anchorVersionRef.current = nextVersion;
      const anchor = captureLiveScrollAnchor(view, host, nextVersion);
      sharedAnchorRef.current = anchor;
      liveSyncedVersionRef.current = nextVersion;
      liveLayoutDirtyRef.current = false;
      scheduleVisibleLineEmit(anchorDisplayLine(anchor));
    };
    host.addEventListener('scroll', handleScroll, { passive: true });
    view.scrollDOM.addEventListener('scroll', handleScroll, { passive: true });
    view.scrollDOM.addEventListener('wheel', handleUserInputLive, {
      passive: true,
    });
    view.scrollDOM.addEventListener('pointerdown', handleUserInputLive, {
      passive: true,
    });
    view.scrollDOM.addEventListener('touchstart', handleUserInputLive, {
      passive: true,
    });
    view.scrollDOM.addEventListener('keydown', handleUserInputLive);

    // If mounted after starting in reading mode and user already scrolled/jumped, sync immediately.
    if (
      modeRef.current === 'live' &&
      sharedAnchorRef.current &&
      liveSyncedVersionRef.current !== sharedAnchorRef.current.version
    ) {
      scheduleLiveRestore(sharedAnchorRef.current, true);
    }

    return () => {
      disposed = true;
      cancelLiveRestore();
      clearProgrammaticScrollGuard(liveGuardRef.current);
      if (contentMeasureRafId !== null) {
        cancelAnimationFrame(contentMeasureRafId);
      }
      contentResizeObserver?.disconnect();
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      clearCompositionTimers();
      host.removeEventListener('scroll', handleScroll);
      view.scrollDOM.removeEventListener('scroll', handleScroll);
      view.scrollDOM.removeEventListener('wheel', handleUserInputLive);
      view.scrollDOM.removeEventListener('pointerdown', handleUserInputLive);
      view.scrollDOM.removeEventListener('touchstart', handleUserInputLive);
      view.scrollDOM.removeEventListener('keydown', handleUserInputLive);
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
    liveMounted,
    applyCompletion,
    acceptCompletionItem,
    refreshCompletion,
    applyExternalSync,
    handleWikilinkClick,
    cancelLiveRestore,
    scheduleLiveRestore,
  ]);

  // Keep hidden live layer inert & non-focused in reading mode; sync scroll on reading -> live only when needed.
  useEffect(() => {
    const layer = editorLayerRef.current as
      | (HTMLDivElement & { inert?: boolean })
      | null;
    if (layer) {
      layer.inert = mode === 'reading';
    }
    if (mode === 'reading') {
      cancelLiveRestore();
      if (viewRef.current?.hasFocus) {
        viewRef.current.contentDOM.blur();
      }
      if (completionRef.current) {
        applyCompletion(null);
      }
      return;
    }

    const view = viewRef.current;
    if (!view) return;
    view.requestMeasure();
    const anchor = sharedAnchorRef.current;
    if (
      anchor &&
      (liveSyncedVersionRef.current !== anchor.version ||
        liveLayoutDirtyRef.current)
    ) {
      scheduleLiveRestore(anchor, true);
    } else if (anchor) {
      const displayLine = anchorDisplayLine(anchor);
      if (lastEmittedVisibleLineRef.current !== displayLine) {
        lastEmittedVisibleLineRef.current = displayLine;
        onVisibleLineChangeRef.current?.(displayLine);
      }
    }
  }, [
    mode,
    liveMounted,
    applyCompletion,
    cancelLiveRestore,
    scheduleLiveRestore,
  ]);

  // Preserve reading/editing scroll anchor across viewport resizes (maximize/restore, window resize, TOC toggle).
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || typeof ResizeObserver === 'undefined') return;
    const rect = shell.getBoundingClientRect();
    lastShellSizeRef.current = { width: rect.width, height: rect.height };

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width <= 0 || height <= 0) {
        shellWasHiddenRef.current = true;
        return;
      }
      const recoveredFromHidden = shellWasHiddenRef.current;
      shellWasHiddenRef.current = false;
      const prev = lastShellSizeRef.current;
      lastShellSizeRef.current = { width, height };
      if (!recoveredFromHidden && (prev.width <= 0 || prev.height <= 0)) {
        return;
      }
      if (
        !recoveredFromHidden &&
        Math.abs(width - prev.width) <= 1 &&
        Math.abs(height - prev.height) <= 1
      ) {
        return;
      }

      const anchor = sharedAnchorRef.current;
      if (modeRef.current === 'live') {
        const view = viewRef.current;
        view?.requestMeasure();
        if (anchor && (anchor.version > 0 || anchor.edge === 'bottom')) {
          if (view) {
            const scroller = getLiveScrollContainer(view, hostRef.current);
            armProgrammaticScrollGuard(
              liveGuardRef.current,
              scroller.scrollTop,
              PROGRAMMATIC_SCROLL_GRACE_MS,
              true
            );
          }
          scheduleLiveRestore(anchor, false);
        }
      } else {
        liveLayoutDirtyRef.current = true;
        if (anchor && (anchor.version > 0 || anchor.edge === 'bottom')) {
          const readingEl = readingRef.current;
          if (readingEl) {
            armProgrammaticScrollGuard(
              readingGuardRef.current,
              readingEl.scrollTop,
              PROGRAMMATIC_SCROLL_GRACE_MS,
              true
            );
          }
          scheduleReadingRestore(anchor, false);
        }
      }
    });
    observer.observe(shell);
    return () => observer.disconnect();
  }, [scheduleLiveRestore, scheduleReadingRestore]);

  // Sync external value changes into kept-alive EditorView (even while hidden in reading mode)
  useEffect(() => {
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
  }, [value, liveMounted, applyExternalSync]);

  // Dynamically reconfigure readOnly
  useEffect(() => {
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
  }, [readOnly, liveMounted, applyCompletion]);

  // Dynamically reconfigure placeholder and refresh labels/SVG/titles decorations
  useEffect(() => {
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
    liveMounted,
    labelsSignature,
    allowSvgImages,
    noteTitlesSignature,
    resolveImageSrc,
    resolvedLabels.placeholder,
    refreshCompletion,
  ]);

  // Dynamically reconfigure code highlighting and refresh rich preview decorations on feature changes
  useEffect(() => {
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
  }, [featuresSignature, resolvedFeatures.codeHighlight, liveMounted]);

  // Dynamically reconfigure extraExtensions
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: extraExtensionsCompartmentRef.current.reconfigure(
        extraExtensions ?? []
      ),
    });
  }, [extraExtensions, liveMounted]);

  // Reading mode scroll position restore & visible-line tracking
  useEffect(() => {
    if (mode !== 'reading') return;
    const container = readingRef.current;
    if (!container) return;

    let disposed = false;
    let visibleLineTimer: ReturnType<typeof setTimeout> | null = null;

    const anchorToRestore = sharedAnchorRef.current;
    if (anchorToRestore) {
      scheduleReadingRestore(anchorToRestore, true);
    }

    const handleUserInputReading = () => {
      if (modeRef.current !== 'reading') return;
      lastReadingUserInputAtRef.current = Date.now();
      stopReadingStabilizerRef.current?.();
      clearProgrammaticScrollGuard(readingGuardRef.current);
    };

    const handleReadingScroll = () => {
      if (modeRef.current !== 'reading') return;
      if (container.clientHeight <= 0) return;
      const prevMetrics = lastReadingMetricsRef.current;
      const currMetrics: ScrollMetricsSnapshot = {
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
      };
      lastReadingMetricsRef.current = currMetrics;
      if (
        shouldIgnoreGuardedScroll(readingGuardRef.current, container.scrollTop)
      ) {
        return;
      }
      if (
        isLayoutShrinkClamp(
          prevMetrics,
          container,
          lastReadingUserInputAtRef.current
        )
      ) {
        return;
      }
      const nextVersion = anchorVersionRef.current + 1;
      anchorVersionRef.current = nextVersion;
      const anchor = captureReadingScrollAnchor(container, nextVersion);
      sharedAnchorRef.current = anchor;
      readingSyncedVersionRef.current = nextVersion;

      if (!onVisibleLineChangeRef.current) return;
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      visibleLineTimer = setTimeout(() => {
        visibleLineTimer = null;
        if (disposed || modeRef.current !== 'reading') return;
        const latestLine = anchorDisplayLine(
          captureReadingScrollAnchor(container, anchorVersionRef.current)
        );
        if (lastEmittedVisibleLineRef.current !== latestLine) {
          lastEmittedVisibleLineRef.current = latestLine;
          onVisibleLineChangeRef.current?.(latestLine);
        }
      }, VISIBLE_LINE_DEBOUNCE_MS);
    };

    container.addEventListener('scroll', handleReadingScroll, {
      passive: true,
    });
    container.addEventListener('wheel', handleUserInputReading, {
      passive: true,
    });
    container.addEventListener('pointerdown', handleUserInputReading, {
      passive: true,
    });
    container.addEventListener('touchstart', handleUserInputReading, {
      passive: true,
    });
    container.addEventListener('keydown', handleUserInputReading);

    return () => {
      disposed = true;
      cancelReadingRestore();
      clearProgrammaticScrollGuard(readingGuardRef.current);
      if (visibleLineTimer !== null) clearTimeout(visibleLineTimer);
      container.removeEventListener('scroll', handleReadingScroll);
      container.removeEventListener('wheel', handleUserInputReading);
      container.removeEventListener('pointerdown', handleUserInputReading);
      container.removeEventListener('touchstart', handleUserInputReading);
      container.removeEventListener('keydown', handleUserInputReading);
    };
  }, [mode, cancelReadingRestore, scheduleReadingRestore]);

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

  const shellClassName = className
    ? `dme-root dme-shell ${className}`
    : 'dme-root dme-shell';
  const isReading = mode === 'reading';

  return (
    <div
      ref={shellRef}
      className={shellClassName}
      data-mode={mode}
      data-focused={!isReading && editorFocused ? 'true' : 'false'}
      data-readonly={readOnly ? 'true' : 'false'}
    >
      {liveMounted ? (
        <div
          ref={editorLayerRef}
          className={isReading ? 'dme-editor is-hidden' : 'dme-editor'}
          data-focused={!isReading && editorFocused ? 'true' : 'false'}
          data-readonly={readOnly ? 'true' : 'false'}
          data-hidden={isReading ? 'true' : 'false'}
          aria-hidden={isReading ? true : undefined}
        >
          <div ref={hostRef} className="dme-editor-host" />
          {!isReading && showTodoFab && !readOnly ? (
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
          {!isReading && completion && !readOnly ? (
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
      ) : null}
      {isReading ? (
        <MarkdownReadingView
          ref={readingRef}
          value={value}
          allowSvgImages={allowSvgImages}
          labels={labels}
          features={features}
          noteTitles={noteTitles}
          onOpenLink={onOpenLink}
          onOpenWikilink={handleWikilinkClick}
          resolveImageSrc={resolveImageSrc}
          onToggleTask={
            !readOnly && onChange ? handleReadingToggleTask : undefined
          }
        />
      ) : null}
    </div>
  );
});
