import type { EditorView } from '@codemirror/view';

export type ScrollEdge = 'top' | 'bottom' | 'none';

export interface ScrollAnchor {
  /** Exact 1-based floating-point source line at the top of the viewport. */
  exactLine: number;
  /** Explicit top/bottom boundary lock so height differences between modes never ratchet. */
  edge: ScrollEdge;
  /** Monotonic version incremented ONLY on real user scroll or explicit navigation. */
  version: number;
  /** Origin of this anchor. */
  source: 'live' | 'reading' | 'jump';
  /** Fallback 0..1 scroll ratio when DOM rects are unavailable (e.g. JSDOM). */
  scrollRatio: number;
}

export interface ReadingAnchorEntry {
  el: HTMLElement;
  startLine: number;
  endLine: number;
}

const TOP_EDGE_TOLERANCE_PX = 2;
const BOTTOM_EDGE_TOLERANCE_PX = 4;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function detectScrollEdge(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number
): ScrollEdge {
  const safeTop = Math.max(0, scrollTop);
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (safeTop <= TOP_EDGE_TOLERANCE_PX) {
    return 'top';
  }
  if (maxScroll > 0 && maxScroll - safeTop <= BOTTOM_EDGE_TOLERANCE_PX) {
    return 'bottom';
  }
  return 'none';
}

