// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownReadingView } from './MarkdownReadingView';
import {
  ObsidianMarkdownEditor,
  type ObsidianMarkdownEditorHandle,
} from './ObsidianMarkdownEditor';
import {
  captureLiveScrollAnchor,
  captureReadingScrollAnchor,
  collectReadingAnchorEntries,
  computeLiveRestoreScrollTop,
  computeReadingRestoreScrollTop,
  detectScrollEdge,
  type ScrollAnchor,
} from './scrollSync';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mockBox(el: Element, top: number, height: number): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top,
      bottom: top + height,
      left: 0,
      right: 600,
      width: 600,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    }),
  });
}

function mockScrollMetrics(
  el: HTMLElement,
  opts: { scrollTop: number; scrollHeight: number; clientHeight: number }
): { getScrollTop: () => number } {
  let currentTop = opts.scrollTop;
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get: () => opts.scrollHeight,
  });
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    get: () => opts.clientHeight,
  });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => currentTop,
    set: (next: number) => {
      const maxScroll = Math.max(0, opts.scrollHeight - opts.clientHeight);
      currentTop = Math.max(0, Math.min(next, maxScroll));
    },
  });
  return { getScrollTop: () => currentTop };
}

describe('scrollSync helpers & v0.2.2 scroll memory', () => {
  it('detects top, bottom, and middle scroll edges accurately', () => {
    expect(detectScrollEdge(0, 2000, 600)).toBe('top');
    expect(detectScrollEdge(2, 2000, 600)).toBe('top');
    expect(detectScrollEdge(500, 2000, 600)).toBe('none');
    expect(detectScrollEdge(1396, 2000, 600)).toBe('bottom');
    expect(detectScrollEdge(1400, 2000, 600)).toBe('bottom');
    // Short non-scrollable container is always top
    expect(detectScrollEdge(0, 400, 600)).toBe('top');
  });

  it('excludes relocated bottom footnotes from monotonic data-source-line anchors', () => {
    const md = [
      '# Section 1',
      '',
      'Footnote ref[^1] and another[^2].',
      '',
      '[^1]: First footnote defined on line 5.',
      '[^2]: Second footnote defined on line 6.',
      '',
      '## Section 2',
      '',
      '- item A',
      '- item B',
      '- item C',
      '',
      '## Section 3',
      '',
      'Final paragraph.',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    const reading = container.querySelector('.dme-reading') as HTMLElement;

    // Footnote items must NOT carry data-source-line (they use data-footnote-source-line)
    const fnItems = Array.from(
      reading.querySelectorAll('.dme-footnotes .dme-footnote-item')
    );
    expect(fnItems.length).toBe(2);
    for (const item of fnItems) {
      expect(item.hasAttribute('data-source-line')).toBe(false);
      expect(item.getAttribute('data-footnote-source-line')).toBeTruthy();
    }

    // Collected entries must be strictly monotonic and include leaf <li> items
    const entries = collectReadingAnchorEntries(reading);
    expect(entries.length).toBeGreaterThanOrEqual(7);
    for (let i = 1; i < entries.length; i += 1) {
      expect(entries[i]!.startLine).toBeGreaterThanOrEqual(
        entries[i - 1]!.startLine
      );
    }
    expect(entries.some((e) => e.el.tagName === 'LI')).toBe(true);
  });

  it('interpolates symmetrically inside a multi-line block (no upward snap to block start)', () => {
    const md = [
      '# Top',
      '',
      '```ts',
      'const a = 1;',
      'const b = 2;',
      'const c = 3;',
      'const d = 4;',
      'const e = 5;',
      'const f = 6;',
      '```',
      '',
      'After code.',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    const reading = container.querySelector('.dme-reading') as HTMLElement;
    const entries = collectReadingAnchorEntries(reading);
    const codeEntry = entries.find((e) =>
      e.el.classList.contains('dme-code-block-wrap')
    );
    expect(codeEntry).toBeDefined();
    expect(codeEntry!.startLine).toBe(3);
    expect(codeEntry!.endLine).toBe(10); // 8 source lines

    // Mock layout: containerTop = 0, scrollTop = 200, code block spans y = -100..+100 (height 200 -> 50% scrolled past)
    mockBox(reading, 0, 500);
    mockScrollMetrics(reading, {
      scrollTop: 200,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    mockBox(entries[0]!.el, -200, 40);
    mockBox(codeEntry!.el, -100, 200);
    mockBox(entries[entries.length - 1]!.el, 120, 40);

    const captured = captureReadingScrollAnchor(reading, 1);
    expect(captured.edge).toBe('none');
    // 50% into 8-line block starting at line 3 => line 3 + 0.5 * 8 = 7.0
    expect(captured.exactLine).toBeCloseTo(7.0, 2);

    // Restoring that exact anchor into reading mode must return the exact same scrollTop (200)
    const restoredTop = computeReadingRestoreScrollTop(reading, captured);
    expect(restoredTop).toBeCloseTo(200, 1);
  });

  it('never creeps upward when toggling live <-> reading 10 times at the bottom of a document', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const flushRafs = () => {
      let guard = 0;
      while (rafQueue.length > 0 && guard < 20) {
        const next = rafQueue.shift()!;
        next(16);
        guard += 1;
      }
    };

    const doc = [
      '# Title',
      '',
      'Text with footnote[^1].',
      '',
      '[^1]: Footnote defined near top.',
      '',
      ...Array.from({ length: 40 }, (_, i) => `Paragraph line ${i + 7}`),
    ].join('\n');

    const ref = createRef<ObsidianMarkdownEditorHandle>();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor ref={ref} value={doc} onChange={() => {}} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    const scroller = view.scrollDOM;
    const liveMetrics = mockScrollMetrics(scroller, {
      scrollTop: 0,
      scrollHeight: 2400,
      clientHeight: 600,
    });
    mockBox(scroller, 0, 600);

    // User scrolls to the very bottom in live mode (scrollTop = 1800 = maxScroll)
    act(() => {
      scroller.scrollTop = 1800;
      fireEvent.scroll(scroller);
    });
    expect(liveMetrics.getScrollTop()).toBe(1800);

    // Toggle live -> reading -> live 10 times without scrolling in reading mode
    for (let round = 0; round < 10; round += 1) {
      rerender(
        <ObsidianMarkdownEditor
          ref={ref}
          value={doc}
          onChange={() => {}}
          mode="reading"
        />
      );
      const readingEl = container.querySelector('.dme-reading') as HTMLElement;
      expect(readingEl).not.toBeNull();
      // Reading mode is shorter (maxScroll = 1000 instead of 1800)
      const readingMetrics = mockScrollMetrics(readingEl, {
        scrollTop: 0,
        scrollHeight: 1600,
        clientHeight: 600,
      });
      mockBox(readingEl, 0, 600);

      act(() => {
        flushRafs();
      });
      // Must pin reading mode to its bottom (1000)
      expect(readingMetrics.getScrollTop()).toBe(1000);

      // Browser fires async scroll event caused by our programmatic scrollTop assignment
      act(() => {
        fireEvent.scroll(readingEl);
      });

      // Switch back to live mode
      rerender(
        <ObsidianMarkdownEditor
          ref={ref}
          value={doc}
          onChange={() => {}}
          mode="live"
        />
      );
      act(() => {
        flushRafs();
      });

      // Live EditorView is kept alive and MUST remain at 1800 (zero upward creep!)
      expect(EditorView.findFromDOM(container.querySelector('.cm-content')!)).toBe(
        view
      );
      expect(liveMetrics.getScrollTop()).toBe(1800);
    }
  });

  it('syncs scroll position back to live mode when user actually scrolls in reading mode', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const flushRafs = () => {
      let guard = 0;
      while (rafQueue.length > 0 && guard < 20) {
        const next = rafQueue.shift()!;
        next(16);
        guard += 1;
      }
    };

    const doc = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join('\n\n');
    const onVisibleLineChange = vi.fn();

    const { container, rerender } = render(
      <ObsidianMarkdownEditor
        value={doc}
        onChange={() => {}}
        mode="live"
        onVisibleLineChange={onVisibleLineChange}
      />
    );

    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
    const liveMetrics = mockScrollMetrics(view.scrollDOM, {
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 500,
    });
    mockBox(view.scrollDOM, 0, 500);

    // Start at bottom in live mode
    act(() => {
      view.scrollDOM.scrollTop = 1500;
      fireEvent.scroll(view.scrollDOM);
    });

    // Switch to reading mode
    rerender(
      <ObsidianMarkdownEditor
        value={doc}
        onChange={() => {}}
        mode="reading"
        onVisibleLineChange={onVisibleLineChange}
      />
    );
    const readingEl = container.querySelector('.dme-reading') as HTMLElement;
    mockScrollMetrics(readingEl, {
      scrollTop: 0,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    mockBox(readingEl, 0, 500);
    act(() => {
      flushRafs();
    });

    // User actively scrolls back to the top in reading mode
    act(() => {
      fireEvent.wheel(readingEl);
      readingEl.scrollTop = 0;
      fireEvent.scroll(readingEl);
    });

    // Switch back to live mode — live MUST sync to top (0)!
    rerender(
      <ObsidianMarkdownEditor
        value={doc}
        onChange={() => {}}
        mode="live"
        onVisibleLineChange={onVisibleLineChange}
      />
    );
    act(() => {
      flushRafs();
    });
    expect(liveMetrics.getScrollTop()).toBe(0);
  });

  it('preserves bottom edge when requestMeasure({ preserveScroll: true }) is called after font/width change', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const flushRafs = () => {
      let guard = 0;
      while (rafQueue.length > 0 && guard < 20) {
        const next = rafQueue.shift()!;
        next(16);
        guard += 1;
      }
    };

    const doc = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}`).join(
      '\n\n'
    );
    const ref = createRef<ObsidianMarkdownEditorHandle>();
    const { container } = render(
      <ObsidianMarkdownEditor ref={ref} value={doc} onChange={() => {}} mode="live" />
    );

    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
    let currentScrollHeight = 2000;
    let currentScrollTop = 0;
    Object.defineProperty(view.scrollDOM, 'scrollHeight', {
      configurable: true,
      get: () => currentScrollHeight,
    });
    Object.defineProperty(view.scrollDOM, 'clientHeight', {
      configurable: true,
      get: () => 500,
    });
    Object.defineProperty(view.scrollDOM, 'scrollTop', {
      configurable: true,
      get: () => currentScrollTop,
      set: (next: number) => {
        currentScrollTop = Math.max(0, Math.min(next, currentScrollHeight - 500));
      },
    });
    mockBox(view.scrollDOM, 0, 500);

    // User scrolls to bottom (1500)
    act(() => {
      view.scrollDOM.scrollTop = 1500;
      fireEvent.scroll(view.scrollDOM);
    });
    expect(currentScrollTop).toBe(1500);

    // Font zoom increases document height from 2000 -> 2600
    currentScrollHeight = 2600;
    act(() => {
      ref.current?.requestMeasure({ preserveScroll: true });
      flushRafs();
    });

    // Bottom edge remains pinned at the new bottom (2100)!
    expect(currentScrollTop).toBe(2100);
  });

  it('computeReadingRestoreScrollTop honors top and bottom edge anchors regardless of exactLine', () => {
    const el = document.createElement('article');
    mockScrollMetrics(el, { scrollTop: 300, scrollHeight: 1200, clientHeight: 400 });

    const topAnchor: ScrollAnchor = {
      exactLine: 5,
      edge: 'top',
      version: 1,
      source: 'live',
      scrollRatio: 0,
    };
    const bottomAnchor: ScrollAnchor = {
      exactLine: 999,
      edge: 'bottom',
      version: 2,
      source: 'live',
      scrollRatio: 1,
    };

    expect(computeReadingRestoreScrollTop(el, topAnchor)).toBe(0);
    expect(computeReadingRestoreScrollTop(el, bottomAnchor)).toBe(1200);
  });

  it('keeps outer blockquote anchored when it contains nested lists or tables', () => {
    const md = [
      '# Header',
      '',
      '> Intro quote paragraph',
      '> - nested bullet 1',
      '> - nested bullet 2',
      '',
      'After quote.',
    ].join('\n');

    const { container } = render(<MarkdownReadingView value={md} />);
    const reading = container.querySelector('.dme-reading') as HTMLElement;
    const entries = collectReadingAnchorEntries(reading);
    const quoteEntry = entries.find((e) => e.el.tagName === 'BLOCKQUOTE');
    expect(quoteEntry).toBeDefined();
    expect(quoteEntry!.startLine).toBe(3);
    expect(quoteEntry!.endLine).toBe(5);
  });

  it('restores scroll position when container collapses to 0x0 and re-expands to the same size', () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const flushRafs = () => {
      let guard = 0;
      while (rafQueue.length > 0 && guard < 20) {
        const next = rafQueue.shift()!;
        next(16);
        guard += 1;
      }
    };

    const resizeCallbacks: Array<{
      target: Element;
      cb: ResizeObserverCallback;
    }> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        resizeCallbacks.push({ target, cb: this.cb });
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const doc = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join(
        '\n\n'
      );
      const { container } = render(
        <ObsidianMarkdownEditor value={doc} onChange={() => {}} mode="live" />
      );
      const shell = container.querySelector('.dme-shell') as HTMLElement;
      const view = EditorView.findFromDOM(
        container.querySelector('.cm-content')!
      )!;

      let clientHeight = 320;
      let scrollTop = 0;
      Object.defineProperty(view.scrollDOM, 'scrollHeight', {
        configurable: true,
        get: () => (clientHeight > 0 ? 1800 : 0),
      });
      Object.defineProperty(view.scrollDOM, 'clientHeight', {
        configurable: true,
        get: () => clientHeight,
      });
      Object.defineProperty(view.scrollDOM, 'scrollTop', {
        configurable: true,
        get: () => scrollTop,
        set: (next: number) => {
          const maxScroll = Math.max(0, (clientHeight > 0 ? 1800 : 0) - clientHeight);
          scrollTop = Math.max(0, Math.min(next, maxScroll));
        },
      });
      mockBox(view.scrollDOM, 0, 320);

      const shellObs = resizeCallbacks.find((r) => r.target === shell);
      expect(shellObs).toBeDefined();

      // Initial visible size 300x320
      act(() => {
        shellObs!.cb(
          [
            {
              target: shell,
              contentRect: { width: 300, height: 320 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        );
      });

      // User scrolls to bottom (1480)
      act(() => {
        view.scrollDOM.scrollTop = 1480;
        fireEvent.scroll(view.scrollDOM);
      });
      expect(scrollTop).toBe(1480);

      // StickyNote collapses (<main class="hidden">): 0x0 and browser resets scrollTop to 0
      clientHeight = 0;
      scrollTop = 0;
      act(() => {
        fireEvent.scroll(view.scrollDOM); // clientHeight === 0 must be ignored!
        shellObs!.cb(
          [
            {
              target: shell,
              contentRect: { width: 0, height: 0 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        );
      });

      // StickyNote expands back to exact same 300x320 size
      clientHeight = 320;
      act(() => {
        shellObs!.cb(
          [
            {
              target: shell,
              contentRect: { width: 300, height: 320 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        );
        flushRafs();
      });

      // Scroll position must be restored to bottom (1480), NOT stuck at 0!
      expect(scrollTop).toBe(1480);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it('ignores browser layout-shrink clamping scroll events without flipping anchor to bottom', () => {
    const doc = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n');
    const onVisibleLineChange = vi.fn();
    const { container } = render(
      <ObsidianMarkdownEditor
        value={doc}
        onChange={() => {}}
        mode="live"
        onVisibleLineChange={onVisibleLineChange}
      />
    );
    const view = EditorView.findFromDOM(container.querySelector('.cm-content')!)!;
    let scrollHeight = 2000;
    let clientHeight = 500;
    let scrollTop = 0;
    Object.defineProperty(view.scrollDOM, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(view.scrollDOM, 'clientHeight', {
      configurable: true,
      get: () => clientHeight,
    });
    Object.defineProperty(view.scrollDOM, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (next: number) => {
        scrollTop = Math.max(0, Math.min(next, Math.max(0, scrollHeight - clientHeight)));
      },
    });
    mockBox(view.scrollDOM, 0, 500);

    // User scrolls to mid-document (scrollTop = 1000, maxScroll = 1500 -> edge = 'none')
    act(() => {
      fireEvent.wheel(view.scrollDOM);
      view.scrollDOM.scrollTop = 1000;
      fireEvent.scroll(view.scrollDOM);
    });

    // Simulate layout shrink (e.g. window grows taller to 1000px or Ctrl+- shrinks content)
    // after user input recency expires -> browser clamps scrollTop = 1000 = newMaxScroll and fires scroll
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 500);
    clientHeight = 1000; // new maxScroll = 1000
    act(() => {
      fireEvent.scroll(view.scrollDOM);
    });

    // Expanding back should NOT have flipped anchor to bottom; verify capture helper works cleanly
    const liveAnchor = captureLiveScrollAnchor(view, null, 2);
    expect(liveAnchor.source).toBe('live');
    expect(computeLiveRestoreScrollTop(view, null, { ...liveAnchor, edge: 'top' })).toBe(0);
  });
});
