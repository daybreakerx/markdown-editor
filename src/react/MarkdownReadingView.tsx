import { markdownLanguage } from '@codemirror/lang-markdown';
import type { SyntaxNode } from '@lezer/common';
import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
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
import { formatImageErrorLabel, resolveEditorLabels } from '../core/labels';
import {
  isSafeHttpUrl,
  parseHighlightsInLine,
  type HighlightMatch,
} from '../core/livePreview';
import type { EditorLabels } from '../core/types';
import {
  normalizeWikilinkTitle,
  parseWikilinksInLine,
  type WikilinkMatch,
} from '../core/wikilinks';

export interface MarkdownReadingViewProps {
  value: string;
  className?: string;
  allowSvgImages?: boolean;
  labels?: EditorLabels;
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

interface ReadingFrontmatterCardProps {
  properties: FrontmatterProperty[];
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
    parts.push(
      <button
        key={`fm-wl-${i}-${match.target}`}
        type="button"
        className="dme-frontmatter-wikilink"
        data-frontmatter-wikilink={match.target}
        onClick={() => onOpenWikilink?.(match.target)}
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
  labels,
  onOpenWikilink,
}: ReadingFrontmatterCardProps) {
  return (
    <section className="dme-frontmatter-card" aria-label={labels.frontmatterTitle}>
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

interface RenderContext {
  source: string;
  labels: Required<EditorLabels>;
  allowSvgImages: boolean;
  existingTitles: ReadonlySet<string> | null;
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  resolveImageSrc?: (src: string) => Promise<string | null>;
  onToggleTask?: (taskIndex: number, nextChecked: boolean) => void;
  taskCounter: { current: number };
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
  | { kind: 'highlight'; from: number; to: number; match: HighlightMatch };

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

  // Keep only meaningful Lezer nodes inside [from, to)
  const lezerNodes = candidateNodes.filter((n) => {
    if (n.from < from || n.to > to) return false;
    if (!MEANINGFUL_INLINE_NODES.has(n.name)) return false;
    if (n.name === 'Link' && !isRealLinkNode(n)) return false;
    return true;
  });

  // Protected ranges where custom line scanners (images, wikilinks, highlights) must not match
  const atomicRanges: { from: number; to: number }[] = lezerNodes
    .filter((n) => ATOMIC_INLINE_NODES.has(n.name) || n.name === 'Link')
    .map((n) => ({ from: n.from, to: n.to }));

  const formatNodes = lezerNodes.filter(
    (n) =>
      n.name === 'StrongEmphasis' ||
      n.name === 'Emphasis' ||
      n.name === 'Strikethrough'
  );

  // 1. Scan images (both ![alt](src) and ![[src|width]])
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

  // 2. Scan wikilinks ([[target|alias]])
  const wikilinkMatches = scanByLines(
    ctx.source,
    from,
    to,
    parseWikilinksInLine
  ).filter((m) => !overlapsAny(m.from, m.to, protectedAfterImages));

  const protectedAfterWikilinks = [
    ...protectedAfterImages,
    ...wikilinkMatches.map((m) => ({ from: m.from, to: m.to })),
  ];

  // 3. Scan highlights (==text==)
  const highlightMatches = scanByLines(
    ctx.source,
    from,
    to,
    parseHighlightsInLine
  ).filter((m) => {
    if (overlapsAny(m.from, m.to, protectedAfterWikilinks)) return false;
    // Skip highlights that partially cross a formatting node boundary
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
    ...wikilinkMatches.map((match) => ({
      kind: 'wikilink' as const,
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

  // Keep only top-level tokens (not strictly contained inside another token)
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

    if (token.kind === 'wikilink') {
      const exists =
        ctx.existingTitles === null
          ? true
          : ctx.existingTitles.has(normalizeWikilinkTitle(token.match.target));
      output.push(
        <button
          key={tokenKey}
          type="button"
          className={`dme-wikilink${exists ? '' : ' dme-wikilink-missing'}`}
          data-wikilink={token.match.target}
          onClick={() => ctx.onOpenWikilink?.(token.match.target)}
        >
          {token.match.displayText}
        </button>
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

    // Lezer node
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
      // Strictly escape raw HTML tags as plain text (zero XSS)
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
  key: string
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
        <h1 key={key} className={className}>
          {content}
        </h1>
      );
    case 2:
      return (
        <h2 key={key} className={className}>
          {content}
        </h2>
      );
    case 3:
      return (
        <h3 key={key} className={className}>
          {content}
        </h3>
      );
    case 4:
      return (
        <h4 key={key} className={className}>
          {content}
        </h4>
      );
    case 5:
      return (
        <h5 key={key} className={className}>
          {content}
        </h5>
      );
    default:
      return (
        <h6 key={key} className={className}>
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
  const children = getDirectChildren(itemNode).filter(
    (c) => c.name !== 'ListMark'
  );

  // Detect GFM Task node (direct child or nested inside first Paragraph)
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

    return (
      <li
        key={key}
        className={`dme-task-item${checked ? ' is-done' : ''}`}
        data-task-index={taskIndex}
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
          ? renderBlockList(remainingBlocks, ctx, `${key}-sub`)
          : null}
      </li>
    );
  }

  // Regular list item: if single Paragraph, render inline content cleanly
  if (children.length === 1 && children[0]?.name === 'Paragraph') {
    const p = children[0];
    return (
      <li key={key} className="dme-list-item">
        {renderInlineRange(p.from, p.to, getDirectChildren(p), ctx, `${key}-p`)}
      </li>
    );
  }

  return (
    <li key={key} className="dme-list-item">
      {renderBlockList(children, ctx, `${key}-b`)}
    </li>
  );
}

function renderTable(
  tableNode: SyntaxNode,
  ctx: RenderContext,
  key: string
): ReactNode {
  const children = getDirectChildren(tableNode);
  const headerNode = children.find((c) => c.name === 'TableHeader');
  const rowNodes = children.filter((c) => c.name === 'TableRow');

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
      return cellTag === 'th' ? (
        <th key={`${rowKey}-c${idx}`}>{content}</th>
      ) : (
        <td key={`${rowKey}-c${idx}`}>{content}</td>
      );
    });
  };

  return (
    <div key={key} className="dme-table-wrap">
      <table className="dme-table">
        {headerNode ? (
          <thead>
            <tr>{renderCells(headerNode, 'th', `${key}-h`)}</tr>
          </thead>
        ) : null}
        {rowNodes.length > 0 ? (
          <tbody>
            {rowNodes.map((row, idx) => (
              <tr key={`${key}-r${idx}`}>
                {renderCells(row, 'td', `${key}-r${idx}`)}
              </tr>
            ))}
          </tbody>
        ) : null}
      </table>
    </div>
  );
}

function renderBlockNode(
  node: SyntaxNode,
  ctx: RenderContext,
  key: string
): ReactNode {
  const name = node.name;

  if (name.startsWith('ATXHeading')) {
    const rawLevel = Number.parseInt(name.slice('ATXHeading'.length), 10);
    const level = Math.min(6, Math.max(1, rawLevel || 1)) as
      | 1
      | 2
      | 3
      | 4
      | 5
      | 6;
    return renderHeading(node, level, ctx, key);
  }

  if (name === 'SetextHeading1') return renderHeading(node, 1, ctx, key);
  if (name === 'SetextHeading2') return renderHeading(node, 2, ctx, key);

  if (name === 'Paragraph') {
    return (
      <p key={key} className="dme-paragraph">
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
        start={Number.isFinite(startNum) && startNum !== 1 ? startNum : undefined}
      >
        {items.map((item, idx) => renderListItem(item, ctx, `${key}-li${idx}`))}
      </ol>
    );
  }

  if (name === 'Blockquote') {
    const innerBlocks = getDirectChildren(node).filter(
      (c) => c.name !== 'QuoteMark'
    );
    return (
      <blockquote key={key} className="dme-quote">
        {renderBlockList(innerBlocks, ctx, `${key}-q`)}
      </blockquote>
    );
  }

  if (name === 'HorizontalRule') {
    return (
      <hr key={key} className="dme-hr" aria-label={ctx.labels.hrAria} />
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
    return (
      <pre key={key} className="dme-code-block">
        <code data-language={lang || undefined}>{code}</code>
      </pre>
    );
  }

  if (name === 'CodeBlock') {
    const raw = ctx.source.slice(node.from, node.to);
    const dedented = raw
      .split('\n')
      .map((line) => line.replace(/^(?: {4}|\t)/, ''))
      .join('\n');
    return (
      <pre key={key} className="dme-code-block">
        <code>{dedented}</code>
      </pre>
    );
  }

  if (name === 'Table') {
    return renderTable(node, ctx, key);
  }

  if (name === 'HTMLBlock') {
    // Strictly escape raw HTML blocks as plain text (zero XSS)
    const raw = ctx.source.slice(node.from, node.to);
    return (
      <pre key={key} className="dme-html-text">
        {raw}
      </pre>
    );
  }

  if (name === 'CommentBlock' || name === 'LinkReference') {
    return null;
  }

  // Safe fallback: render unknown block text escaped
  const fallback = ctx.source.slice(node.from, node.to).trim();
  if (!fallback) return null;
  return (
    <p key={key} className="dme-paragraph">
      {fallback}
    </p>
  );
}

function renderBlockList(
  nodes: SyntaxNode[],
  ctx: RenderContext,
  keyPrefix: string
): ReactNode[] {
  return nodes.map((node, idx) =>
    renderBlockNode(node, ctx, `${keyPrefix}-${idx}-${node.from}`)
  );
}

/**
 * XSS-safe pure React Markdown reading view powered by `@lezer/markdown`.
 * Never uses `dangerouslySetInnerHTML`; all HTMLTag/HTMLBlock nodes are rendered
 * as escaped plain text.
 */
export function MarkdownReadingView({
  value,
  className,
  allowSvgImages = false,
  labels,
  noteTitles,
  onOpenLink,
  onOpenWikilink,
  resolveImageSrc,
  onToggleTask,
}: MarkdownReadingViewProps) {
  const resolvedLabels = useMemo(() => resolveEditorLabels(labels), [labels]);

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
    const body = normalized.slice(bodyOffset);
    const tree = markdownLanguage.parser.parse(body);
    return { frontmatter, body, tree };
  }, [value]);

  const ctx: RenderContext = {
    source: parsed.body,
    labels: resolvedLabels,
    allowSvgImages,
    existingTitles,
    onOpenLink,
    onOpenWikilink,
    resolveImageSrc,
    onToggleTask,
    taskCounter: { current: 0 },
  };

  const blocks = renderBlockList(
    getDirectChildren(parsed.tree.topNode),
    ctx,
    'blk'
  );

  const rootClassName = className
    ? `dme-root dme-reading ${className}`
    : 'dme-root dme-reading';

  return (
    <article className={rootClassName}>
      {parsed.frontmatter ? (
        <ReadingFrontmatterCard
          properties={parsed.frontmatter.properties}
          labels={resolvedLabels}
          onOpenWikilink={onOpenWikilink}
        />
      ) : null}
      <div className="dme-reading-body">{blocks}</div>
    </article>
  );
}
