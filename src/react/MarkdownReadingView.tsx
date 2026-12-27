import { markdownLanguage } from '@codemirror/lang-markdown';
import type { Parser, SyntaxNode } from '@lezer/common';
import {
  forwardRef,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import {
  CALLOUT_ICON_PATHS,
  parseCalloutFromBlockquoteText,
  type CalloutType,
  type ParsedCalloutHeader,
} from '../core/callout';
import {
  getCachedLanguageParser,
  highlightCodeWithParser,
  loadLanguageParser,
} from '../core/codeHighlight';
import { stripObsidianCommentsPreservingLines } from '../core/comments';
import {
  parseFootnoteDefinitions,
  parseFootnoteRefsInLine,
  type FootnoteDefinition,
  type FootnoteRefMatch,
} from '../core/footnotes';
import {
  parseFrontmatterBlock,
  type FrontmatterProperty,
} from '../core/frontmatter';
import {
  isAllowedDirectImageSrc,
  isAllowedResolvedImageSrc,
  isSvgDataImageSrc,
  parseImagesInLine,
  type ImageMatch,
} from '../core/images';
import {
  formatImageErrorLabel,
  resolveEditorFeatures,
  resolveEditorLabels,
} from '../core/labels';
import {
  isSafeHttpUrl,
  parseHighlightsInLine,
  type HighlightMatch,
} from '../core/livePreview';
import {
  parseBlockMathInDoc,
  parseInlineMathInLine,
  renderKatexToElement,
  type InlineMathMatch,
} from '../core/math';
import { renderMermaidSvg, sanitizeSvgToElement } from '../core/mermaid';
import { parseTableDelimiterAlignments } from '../core/tableParser';
import type { EditorFeatures, EditorLabels } from '../core/types';
import {
  findDocumentAnchorLine,
  normalizeWikilinkTitle,
  parseWikilinksInLine,
  type WikilinkMatch,
} from '../core/wikilinks';

export interface MarkdownReadingViewProps {
  value: string;
  className?: string;
  allowSvgImages?: boolean;
  labels?: EditorLabels;
  features?: EditorFeatures;
  noteTitles?: string[];
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  resolveImageSrc?: (src: string) => Promise<string | null>;
  onToggleTask?: (taskIndex: number, nextChecked: boolean) => void;
}

interface ReadingImageProps {
  src: string;
  alt: string;
  width?: number;
  allowSvgImages: boolean;
  labels: Required<EditorLabels>;
  resolveImageSrc?: (src: string) => Promise<string | null>;
}

function ReadingImage({
  src,
  alt,
  width,
  allowSvgImages,
  labels,
  resolveImageSrc,
}: ReadingImageProps) {
  const [state, setState] = useState<{
    status: 'loading' | 'loaded' | 'error';
    url: string | null;
  }>(() => {
    const trimmed = src.trim();
    if (isSvgDataImageSrc(trimmed) && !allowSvgImages) {
      return { status: 'error', url: null };
    }
    if (!resolveImageSrc) {
      if (isAllowedDirectImageSrc(trimmed, allowSvgImages)) {
        return { status: 'loaded', url: trimmed };
      }
      return { status: 'error', url: null };
    }
    return { status: 'loading', url: null };
  });

  useEffect(() => {
    let cancelled = false;
    const trimmed = src.trim();

    if (isSvgDataImageSrc(trimmed) && !allowSvgImages) {
      setState({ status: 'error', url: null });
      return () => {
        cancelled = true;
      };
    }

    if (!resolveImageSrc) {
      if (isAllowedDirectImageSrc(trimmed, allowSvgImages)) {
        setState({ status: 'loaded', url: trimmed });
      } else {
        setState({ status: 'error', url: null });
      }
      return () => {
        cancelled = true;
      };
    }

    setState({ status: 'loading', url: null });
    let promise: Promise<string | null>;
    try {
      promise = Promise.resolve(resolveImageSrc(trimmed));
    } catch {
      setState({ status: 'error', url: null });
      return () => {
        cancelled = true;
      };
    }
    promise
      .then((resolved) => {
        if (cancelled) return;
        if (resolved && isAllowedResolvedImageSrc(resolved, allowSvgImages)) {
          setState({ status: 'loaded', url: resolved });
        } else {
          setState({ status: 'error', url: null });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ status: 'error', url: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [src, allowSvgImages, resolveImageSrc]);

  if (state.status === 'loading') {
    return (
      <span className="dme-image-wrap is-loading" data-image-src={src}>
        <span className="dme-image-placeholder">{labels.imageLoading}</span>
      </span>
    );
  }

  if (state.status === 'error' || !state.url) {
    return (
      <span className="dme-image-wrap is-error" data-image-src={src}>
        <span className="dme-image-error">
          {formatImageErrorLabel(labels.imageError, src)}
        </span>
      </span>
    );
  }

  return (
    <span className="dme-image-wrap is-loaded" data-image-src={src}>
      <img
        className="dme-image"
        src={state.url}
        alt={alt || src}
        draggable={false}
        style={
          width !== undefined && Number.isFinite(width) && width > 0
            ? { maxWidth: `min(100%, ${Math.round(width)}px)` }
            : undefined
        }
        onError={() => setState({ status: 'error', url: null })}
      />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Mermaid Reading Block (lazy Pele + DOMParser sanitizer, zero innerHTML)
// ---------------------------------------------------------------------------

interface ReadingMermaidBlockProps {
  source: string;
  labels: Required<EditorLabels>;
  sourceLine?: number;
  sourceLineEnd?: number;
}

function ReadingMermaidBlock({
  source,
  labels,
  sourceLine,
  sourceLineEnd,
}: ReadingMermaidBlockProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(
    'loading'
  );
  const [errorMessage, setErrorMessage] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setErrorMessage('');

    void renderMermaidSvg(source)
      .then((svgMarkup) => {
        if (cancelled) return;
        const svgEl = sanitizeSvgToElement(svgMarkup, document);
        if (!svgEl) {
          setStatus('error');
          setErrorMessage('');
          return;
        }
        if (containerRef.current) {
          containerRef.current.replaceChildren(svgEl);
        }
        setStatus('loaded');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setStatus('error');
        setErrorMessage(err instanceof Error ? err.message : '');
      });

    return () => {
      cancelled = true;
    };
  }, [source]);

  return (
    <div
      className={`dme-mermaid-block${
        status === 'error'
          ? ' is-error'
          : status === 'loaded'
            ? ' is-loaded'
            : ''
      }`}
      data-source-line={sourceLine}
      data-source-line-end={sourceLineEnd}
    >
      {status === 'loading' ? (
        <div className="dme-mermaid-loading">{labels.mermaidLoading}</div>
      ) : null}
      <div
        ref={containerRef}
        className="dme-mermaid-body"
        hidden={status !== 'loaded'}
      />
      {status === 'error' ? (
        <div className="dme-mermaid-error">
          <div className="dme-mermaid-error-title">
            {errorMessage
              ? `${labels.mermaidError}: ${errorMessage}`
              : labels.mermaidError}
          </div>
          <pre className="dme-mermaid-error-source">
            <code>{source}</code>
          </pre>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// KaTeX Reading Components (lazy KaTeX, zero dangerouslySetInnerHTML)
// ---------------------------------------------------------------------------

interface ReadingMathProps {
  tex: string;
  labels: Required<EditorLabels>;
  sourceLine?: number;
  sourceLineEnd?: number;
}

function ReadingInlineMath({ tex, labels }: ReadingMathProps) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(
    'loading'
  );

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    void renderKatexToElement(tex, false, document)
      .then((el) => {
        if (cancelled) return;
        hostRef.current?.replaceChildren(el);
        setStatus('loaded');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [tex]);

  return (
    <span
      className={`dme-math-inline${status === 'error' ? ' is-error' : ''}`}
      title={status === 'error' ? labels.mathError : undefined}
    >
      {status !== 'loaded' ? `$${tex}$` : null}
      <span ref={hostRef} hidden={status !== 'loaded'} />
    </span>
  );
}

function ReadingMathBlock({
  tex,
  labels,
  sourceLine,
  sourceLineEnd,
}: ReadingMathProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>(
    'loading'
  );

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    void renderKatexToElement(tex, true, document)
      .then((el) => {
        if (cancelled) return;
        hostRef.current?.replaceChildren(el);
        setStatus('loaded');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [tex]);

  return (
    <div
      className={`dme-math-block${status === 'error' ? ' is-error' : ''}`}
      data-source-line={sourceLine}
      data-source-line-end={sourceLineEnd}
    >
      {status === 'loading' ? (
        <code className="dme-math-fallback">{tex}</code>
      ) : null}
      {status === 'error' ? (
        <span className="dme-math-error">
          {labels.mathError}: {tex}
        </span>
      ) : null}
      <div ref={hostRef} hidden={status !== 'loaded'} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Code Block with Lazy Lezer Highlighting & Copy Button (zero innerHTML)
// ---------------------------------------------------------------------------

interface ReadingCodeBlockProps {
  code: string;
  language: string;
  labels: Required<EditorLabels>;
  enableHighlight: boolean;
  sourceLine?: number;
  sourceLineEnd?: number;
}

function ReadingCodeBlock({
  code,
  language,
  labels,
  enableHighlight,
  sourceLine,
  sourceLineEnd,
}: ReadingCodeBlockProps) {
  const [parser, setParser] = useState<Parser | null>(() => {
    if (!enableHighlight || !language) return null;
    return getCachedLanguageParser(language) ?? null;
  });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!enableHighlight || !language) {
      setParser(null);
      return;
    }
    const cached = getCachedLanguageParser(language);
    if (cached !== undefined) {
      setParser(cached);
      return;
    }
    let cancelled = false;
    void loadLanguageParser(language).then((loaded) => {
      if (!cancelled) {
        setParser(loaded);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [language, enableHighlight]);

  const tokens = useMemo(() => {
    if (!enableHighlight || !parser) return null;
    return highlightCodeWithParser(code, parser);
  }, [code, parser, enableHighlight]);

  const handleCopy = () => {
    const write = navigator.clipboard?.writeText;
    if (typeof write !== 'function') return;
    void Promise.resolve(write.call(navigator.clipboard, code))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };

  return (
    <div
      className="dme-code-block-wrap"
      data-source-line={sourceLine}
      data-source-line-end={sourceLineEnd}
    >
      <div className="dme-code-block-header">
        {language ? (
          <span className="dme-code-lang">{language}</span>
        ) : (
          <span className="dme-code-lang-spacer" />
        )}
        <button
          type="button"
          className={`dme-code-copy${copied ? ' is-copied' : ''}`}
          aria-label={copied ? labels.copiedCode : labels.copyCode}
          onClick={handleCopy}
        >
          {copied ? labels.copiedCode : labels.copyCode}
        </button>
      </div>
      <pre className="dme-code-block">
        <code data-language={language || undefined}>
          {tokens
            ? tokens.map((tok, idx) =>
                tok.className ? (
                  <span key={idx} className={tok.className}>
                    {tok.text}
                  </span>
                ) : (
                  <Fragment key={idx}>{tok.text}</Fragment>
                )
              )
            : code}
        </code>
      </pre>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Obsidian Callout Reading Component
// ---------------------------------------------------------------------------

interface ReadingCalloutProps {
  header: ParsedCalloutHeader;
  titleContent: ReactNode;
  bodyContent: ReactNode;
  labels: Required<EditorLabels>;
  sourceLine?: number;
  sourceLineEnd?: number;
}

function CalloutIconSvg({ type }: { type: CalloutType }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {CALLOUT_ICON_PATHS[type].map((d, idx) => (
        <path key={idx} d={d} />
      ))}
    </svg>
  );
}

function ReadingCallout({
  header,
  titleContent,
  bodyContent,
  labels,
  sourceLine,
  sourceLineEnd,
}: ReadingCalloutProps) {
  const collapsible = header.fold !== null;
  const [collapsed, setCollapsed] = useState(header.fold === '-');

  useEffect(() => {
    setCollapsed(header.fold === '-');
  }, [header.fold]);

  const headerInner = (
    <>
      <span className="dme-callout-icon">
        <CalloutIconSvg type={header.normalizedType} />
      </span>
      <span className="dme-callout-title">{titleContent}</span>
      {collapsible ? (
        <span className="dme-callout-fold" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path
              d="M3 4.5L6 7.5L9 4.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      ) : null}
    </>
  );

  return (
    <div
      className={`dme-callout dme-callout-${header.normalizedType}${
        collapsed ? ' is-collapsed' : ''
      }`}
      data-callout={header.normalizedType}
      data-source-line={sourceLine}
      data-source-line-end={sourceLineEnd}
    >
      {collapsible ? (
        <button
          type="button"
          className="dme-callout-header is-collapsible"
          aria-expanded={!collapsed}
          aria-label={`${labels.calloutToggleAria}: ${header.title}`}
          onClick={() => setCollapsed((prev) => !prev)}
        >
          {headerInner}
        </button>
      ) : (
        <div className="dme-callout-header">{headerInner}</div>
      )}
      {!collapsed && bodyContent ? (
        <div className="dme-callout-content">{bodyContent}</div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Frontmatter Card
// ---------------------------------------------------------------------------

interface ReadingFrontmatterCardProps {
  properties: FrontmatterProperty[];
  endLine?: number;
  labels: Required<EditorLabels>;
  onOpenWikilink?: (target: string) => void;
}

function renderFrontmatterStringWithWikilinks(
  text: string,
  onOpenWikilink?: (target: string) => void
): ReactNode {
  const matches = parseWikilinksInLine(text, 0);
  if (matches.length === 0) return text;

  const parts: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    if (!match) continue;
    if (match.from > cursor) {
      parts.push(text.slice(cursor, match.from));
    }
    const rawTarget =
      match.target === '' && match.heading ? `#${match.heading}` : match.target;
    parts.push(
      <button
        key={`fm-wl-${i}-${rawTarget}`}
        type="button"
        className="dme-frontmatter-wikilink"
        data-frontmatter-wikilink={rawTarget}
        onClick={() => onOpenWikilink?.(rawTarget)}
      >
        {match.displayText}
      </button>
    );
    cursor = match.to;
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

function ReadingFrontmatterCard({
  properties,
  endLine,
  labels,
  onOpenWikilink,
}: ReadingFrontmatterCardProps) {
  return (
    <section
      className="dme-frontmatter-card"
      aria-label={labels.frontmatterTitle}
      data-source-line={1}
      data-source-line-end={endLine}
    >
      <div className="dme-frontmatter-head">
        <span className="dme-frontmatter-title">{labels.frontmatterTitle}</span>
      </div>
      {properties.length === 0 ? (
        <div className="dme-frontmatter-empty">—</div>
      ) : (
        <div className="dme-frontmatter-rows">
          {properties.map((property, idx) => (
            <div key={`${property.key}-${idx}`} className="dme-frontmatter-row">
              <span className="dme-frontmatter-key">{property.key}</span>
              <span className="dme-frontmatter-value">
                {property.kind === 'list' ? (
                  property.items.length === 0 ? (
                    <span className="dme-frontmatter-muted">—</span>
                  ) : (
                    property.items.map((item, itemIdx) => (
                      <span
                        key={`${item}-${itemIdx}`}
                        className="dme-frontmatter-pill"
                      >
                        {item}
                      </span>
                    ))
                  )
                ) : property.kind === 'boolean' ? (
                  <span
                    className="dme-frontmatter-bool"
                    data-value={property.value === 'true' ? 'true' : 'false'}
                  >
                    <span className="dme-frontmatter-bool-box">
                      {property.value === 'true' ? '✓' : ''}
                    </span>
                    <span className="dme-frontmatter-bool-text">
                      {property.value === 'true' ? 'true' : 'false'}
                    </span>
                  </span>
                ) : property.kind === 'empty' ? (
                  <span className="dme-frontmatter-muted">—</span>
                ) : property.kind === 'complex' ? (
                  <span className="dme-frontmatter-complex">
                    {property.value || '…'}
                  </span>
                ) : !property.value ? (
                  <span className="dme-frontmatter-muted">—</span>
                ) : (
                  renderFrontmatterStringWithWikilinks(
                    property.value,
                    onOpenWikilink
                  )
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Line offset mapping & Footnote helpers
// ---------------------------------------------------------------------------

function buildLineStarts(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineNumber(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, lo);
}

function sanitizeDomIdSegment(id: string): string {
  return encodeURIComponent(id).replace(/[^a-zA-Z0-9_-]/g, '_');
}

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

function collectOrderedFootnotes(
  body: string,
  definitions: readonly FootnoteDefinition[]
): {
  defById: Map<string, FootnoteDefinition>;
  indexById: Map<string, number>;
  orderedDefs: FootnoteDefinition[];
} {
  const defById = new Map<string, FootnoteDefinition>();
  for (const def of definitions) {
    if (!defById.has(def.id)) {
      defById.set(def.id, def);
    }
  }

  const orderedDefs: FootnoteDefinition[] = [];
  const indexById = new Map<string, number>();

  if (defById.size === 0) {
    return { defById, indexById, orderedDefs };
  }

  const defRanges = definitions.map((d) => ({ from: d.from, to: d.to }));
  let offset = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  while (offset <= body.length) {
    const nl = body.indexOf('\n', offset);
    const end = nl === -1 ? body.length : nl;
    const lineText = body.slice(offset, end);

    if (inFence) {
      const closeRe = new RegExp(
        `^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`
      );
      if (closeRe.test(lineText)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
    } else {
      const fenceMatch = FENCE_OPEN_RE.exec(lineText);
      if (fenceMatch?.[1]) {
        inFence = true;
        fenceChar = fenceMatch[1][0] ?? '`';
        fenceLen = fenceMatch[1].length;
      } else if (!defRanges.some((r) => offset >= r.from && offset <= r.to)) {
        const refs = parseFootnoteRefsInLine(lineText, offset);
        for (const ref of refs) {
          if (defById.has(ref.id) && !indexById.has(ref.id)) {
            const def = defById.get(ref.id)!;
            orderedDefs.push(def);
            indexById.set(ref.id, orderedDefs.length);
          }
        }
      }
    }

    if (nl === -1) break;
    offset = nl + 1;
  }

  // Append any defined footnotes not explicitly referenced in the body
  for (const def of definitions) {
    if (!indexById.has(def.id)) {
      orderedDefs.push(def);
      indexById.set(def.id, orderedDefs.length);
    }
  }

  return { defById, indexById, orderedDefs };
}

interface RenderContext {
  source: string;
  fullMarkdown: string;
  lineStarts: readonly number[];
  lineOffset: number;
  attachSourceLines: boolean;
  labels: Required<EditorLabels>;
  features: Required<EditorFeatures>;
  allowSvgImages: boolean;
  existingTitles: ReadonlySet<string> | null;
  footnoteDefById: ReadonlyMap<string, FootnoteDefinition>;
  footnoteIndexById: ReadonlyMap<string, number>;
  footnoteDefRanges: readonly { from: number; to: number }[];
  onScrollToFootnote?: (id: string) => void;
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  resolveImageSrc?: (src: string) => Promise<string | null>;
  onToggleTask?: (taskIndex: number, nextChecked: boolean) => void;
  taskCounter: { current: number };
}

function getSourceLine(ctx: RenderContext, offset: number): number {
  return ctx.lineOffset + offsetToLineNumber(ctx.lineStarts, offset);
}

function getSourceLineEnd(
  ctx: RenderContext,
  from: number,
  to: number
): number {
  const start = getSourceLine(ctx, from);
  const endOffset = to > from ? to - 1 : from;
  return Math.max(start, getSourceLine(ctx, endOffset));
}

function getDirectChildren(node: SyntaxNode): SyntaxNode[] {
  const children: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    children.push(child);
  }
  return children;
}

function overlapsAny(
  from: number,
  to: number,
  ranges: readonly { from: number; to: number }[]
): boolean {
  return ranges.some((r) => from < r.to && to > r.from);
}

function isContainedIn(
  inner: { from: number; to: number },
  outer: { from: number; to: number }
): boolean {
  return (
    inner.from >= outer.from &&
    inner.to <= outer.to &&
    (inner.from > outer.from || inner.to < outer.to)
  );
}

function scanByLines<T>(
  source: string,
  from: number,
  to: number,
  scanner: (lineText: string, lineFrom: number) => T[]
): T[] {
  const results: T[] = [];
  let cursor = from;
  while (cursor < to) {
    const nl = source.indexOf('\n', cursor);
    const lineEnd = nl === -1 || nl > to ? to : nl;
    const lineText = source.slice(cursor, lineEnd);
    results.push(...scanner(lineText, cursor));
    if (nl === -1 || nl >= to) break;
    cursor = nl + 1;
  }
  return results;
}

type InlineToken =
  | { kind: 'node'; from: number; to: number; node: SyntaxNode }
  | { kind: 'image'; from: number; to: number; match: ImageMatch }
  | { kind: 'wikilink'; from: number; to: number; match: WikilinkMatch }
  | { kind: 'footnote'; from: number; to: number; match: FootnoteRefMatch }
  | { kind: 'highlight'; from: number; to: number; match: HighlightMatch }
  | { kind: 'math'; from: number; to: number; match: InlineMathMatch };

const MEANINGFUL_INLINE_NODES = new Set([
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

const ATOMIC_INLINE_NODES = new Set([
  'InlineCode',
  'HTMLTag',
  'Autolink',
  'URL',
  'HardBreak',
  'Escape',
]);

function isRealLinkNode(node: SyntaxNode): boolean {
  return node.name === 'Link' && node.getChild('URL') !== null;
}

function renderInlineRange(
  from: number,
  to: number,
  candidateNodes: SyntaxNode[],
  ctx: RenderContext,
  keyPrefix: string
): ReactNode[] {
  if (from >= to) return [];

  const lezerNodes = candidateNodes.filter((n) => {
    if (n.from < from || n.to > to) return false;
    if (!MEANINGFUL_INLINE_NODES.has(n.name)) return false;
    if (n.name === 'Link' && !isRealLinkNode(n)) return false;
    return true;
  });

  const atomicRanges: { from: number; to: number }[] = lezerNodes
    .filter((n) => ATOMIC_INLINE_NODES.has(n.name) || n.name === 'Link')
    .map((n) => ({ from: n.from, to: n.to }));

  const formatNodes = lezerNodes.filter(
    (n) =>
      n.name === 'StrongEmphasis' ||
      n.name === 'Emphasis' ||
      n.name === 'Strikethrough'
  );

  // 1. Scan images
  const imageMatches = scanByLines(
    ctx.source,
    from,
    to,
    parseImagesInLine
  ).filter((m) => !overlapsAny(m.from, m.to, atomicRanges));

  const protectedAfterImages = [
    ...atomicRanges,
    ...imageMatches.map((m) => ({ from: m.from, to: m.to })),
  ];

  // 2. Scan inline math (`$...$`)
  const mathMatches = ctx.features.math
    ? scanByLines(ctx.source, from, to, parseInlineMathInLine).filter(
        (m) => !overlapsAny(m.from, m.to, protectedAfterImages)
      )
    : [];

  const protectedAfterMath = [
    ...protectedAfterImages,
    ...mathMatches.map((m) => ({ from: m.from, to: m.to })),
  ];

  // 3. Scan wikilinks
  const wikilinkMatches = scanByLines(
    ctx.source,
    from,
    to,
    parseWikilinksInLine
  ).filter((m) => !overlapsAny(m.from, m.to, protectedAfterMath));

  const protectedAfterWikilinks = [
    ...protectedAfterMath,
    ...wikilinkMatches.map((m) => ({ from: m.from, to: m.to })),
  ];

  // 4. Scan inline footnote references (`[^id]`)
  const footnoteMatches = ctx.features.footnotes
    ? scanByLines(ctx.source, from, to, parseFootnoteRefsInLine).filter(
        (m) => !overlapsAny(m.from, m.to, protectedAfterWikilinks)
      )
    : [];

  const protectedAfterFootnotes = [
    ...protectedAfterWikilinks,
    ...footnoteMatches.map((m) => ({ from: m.from, to: m.to })),
  ];

  // 5. Scan highlights
  const highlightMatches = scanByLines(
    ctx.source,
    from,
    to,
    parseHighlightsInLine
  ).filter((m) => {
    if (overlapsAny(m.from, m.to, protectedAfterFootnotes)) return false;
    const crossesFormat = formatNodes.some(
      (n) =>
        (m.from < n.from && m.to > n.from && m.to < n.to) ||
        (m.from > n.from && m.from < n.to && m.to > n.to)
    );
    return !crossesFormat;
  });

  const allTokens: InlineToken[] = [
    ...lezerNodes.map((node) => ({
      kind: 'node' as const,
      from: node.from,
      to: node.to,
      node,
    })),
    ...imageMatches.map((match) => ({
      kind: 'image' as const,
      from: match.from,
      to: match.to,
      match,
    })),
    ...mathMatches.map((match) => ({
      kind: 'math' as const,
      from: match.from,
      to: match.to,
      match,
    })),
    ...wikilinkMatches.map((match) => ({
      kind: 'wikilink' as const,
      from: match.from,
      to: match.to,
      match,
    })),
    ...footnoteMatches.map((match) => ({
      kind: 'footnote' as const,
      from: match.from,
      to: match.to,
      match,
    })),
    ...highlightMatches.map((match) => ({
      kind: 'highlight' as const,
      from: match.from,
      to: match.to,
      match,
    })),
  ];

  const topTokens = allTokens
    .filter(
      (token) => !allTokens.some((other) => isContainedIn(token, other))
    )
    .sort((a, b) => a.from - b.from || b.to - a.to);

  const output: ReactNode[] = [];
  let cursor = from;

  for (let i = 0; i < topTokens.length; i += 1) {
    const token = topTokens[i];
    if (!token || token.from < cursor) continue;

    if (token.from > cursor) {
      output.push(ctx.source.slice(cursor, token.from));
    }

    const tokenKey = `${keyPrefix}-${i}-${token.from}`;

    if (token.kind === 'image') {
      output.push(
        <ReadingImage
          key={tokenKey}
          src={token.match.src}
          alt={token.match.alt}
          width={token.match.width}
          allowSvgImages={ctx.allowSvgImages}
          labels={ctx.labels}
          resolveImageSrc={ctx.resolveImageSrc}
        />
      );
      cursor = token.to;
      continue;
    }

    if (token.kind === 'math') {
      output.push(
        <ReadingInlineMath
          key={tokenKey}
          tex={token.match.tex}
          labels={ctx.labels}
        />
      );
      cursor = token.to;
      continue;
    }

    if (token.kind === 'wikilink') {
      const isSameDocAnchor =
        token.match.target === '' && token.match.heading.length > 0;
      const rawTarget = isSameDocAnchor
        ? `#${token.match.heading}`
        : token.match.target;
      const exists = isSameDocAnchor
        ? findDocumentAnchorLine(ctx.fullMarkdown, token.match.heading) !== null
        : ctx.existingTitles === null
          ? true
          : ctx.existingTitles.has(normalizeWikilinkTitle(token.match.target));
      output.push(
        <button
          key={tokenKey}
          type="button"
          className={`dme-wikilink${exists ? '' : ' dme-wikilink-missing'}`}
          data-wikilink={rawTarget}
          onClick={() => ctx.onOpenWikilink?.(rawTarget)}
        >
          {token.match.displayText}
        </button>
      );
      cursor = token.to;
      continue;
    }

    if (token.kind === 'footnote') {
      const id = token.match.id;
      const def = ctx.footnoteDefById.get(id);
      const num = ctx.footnoteIndexById.get(id);
      const label = num !== undefined ? String(num) : id;
      const preview = def ? def.content.replace(/\s+/g, ' ').trim() : undefined;
      const safeId = sanitizeDomIdSegment(id);
      output.push(
        <sup
          key={tokenKey}
          className="dme-footnote-ref"
          id={`dme-fnref-${safeId}`}
          data-footnote-ref={id}
        >
          <button
            type="button"
            className="dme-footnote-ref-btn"
            title={preview}
            onClick={() => ctx.onScrollToFootnote?.(id)}
          >
            [{label}]
          </button>
        </sup>
      );
      cursor = token.to;
      continue;
    }

    if (token.kind === 'highlight') {
      const innerNodes = lezerNodes.filter(
        (n) =>
          n.from >= token.match.contentFrom && n.to <= token.match.contentTo
      );
      output.push(
        <mark key={tokenKey} className="dme-highlight">
          {renderInlineRange(
            token.match.contentFrom,
            token.match.contentTo,
            innerNodes,
            ctx,
            tokenKey
          )}
        </mark>
      );
      cursor = token.to;
      continue;
    }

    const { node } = token;
    const name = node.name;

    if (name === 'InlineCode') {
      const marks = node.getChildren('CodeMark');
      const openMark = marks[0];
      const closeMark = marks[marks.length - 1];
      const codeFrom = openMark ? openMark.to : node.from;
      const codeTo =
        closeMark && closeMark !== openMark ? closeMark.from : node.to;
      const codeText = ctx.source.slice(codeFrom, Math.max(codeFrom, codeTo));
      output.push(
        <code key={tokenKey} className="dme-inline-code">
          {codeText}
        </code>
      );
    } else if (name === 'HTMLTag') {
      output.push(
        <Fragment key={tokenKey}>
          {ctx.source.slice(node.from, node.to)}
        </Fragment>
      );
    } else if (name === 'HardBreak') {
      output.push(<br key={tokenKey} />);
    } else if (name === 'Escape') {
      const raw = ctx.source.slice(node.from, node.to);
      output.push(
        <Fragment key={tokenKey}>
          {raw.length > 1 ? raw.slice(1) : raw}
        </Fragment>
      );
    } else if (name === 'Autolink' || name === 'URL') {
      const raw = ctx.source.slice(node.from, node.to);
      const url =
        name === 'Autolink' && raw.startsWith('<') && raw.endsWith('>')
          ? raw.slice(1, -1).trim()
          : raw.trim();
      if (isSafeHttpUrl(url)) {
        output.push(
          <a
            key={tokenKey}
            className="dme-link"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (ctx.onOpenLink) {
                event.preventDefault();
                ctx.onOpenLink(url);
              }
            }}
          >
            {url}
          </a>
        );
      } else {
        output.push(<Fragment key={tokenKey}>{raw}</Fragment>);
      }
    } else if (name === 'Link') {
      const marks = node.getChildren('LinkMark');
      const urlNode = node.getChild('URL');
      const openBracket = marks[0];
      const closeBracket = marks[1];
      const rawUrl = urlNode
        ? ctx.source.slice(urlNode.from, urlNode.to).trim()
        : '';
      const labelFrom = openBracket ? openBracket.to : node.from;
      const labelTo = closeBracket ? closeBracket.from : node.to;
      const labelChildren = getDirectChildren(node).filter(
        (c) => c.from >= labelFrom && c.to <= labelTo
      );
      const renderedLabel = renderInlineRange(
        labelFrom,
        labelTo,
        labelChildren,
        ctx,
        tokenKey
      );

      if (isSafeHttpUrl(rawUrl)) {
        output.push(
          <a
            key={tokenKey}
            className="dme-link"
            href={rawUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (ctx.onOpenLink) {
                event.preventDefault();
                ctx.onOpenLink(rawUrl);
              }
            }}
          >
            {renderedLabel}
          </a>
        );
      } else {
        output.push(
          <span key={tokenKey} className="dme-link-unsafe">
            {renderedLabel}
          </span>
        );
      }
    } else if (
      name === 'StrongEmphasis' ||
      name === 'Emphasis' ||
      name === 'Strikethrough'
    ) {
      const markName =
        name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
      const marks = node.getChildren(markName);
      const openMark = marks[0];
      const closeMark = marks[marks.length - 1];
      const innerFrom = openMark ? openMark.to : node.from;
      const innerTo =
        closeMark && closeMark !== openMark ? closeMark.from : node.to;
      const innerChildren = getDirectChildren(node).filter(
        (c) => c.name !== markName
      );
      const renderedInner = renderInlineRange(
        innerFrom,
        Math.max(innerFrom, innerTo),
        innerChildren,
        ctx,
        tokenKey
      );

      if (name === 'StrongEmphasis') {
        output.push(<strong key={tokenKey}>{renderedInner}</strong>);
      } else if (name === 'Emphasis') {
        output.push(<em key={tokenKey}>{renderedInner}</em>);
      } else {
        output.push(
          <del key={tokenKey} className="dme-strike">
            {renderedInner}
          </del>
        );
      }
    }

    cursor = token.to;
  }

  if (cursor < to) {
    output.push(ctx.source.slice(cursor, to));
  }

  return output;
}

function renderHeading(
  node: SyntaxNode,
  level: 1 | 2 | 3 | 4 | 5 | 6,
  ctx: RenderContext,
  key: string,
  sourceLine?: number,
  sourceLineEnd?: number
): ReactNode {
  const children = getDirectChildren(node);
  let contentFrom = node.from;
  let contentTo = node.to;

  if (node.name.startsWith('ATXHeading')) {
    const marks = node.getChildren('HeaderMark');
    const openMark = marks[0];
    if (openMark) {
      contentFrom = openMark.to;
      while (
        contentFrom < contentTo &&
        (ctx.source[contentFrom] === ' ' || ctx.source[contentFrom] === '\t')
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
          (ctx.source[contentTo - 1] === ' ' ||
            ctx.source[contentTo - 1] === '\t')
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
        (ctx.source[contentTo - 1] === '\n' ||
          ctx.source[contentTo - 1] === '\r')
      ) {
        contentTo -= 1;
      }
    }
  }

  const inlineChildren = children.filter(
    (c) => c.name !== 'HeaderMark' && c.from >= contentFrom && c.to <= contentTo
  );
  const content = renderInlineRange(
    contentFrom,
    contentTo,
    inlineChildren,
    ctx,
    key
  );
  const className = `dme-heading dme-h${level}`;

  switch (level) {
    case 1:
      return (
        <h1
          key={key}
          className={className}
          data-source-line={sourceLine}
          data-source-line-end={sourceLineEnd}
        >
          {content}
        </h1>
      );
    case 2:
      return (
        <h2
          key={key}
          className={className}
          data-source-line={sourceLine}
          data-source-line-end={sourceLineEnd}
        >
          {content}
        </h2>
      );
    case 3:
      return (
        <h3
          key={key}
          className={className}
          data-source-line={sourceLine}
          data-source-line-end={sourceLineEnd}
        >
          {content}
        </h3>
      );
    case 4:
      return (
        <h4
          key={key}
          className={className}
          data-source-line={sourceLine}
          data-source-line-end={sourceLineEnd}
        >
          {content}
        </h4>
      );
    case 5:
      return (
        <h5
          key={key}
          className={className}
          data-source-line={sourceLine}
          data-source-line-end={sourceLineEnd}
        >
          {content}
        </h5>
      );
    default:
      return (
        <h6
          key={key}
          className={className}
          data-source-line={sourceLine}
          data-source-line-end={sourceLineEnd}
        >
          {content}
        </h6>
      );
  }
}

function renderListItem(
  itemNode: SyntaxNode,
  ctx: RenderContext,
  key: string
): ReactNode {
  const itemSourceLine = ctx.attachSourceLines
    ? getSourceLine(ctx, itemNode.from)
    : undefined;
  const itemSourceLineEnd = ctx.attachSourceLines
    ? getSourceLineEnd(ctx, itemNode.from, itemNode.to)
    : undefined;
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
    const markerText = marker
      ? ctx.source.slice(marker.from, marker.to)
      : '[ ]';
    const checked = markerText.toLowerCase() === '[x]';
    const taskIndex = ctx.taskCounter.current;
    ctx.taskCounter.current += 1;

    let textFrom = marker ? marker.to : taskNode.from;
    const textTo = taskParentParagraph ? taskParentParagraph.to : taskNode.to;
    if (ctx.source[textFrom] === ' ' || ctx.source[textFrom] === '\t') {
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
        if (tc.name !== 'TaskMarker' && tc.from >= textFrom && tc.to <= textTo) {
          inlineNodes.push(tc);
        }
      }
    }

    const remainingBlocks = children.filter(
      (c) => c !== taskNode && c !== taskParentParagraph
    );

    const interactive = Boolean(ctx.onToggleTask);

    const nestedCtx: RenderContext = { ...ctx, attachSourceLines: false };
    return (
      <li
        key={key}
        className={`dme-task-item${checked ? ' is-done' : ''}`}
        data-task-index={taskIndex}
        data-source-line={itemSourceLine}
        data-source-line-end={itemSourceLineEnd}
      >
        <div className="dme-task-row">
          <input
            type="checkbox"
            className="dme-checkbox"
            checked={checked}
            disabled={!interactive}
            readOnly={!interactive}
            aria-label={
              checked ? ctx.labels.taskDoneAria : ctx.labels.taskTodoAria
            }
            onChange={() => ctx.onToggleTask?.(taskIndex, !checked)}
          />
          <span className={checked ? 'dme-task-done' : 'dme-task-text'}>
            {renderInlineRange(textFrom, textTo, inlineNodes, ctx, `${key}-t`)}
          </span>
        </div>
        {remainingBlocks.length > 0
          ? renderBlockList(remainingBlocks, nestedCtx, `${key}-sub`, false)
          : null}
      </li>
    );
  }

  if (children.length === 1 && children[0]?.name === 'Paragraph') {
    const p = children[0];
    return (
      <li
        key={key}
        className="dme-list-item"
        data-source-line={itemSourceLine}
        data-source-line-end={itemSourceLineEnd}
      >
        {renderInlineRange(p.from, p.to, getDirectChildren(p), ctx, `${key}-p`)}
      </li>
    );
  }

  const nestedCtx: RenderContext = { ...ctx, attachSourceLines: false };
  return (
    <li
      key={key}
      className="dme-list-item"
      data-source-line={itemSourceLine}
      data-source-line-end={itemSourceLineEnd}
    >
      {renderBlockList(children, nestedCtx, `${key}-b`, false)}
    </li>
  );
}

function renderTable(
  tableNode: SyntaxNode,
  ctx: RenderContext,
  key: string,
  sourceLine?: number,
  sourceLineEnd?: number
): ReactNode {
  const children = getDirectChildren(tableNode);
  const headerNode = children.find((c) => c.name === 'TableHeader');
  const delimiterNode = children.find((c) => c.name === 'TableDelimiter');
  const rowNodes = children.filter((c) => c.name === 'TableRow');

  const alignments = delimiterNode
    ? parseTableDelimiterAlignments(
        ctx.source.slice(delimiterNode.from, delimiterNode.to)
      )
    : [];

  const renderCells = (
    rowNode: SyntaxNode,
    cellTag: 'th' | 'td',
    rowKey: string
  ) => {
    const cells = rowNode.getChildren('TableCell');
    return cells.map((cell, idx) => {
      const content = renderInlineRange(
        cell.from,
        cell.to,
        getDirectChildren(cell),
        ctx,
        `${rowKey}-c${idx}`
      );
      const align = alignments[idx];
      const style = align ? { textAlign: align } : undefined;
      return cellTag === 'th' ? (
        <th key={`${rowKey}-c${idx}`} style={style}>
          {content}
        </th>
      ) : (
        <td key={`${rowKey}-c${idx}`} style={style}>
          {content}
        </td>
      );
    });
  };

  return (
    <div
      key={key}
      className="dme-table-wrap"
      data-source-line={sourceLine}
      data-source-line-end={sourceLineEnd}
    >
      <table className="dme-table">
        {headerNode ? (
          <thead>
            <tr
              data-source-line={
                ctx.attachSourceLines
                  ? getSourceLine(ctx, headerNode.from)
                  : undefined
              }
              data-source-line-end={
                ctx.attachSourceLines
                  ? getSourceLineEnd(ctx, headerNode.from, headerNode.to)
                  : undefined
              }
            >
              {renderCells(headerNode, 'th', `${key}-h`)}
            </tr>
          </thead>
        ) : null}
        {rowNodes.length > 0 ? (
          <tbody>
            {rowNodes.map((row, idx) => (
              <tr
                key={`${key}-r${idx}`}
                data-source-line={
                  ctx.attachSourceLines ? getSourceLine(ctx, row.from) : undefined
                }
                data-source-line-end={
                  ctx.attachSourceLines
                    ? getSourceLineEnd(ctx, row.from, row.to)
                    : undefined
                }
              >
                {renderCells(row, 'td', `${key}-r${idx}`)}
              </tr>
            ))}
          </tbody>
        ) : null}
      </table>
    </div>
  );
}

function extractBlockMathFromParagraph(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('$$') || !trimmed.endsWith('$$')) return null;
  if (trimmed.length <= 4) return null;
  const inner = trimmed.slice(2, -2).trim();
  return inner.length > 0 && !inner.includes('$$') ? inner : null;
}

function renderBlockNode(
  node: SyntaxNode,
  ctx: RenderContext,
  key: string,
  isTopLevel: boolean
): ReactNode {
  const name = node.name;
  const sourceLine =
    isTopLevel && ctx.attachSourceLines
      ? getSourceLine(ctx, node.from)
      : undefined;
  const sourceLineEnd =
    isTopLevel && ctx.attachSourceLines
      ? getSourceLineEnd(ctx, node.from, node.to)
      : undefined;

  if (name.startsWith('ATXHeading')) {
    const rawLevel = Number.parseInt(name.slice('ATXHeading'.length), 10);
    const level = Math.min(6, Math.max(1, rawLevel || 1)) as
      | 1
      | 2
      | 3
      | 4
      | 5
      | 6;
    return renderHeading(node, level, ctx, key, sourceLine, sourceLineEnd);
  }

  if (name === 'SetextHeading1')
    return renderHeading(node, 1, ctx, key, sourceLine, sourceLineEnd);
  if (name === 'SetextHeading2')
    return renderHeading(node, 2, ctx, key, sourceLine, sourceLineEnd);

  if (name === 'Paragraph') {
    if (ctx.features.math) {
      const raw = ctx.source.slice(node.from, node.to);
      const blockTex = extractBlockMathFromParagraph(raw);
      if (blockTex !== null) {
        return (
          <ReadingMathBlock
            key={key}
            tex={blockTex}
            labels={ctx.labels}
            sourceLine={sourceLine}
            sourceLineEnd={sourceLineEnd}
          />
        );
      }
    }
    return (
      <p
        key={key}
        className="dme-paragraph"
        data-source-line={sourceLine}
        data-source-line-end={sourceLineEnd}
      >
        {renderInlineRange(
          node.from,
          node.to,
          getDirectChildren(node),
          ctx,
          key
        )}
      </p>
    );
  }

  if (name === 'BulletList') {
    const items = node.getChildren('ListItem');
    const isTaskList = items.some(
      (item) =>
        item.getChild('Task') !== null ||
        item.getChild('Paragraph')?.getChild('Task') !== null
    );
    return (
      <ul
        key={key}
        className={isTaskList ? 'dme-list dme-task-list' : 'dme-list'}
        data-source-line={sourceLine}
        data-source-line-end={sourceLineEnd}
      >
        {items.map((item, idx) => renderListItem(item, ctx, `${key}-li${idx}`))}
      </ul>
    );
  }

  if (name === 'OrderedList') {
    const items = node.getChildren('ListItem');
    const firstMark = items[0]?.getChild('ListMark');
    const startNum = firstMark
      ? Number.parseInt(ctx.source.slice(firstMark.from, firstMark.to), 10)
      : 1;
    return (
      <ol
        key={key}
        className="dme-list dme-ordered-list"
        start={
          Number.isFinite(startNum) && startNum !== 1 ? startNum : undefined
        }
        data-source-line={sourceLine}
        data-source-line-end={sourceLineEnd}
      >
        {items.map((item, idx) => renderListItem(item, ctx, `${key}-li${idx}`))}
      </ol>
    );
  }

  if (name === 'Blockquote') {
    if (ctx.features.callouts) {
      const rawQuote = ctx.source.slice(node.from, node.to);
      const parsedCallout = parseCalloutFromBlockquoteText(rawQuote);
      if (parsedCallout) {
        const titleTree = markdownLanguage.parser.parse(
          parsedCallout.header.title
        );
        const titleCtx: RenderContext = {
          ...ctx,
          source: parsedCallout.header.title,
          lineStarts: buildLineStarts(parsedCallout.header.title),
          lineOffset: 0,
          attachSourceLines: false,
          footnoteDefRanges: [],
        };
        const titleFirst = titleTree.topNode.firstChild;
        const titleContent = renderInlineRange(
          0,
          parsedCallout.header.title.length,
          titleFirst ? getDirectChildren(titleFirst) : [],
          titleCtx,
          `${key}-ct`
        );

        let bodyContent: ReactNode = null;
        if (parsedCallout.bodyMarkdown) {
          const bodyTree = markdownLanguage.parser.parse(
            parsedCallout.bodyMarkdown
          );
          const bodyCtx: RenderContext = {
            ...ctx,
            source: parsedCallout.bodyMarkdown,
            lineStarts: buildLineStarts(parsedCallout.bodyMarkdown),
            lineOffset: 0,
            attachSourceLines: false,
            footnoteDefRanges: [],
          };
          bodyContent = renderBlockList(
            getDirectChildren(bodyTree.topNode),
            bodyCtx,
            `${key}-cb`,
            false
          );
        }

        return (
          <ReadingCallout
            key={key}
            header={parsedCallout.header}
            titleContent={titleContent}
            bodyContent={bodyContent}
            labels={ctx.labels}
            sourceLine={sourceLine}
            sourceLineEnd={sourceLineEnd}
          />
        );
      }
    }

    const innerBlocks = getDirectChildren(node).filter(
      (c) => c.name !== 'QuoteMark'
    );
    const quoteInnerCtx: RenderContext = { ...ctx, attachSourceLines: false };
    return (
      <blockquote
        key={key}
        className="dme-quote"
        data-source-line={sourceLine}
        data-source-line-end={sourceLineEnd}
      >
        {renderBlockList(innerBlocks, quoteInnerCtx, `${key}-q`, false)}
      </blockquote>
    );
  }

  if (name === 'HorizontalRule') {
    return (
      <hr
        key={key}
        className="dme-hr"
        aria-label={ctx.labels.hrAria}
        data-source-line={sourceLine}
        data-source-line-end={sourceLineEnd}
      />
    );
  }

  if (name === 'FencedCode') {
    const infoNode = node.getChild('CodeInfo');
    const textNode = node.getChild('CodeText');
    const lang = infoNode
      ? ctx.source.slice(infoNode.from, infoNode.to).trim()
      : '';
    const code = textNode
      ? ctx.source.slice(textNode.from, textNode.to)
      : '';

    if (ctx.features.mermaid && lang.toLowerCase() === 'mermaid') {
      return (
        <ReadingMermaidBlock
          key={key}
          source={code}
          labels={ctx.labels}
          sourceLine={sourceLine}
          sourceLineEnd={sourceLineEnd}
        />
      );
    }

    return (
      <ReadingCodeBlock
        key={key}
        code={code}
        language={lang}
        labels={ctx.labels}
        enableHighlight={ctx.features.codeHighlight}
        sourceLine={sourceLine}
        sourceLineEnd={sourceLineEnd}
      />
    );
  }

  if (name === 'CodeBlock') {
    const raw = ctx.source.slice(node.from, node.to);
    const dedented = raw
      .split('\n')
      .map((line) => line.replace(/^(?: {4}|\t)/, ''))
      .join('\n');
    return (
      <pre
        key={key}
        className="dme-code-block"
        data-source-line={sourceLine}
        data-source-line-end={sourceLineEnd}
      >
        <code>{dedented}</code>
      </pre>
    );
  }

  if (name === 'Table') {
    return renderTable(node, ctx, key, sourceLine, sourceLineEnd);
  }

  if (name === 'HTMLBlock') {
    const raw = ctx.source.slice(node.from, node.to);
    return (
      <pre
        key={key}
        className="dme-html-text"
        data-source-line={sourceLine}
        data-source-line-end={sourceLineEnd}
      >
        {raw}
      </pre>
    );
  }

  if (name === 'CommentBlock' || name === 'LinkReference') {
    return null;
  }

  const fallback = ctx.source.slice(node.from, node.to).trim();
  if (!fallback) return null;
  return (
    <p
      key={key}
      className="dme-paragraph"
      data-source-line={sourceLine}
      data-source-line-end={sourceLineEnd}
    >
      {fallback}
    </p>
  );
}

function renderBlockList(
  nodes: SyntaxNode[],
  ctx: RenderContext,
  keyPrefix: string,
  isTopLevel: boolean
): ReactNode[] {
  const blockMathMatches =
    ctx.features.math && nodes.length > 0
      ? parseBlockMathInDoc(ctx.source, 0)
      : [];

  const output: ReactNode[] = [];
  const emittedMathIndices = new Set<number>();

  for (let idx = 0; idx < nodes.length; idx += 1) {
    const node = nodes[idx]!;

    // Skip raw footnote definition blocks in the body (they are rendered in the bottom Footnotes section)
    if (
      isTopLevel &&
      ctx.features.footnotes &&
      ctx.footnoteDefRanges.length > 0 &&
      overlapsAny(node.from, node.to, ctx.footnoteDefRanges)
    ) {
      // If a Paragraph precedes a footnote definition without a blank line, render only the prefix
      const overlappingDef = ctx.footnoteDefRanges.find(
        (r) => node.from < r.to && node.to > r.from
      );
      if (
        overlappingDef &&
        node.name === 'Paragraph' &&
        node.from < overlappingDef.from
      ) {
        const prefixText = ctx.source.slice(node.from, overlappingDef.from).trimEnd();
        if (prefixText.length > 0) {
          const trimTo = node.from + prefixText.length;
          const prefixNodes = getDirectChildren(node).filter(
            (c) => c.to <= trimTo
          );
          output.push(
            <p
              key={`${keyPrefix}-${idx}-${node.from}`}
              className="dme-paragraph"
              data-source-line={
                ctx.attachSourceLines ? getSourceLine(ctx, node.from) : undefined
              }
              data-source-line-end={
                ctx.attachSourceLines
                  ? getSourceLineEnd(ctx, node.from, trimTo)
                  : undefined
              }
            >
              {renderInlineRange(
                node.from,
                trimTo,
                prefixNodes,
                ctx,
                `${keyPrefix}-${idx}-${node.from}`
              )}
            </p>
          );
        }
      }
      continue;
    }

    if (blockMathMatches.length > 0) {
      const mathIdx = blockMathMatches.findIndex(
        (m) => node.from >= m.from && node.to <= m.to
      );
      if (mathIdx !== -1) {
        if (!emittedMathIndices.has(mathIdx)) {
          emittedMathIndices.add(mathIdx);
          const match = blockMathMatches[mathIdx]!;
          const sourceLine =
            isTopLevel && ctx.attachSourceLines
              ? getSourceLine(ctx, match.from)
              : undefined;
          const sourceLineEnd =
            isTopLevel && ctx.attachSourceLines
              ? getSourceLineEnd(ctx, match.from, match.to)
              : undefined;
          output.push(
            <ReadingMathBlock
              key={`${keyPrefix}-math-${mathIdx}-${match.from}`}
              tex={match.tex}
              labels={ctx.labels}
              sourceLine={sourceLine}
              sourceLineEnd={sourceLineEnd}
            />
          );
        }
        continue;
      }
    }

    output.push(
      renderBlockNode(node, ctx, `${keyPrefix}-${idx}-${node.from}`, isTopLevel)
    );
  }

  return output;
}

function renderFootnoteDefinitionInline(
  content: string,
  ctx: RenderContext,
  keyPrefix: string
): ReactNode {
  if (!content) return null;
  const subTree = markdownLanguage.parser.parse(content);
  const subCtx: RenderContext = {
    ...ctx,
    source: content,
    lineStarts: buildLineStarts(content),
    lineOffset: 0,
    attachSourceLines: false,
    footnoteDefRanges: [],
  };
  const blocks = getDirectChildren(subTree.topNode);
  if (blocks.length === 1 && blocks[0]?.name === 'Paragraph') {
    const p = blocks[0];
    return renderInlineRange(
      p.from,
      p.to,
      getDirectChildren(p),
      subCtx,
      keyPrefix
    );
  }
  return renderBlockList(blocks, subCtx, keyPrefix, false);
}

/**
 * XSS-safe pure React Markdown reading view powered by `@lezer/markdown`.
 * Never uses `dangerouslySetInnerHTML`; all HTMLTag/HTMLBlock nodes are rendered
 * as escaped plain text.
 */
export const MarkdownReadingView = forwardRef<
  HTMLElement,
  MarkdownReadingViewProps
>(function MarkdownReadingView(
  {
    value,
    className,
    allowSvgImages = false,
    labels,
    features,
    noteTitles,
    onOpenLink,
    onOpenWikilink,
    resolveImageSrc,
    onToggleTask,
  },
  forwardedRef
) {
  const localArticleRef = useRef<HTMLElement | null>(null);
  const setArticleRef = useCallback(
    (node: HTMLElement | null) => {
      localArticleRef.current = node;
      if (typeof forwardedRef === 'function') {
        forwardedRef(node);
      } else if (forwardedRef) {
        (forwardedRef as MutableRefObject<HTMLElement | null>).current = node;
      }
    },
    [forwardedRef]
  );

  const resolvedLabels = useMemo(() => resolveEditorLabels(labels), [labels]);
  const resolvedFeatures = useMemo(
    () => resolveEditorFeatures(features),
    [features]
  );

  const existingTitles = useMemo<ReadonlySet<string> | null>(() => {
    if (!noteTitles) return null;
    return new Set(
      noteTitles.map((title) => normalizeWikilinkTitle(title)).filter(Boolean)
    );
  }, [noteTitles]);

  const parsed = useMemo(() => {
    const normalized = value.replace(/\r\n?/g, '\n');
    const frontmatter = parseFrontmatterBlock(normalized);
    const bodyOffset = frontmatter
      ? frontmatter.to + (normalized[frontmatter.to] === '\n' ? 1 : 0)
      : 0;
    let lineOffset = 0;
    for (let i = 0; i < bodyOffset; i += 1) {
      if (normalized[i] === '\n') lineOffset += 1;
    }
    const frontmatterEndLine = frontmatter ? Math.max(1, lineOffset) : 0;
    const rawBody = normalized.slice(bodyOffset);
    const body = stripObsidianCommentsPreservingLines(rawBody, 0);
    const lineStarts = buildLineStarts(body);
    const tree = markdownLanguage.parser.parse(body);
    const footnoteDefs = parseFootnoteDefinitions(body, 0);
    const footnotes = collectOrderedFootnotes(body, footnoteDefs);
    const fullMarkdown = normalized.slice(0, bodyOffset) + body;
    return {
      frontmatter,
      frontmatterEndLine,
      body,
      fullMarkdown,
      lineStarts,
      lineOffset,
      tree,
      footnoteDefs,
      footnotes,
    };
  }, [value]);

  const scrollToFootnote = useCallback((id: string) => {
    const root = localArticleRef.current;
    if (!root) return;
    const safeId = sanitizeDomIdSegment(id);
    const target = root.querySelector<HTMLElement>(`#dme-fn-${safeId}`);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  const scrollToFootnoteRef = useCallback((id: string) => {
    const root = localArticleRef.current;
    if (!root) return;
    const safeId = sanitizeDomIdSegment(id);
    const target = root.querySelector<HTMLElement>(`#dme-fnref-${safeId}`);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  const ctx: RenderContext = {
    source: parsed.body,
    fullMarkdown: parsed.fullMarkdown,
    lineStarts: parsed.lineStarts,
    lineOffset: parsed.lineOffset,
    attachSourceLines: true,
    labels: resolvedLabels,
    features: resolvedFeatures,
    allowSvgImages,
    existingTitles,
    footnoteDefById: parsed.footnotes.defById,
    footnoteIndexById: parsed.footnotes.indexById,
    footnoteDefRanges: resolvedFeatures.footnotes
      ? parsed.footnoteDefs.map((d) => ({ from: d.from, to: d.to }))
      : [],
    onScrollToFootnote: scrollToFootnote,
    onOpenLink,
    onOpenWikilink,
    resolveImageSrc,
    onToggleTask,
    taskCounter: { current: 0 },
  };

  const blocks = renderBlockList(
    getDirectChildren(parsed.tree.topNode),
    ctx,
    'blk',
    true
  );

  const rootClassName = className
    ? `dme-root dme-reading ${className}`
    : 'dme-root dme-reading';

  return (
    <article ref={setArticleRef} className={rootClassName}>
      {parsed.frontmatter ? (
        <ReadingFrontmatterCard
          properties={parsed.frontmatter.properties}
          endLine={parsed.frontmatterEndLine}
          labels={resolvedLabels}
          onOpenWikilink={onOpenWikilink}
        />
      ) : null}
      <div className="dme-reading-body">
        {blocks}
        {resolvedFeatures.footnotes && parsed.footnotes.orderedDefs.length > 0 ? (
          <section
            className="dme-footnotes"
            aria-label={resolvedLabels.footnotesTitle}
          >
            <hr className="dme-footnotes-sep" />
            <ol className="dme-footnotes-list">
              {parsed.footnotes.orderedDefs.map((def, idx) => {
                const safeId = sanitizeDomIdSegment(def.id);
                const defSourceLine = parsed.lineOffset + def.lineNumber;
                return (
                  <li
                    key={`fn-${def.id}-${idx}`}
                    id={`dme-fn-${safeId}`}
                    className="dme-footnote-item"
                    data-footnote-id={def.id}
                    data-footnote-source-line={defSourceLine}
                  >
                    <span className="dme-footnote-content">
                      {renderFootnoteDefinitionInline(
                        def.content,
                        ctx,
                        `fn-body-${idx}`
                      )}
                    </span>
                    <button
                      type="button"
                      className="dme-footnote-backref"
                      aria-label={resolvedLabels.footnoteBackAria}
                      onClick={() => scrollToFootnoteRef(def.id)}
                    >
                      ↩
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        ) : null}
      </div>
    </article>
  );
});