export function getLiveScrollContainer(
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

export function getElementPaddingTop(el: HTMLElement): number {
  if (typeof getComputedStyle !== 'function') return 0;
  const parsed = Number.parseFloat(getComputedStyle(el).paddingTop || '0');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Collects leaf-most, strictly monotonic `[data-source-line]` elements inside a
 * Reading Mode container, skipping out-of-order regions such as `.dme-footnotes`.
 */
export function collectReadingAnchorEntries(
  container: HTMLElement
): ReadingAnchorEntry[] {
  const rawNodes = Array.from(
    container.querySelectorAll<HTMLElement>('[data-source-line]')
  );
  if (rawNodes.length === 0) return [];

  // Keep leaf-most nodes (e.g. individual `<li>` and `<tr>` instead of their outer `<ul>` / `.dme-table-wrap`).
  const leafNodes: HTMLElement[] = [];
  for (let i = 0; i < rawNodes.length; i += 1) {
    const el = rawNodes[i]!;
    if (el.closest('.dme-footnotes')) continue;
    const next = rawNodes[i + 1];
    if (next && el.contains(next)) {
      continue;
    }
    leafNodes.push(el);
  }

  const entries: ReadingAnchorEntry[] = [];
  let maxSeenStart = 0;

  for (const el of leafNodes) {
    const startLine = Number.parseInt(el.dataset.sourceLine ?? '', 10);
    if (!Number.isFinite(startLine) || startLine < 1) continue;
    // Enforce monotonic ordering so relocated blocks never pull the anchor backwards.
    if (startLine < maxSeenStart) continue;
    const parsedEnd = Number.parseInt(el.dataset.sourceLineEnd ?? '', 10);
    const endLine =
      Number.isFinite(parsedEnd) && parsedEnd >= startLine
        ? parsedEnd
        : startLine;
    maxSeenStart = startLine;
    entries.push({ el, startLine, endLine });
  }

  return entries;
}

/**
 * Finds the best Reading Mode anchor element for a given 1-based source line.
 */
export function findReadingAnchorElement(
  container: HTMLElement,
  targetLine: number
): HTMLElement | null {
  const entries = collectReadingAnchorEntries(container);
  if (entries.length === 0) return null;

  let bestBefore: ReadingAnchorEntry | null = null;
  for (const entry of entries) {
    if (targetLine >= entry.startLine && targetLine <= entry.endLine) {
      return entry.el;
    }
    if (entry.endLine < targetLine) {
      bestBefore = entry;
    } else {
      return bestBefore?.el ?? entry.el;
    }
  }
  return bestBefore?.el ?? entries[entries.length - 1]?.el ?? null;
}

/**
 * Captures a symmetric `[startLine, endLine]` floating-point scroll anchor from Reading Mode.
 */
export function captureReadingScrollAnchor(
  container: HTMLElement,
  version: number
): ScrollAnchor {
  const scrollTop = Math.max(0, container.scrollTop);
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const scrollRatio = maxScroll > 0 ? Math.min(1, scrollTop / maxScroll) : 0;
  const edge = detectScrollEdge(
    scrollTop,
    container.scrollHeight,
    container.clientHeight
  );

  const entries = collectReadingAnchorEntries(container);
  if (entries.length === 0) {
    return {
      exactLine: 1,
      edge,
      version,
      source: 'reading',
      scrollRatio,
    };
  }

  const containerTop = container.getBoundingClientRect().top;
  let bestIdx = 0;
  let bestRect = entries[0]!.el.getBoundingClientRect();

  for (let i = 0; i < entries.length; i += 1) {
    const rect = entries[i]!.el.getBoundingClientRect();
    if (rect.top <= containerTop + 1) {
      bestIdx = i;
      bestRect = rect;
    } else {
      break;
    }
  }

  const best = entries[bestIdx]!;
  const spanLines = Math.max(1, best.endLine - best.startLine + 1);
  let exactLine = best.startLine;

  if (bestRect.height > 0 && bestRect.bottom >= containerTop) {
    const ratio = clamp01((containerTop - bestRect.top) / bestRect.height);
    exactLine = best.startLine + ratio * spanLines;
  } else if (bestRect.height > 0 && bestRect.bottom < containerTop) {
    const next = entries[bestIdx + 1];
    if (next && next.startLine > best.endLine) {
      const nextRect = next.el.getBoundingClientRect();
      const gapPx = Math.max(1, nextRect.top - bestRect.bottom);
      const gapRatio = clamp01((containerTop - bestRect.bottom) / gapPx);
      const gapLines = Math.max(1, next.startLine - best.endLine);
      exactLine = best.endLine + 1 + gapRatio * (gapLines - 1);
    } else {
      exactLine = best.endLine + 0.99;
    }
  }

  return {
    exactLine: Math.max(1, exactLine),
    edge,
    version,
    source: 'reading',
    scrollRatio,
  };
}

/**
 * Computes the target `scrollTop` in Reading Mode for a shared `ScrollAnchor`.
 */
export function computeReadingRestoreScrollTop(
  container: HTMLElement,
  anchor: ScrollAnchor
): number | null {
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  if (anchor.edge === 'top') {
    return 0;
  }
  if (anchor.edge === 'bottom') {
    return maxScroll > 0 ? container.scrollHeight : 0;
  }

  const entries = collectReadingAnchorEntries(container);
  if (entries.length === 0) {
    return maxScroll > 0 ? maxScroll * anchor.scrollRatio : 0;
  }

  const targetLine = Math.max(1, anchor.exactLine);
  const containerTop = container.getBoundingClientRect().top;

  // Locate either an entry containing targetLine or the surrounding bracket [prev, next].
  let prevIdx = -1;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (targetLine >= entry.startLine && targetLine < entry.endLine + 1) {
      const rect = entry.el.getBoundingClientRect();
      if (rect.height > 0 || rect.top !== containerTop || container.scrollTop > 0) {
        const spanLines = Math.max(1, entry.endLine - entry.startLine + 1);
        const ratio = clamp01((targetLine - entry.startLine) / spanLines);
        return Math.max(
          0,
          container.scrollTop + (rect.top - containerTop) + ratio * rect.height
        );
      }
      return maxScroll > 0 ? maxScroll * anchor.scrollRatio : null;
    }
    if (entry.endLine + 1 <= targetLine) {
      prevIdx = i;
    } else {
      // targetLine falls in the vertical gap between entries[prevIdx] and entry
      if (prevIdx >= 0) {
        const prev = entries[prevIdx]!;
        const prevRect = prev.el.getBoundingClientRect();
        const nextRect = entry.el.getBoundingClientRect();
        if (prevRect.height > 0 || nextRect.height > 0) {
          const gapLines = Math.max(1, entry.startLine - (prev.endLine + 1));
          const gapRatio = clamp01((targetLine - (prev.endLine + 1)) / gapLines);
          const gapPx = Math.max(0, nextRect.top - prevRect.bottom);
          return Math.max(
            0,
            container.scrollTop +
              (prevRect.bottom - containerTop) +
              gapRatio * gapPx
          );
        }
      } else {
        const rect = entry.el.getBoundingClientRect();
        if (rect.height > 0 || rect.top !== containerTop) {
          return Math.max(0, container.scrollTop + (rect.top - containerTop));
        }
      }
      return maxScroll > 0 ? maxScroll * anchor.scrollRatio : null;
    }
  }

  // Past the last entry
  const last = entries[entries.length - 1]!;
  const lastRect = last.el.getBoundingClientRect();
  if (lastRect.height > 0 || lastRect.top !== containerTop) {
    return Math.max(0, container.scrollTop + (lastRect.bottom - containerTop));
  }
  return maxScroll > 0 ? maxScroll * anchor.scrollRatio : null;
}

/**
 * Captures a symmetric `[startLine, endLine]` floating-point scroll anchor from Live Preview.
 * Multi-line block widgets (`Decoration.replace({ block: true })`) span `block.from..block.to`,
 * so interpolating across their full line range aligns directly with Reading Mode blocks.
 */
export function captureLiveScrollAnchor(
  view: EditorView,
  host: HTMLElement | null,
  version: number
): ScrollAnchor {
  const container = getLiveScrollContainer(view, host);
  const scrollTop = Math.max(0, container.scrollTop);
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const scrollRatio = maxScroll > 0 ? Math.min(1, scrollTop / maxScroll) : 0;
  const edge = detectScrollEdge(
    scrollTop,
    container.scrollHeight,
    container.clientHeight
  );

  let topHeight = scrollTop;
  const scrollerRect = container.getBoundingClientRect();
  if (scrollerRect.height > 0 && Number.isFinite(view.documentTop)) {
    topHeight = Math.max(0, scrollerRect.top - view.documentTop);
  }

  try {
    const doc = view.state.doc;
    const block = view.lineBlockAtHeight(topHeight);
    const startLine = doc.lineAt(Math.max(0, Math.min(block.from, doc.length))).number;
    const endLine = doc.lineAt(Math.max(0, Math.min(block.to, doc.length))).number;
    const spanLines = Math.max(1, endLine - startLine + 1);
    const ratio =
      block.height > 0 ? clamp01((topHeight - block.top) / block.height) : 0;
    const exactLine = startLine + ratio * spanLines;

    return {
      exactLine: Math.max(1, exactLine),
      edge,
      version,
      source: 'live',
      scrollRatio,
    };
  } catch {
    return {
      exactLine: 1,
      edge,
      version,
      source: 'live',
      scrollRatio,
    };
  }
}

/**
 * Computes the target `scrollTop` in Live Preview for a shared `ScrollAnchor`.
 */
export function computeLiveRestoreScrollTop(
  view: EditorView,
  host: HTMLElement | null,
  anchor: ScrollAnchor
): number | null {
  const scroller = getLiveScrollContainer(view, host);
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);

  if (anchor.edge === 'top') {
    return 0;
  }
  if (anchor.edge === 'bottom') {
    return maxScroll > 0 ? scroller.scrollHeight : 0;
  }

  const doc = view.state.doc;
  const clampedLine = Math.max(1, Math.min(Math.floor(anchor.exactLine), doc.lines));
  const line = doc.line(clampedLine);

  try {
    const block = view.lineBlockAt(line.from);
    if (block.height > 0 || block.top > 0) {
      const blockStartLine = doc.lineAt(
        Math.max(0, Math.min(block.from, doc.length))
      ).number;
      const blockEndLine = doc.lineAt(
        Math.max(0, Math.min(block.to, doc.length))
      ).number;
      const blockSpan = Math.max(1, blockEndLine - blockStartLine + 1);
      const ratio = clamp01((anchor.exactLine - blockStartLine) / blockSpan);
      const paddingTop =
        getElementPaddingTop(view.scrollDOM) +
        getElementPaddingTop(view.contentDOM) +
        (scroller === host && host ? getElementPaddingTop(host) : 0);
      return Math.max(0, block.top + ratio * block.height + paddingTop);
    }
  } catch {
    // Fall back to ratio below
  }

  return maxScroll > 0 && anchor.scrollRatio > 0
    ? maxScroll * anchor.scrollRatio
    : null;
}

export function anchorDisplayLine(anchor: ScrollAnchor | null): number {
  if (!anchor) return 1;
  return Math.max(1, Math.floor(anchor.exactLine));
}
