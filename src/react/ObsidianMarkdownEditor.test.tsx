import { EditorView } from '@codemirror/view';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UploadedImageResult } from '../core/types';
import {
  ObsidianMarkdownEditor,
  type ObsidianMarkdownEditorHandle,
} from './ObsidianMarkdownEditor';

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

describe('ObsidianMarkdownEditor', () => {
  it('switches cleanly between live and reading modes while keeping EditorView alive', () => {
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="# Hello World" mode="live" />
    );

    const initialEditorEl = container.querySelector('.cm-editor');
    expect(container.querySelector('.dme-editor')).not.toBeNull();
    expect(initialEditorEl).not.toBeNull();
    expect(container.querySelector('.dme-reading')).toBeNull();

    rerender(<ObsidianMarkdownEditor value="# Hello World" mode="reading" />);

    expect(container.querySelector('.dme-reading')).not.toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe('Hello World');
    const hiddenLayer = container.querySelector('.dme-editor');
    expect(hiddenLayer?.getAttribute('data-hidden')).toBe('true');
    expect(hiddenLayer?.getAttribute('aria-hidden')).toBe('true');

    rerender(<ObsidianMarkdownEditor value="# Hello World" mode="live" />);
    expect(container.querySelector('.cm-editor')).toBe(initialEditorEl);
    expect(container.querySelector('.dme-editor')?.getAttribute('data-hidden')).toBe(
      'false'
    );
  });

  it('mounts CodeMirror lazily when initially rendered in reading mode', () => {
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="# Read Only Start" mode="reading" />
    );
    expect(container.querySelector('.dme-reading')).not.toBeNull();
    expect(container.querySelector('.cm-editor')).toBeNull();

    rerender(<ObsidianMarkdownEditor value="# Read Only Start" mode="live" />);
    expect(container.querySelector('.cm-editor')).not.toBeNull();
  });

  it('guards readOnly across checkbox clicks, Todo FAB, insertMarkdown, and image paste upload', () => {
    const onChange = vi.fn();
    const onUploadImage = vi.fn(async () => ({ refPath: 'assets/a.png' }));
    const editorRef = createRef<ObsidianMarkdownEditorHandle>();

    const { container } = render(
      <ObsidianMarkdownEditor
        ref={editorRef}
        value={'Intro\n- [ ] Task item'}
        onChange={onChange}
        readOnly
        onUploadImage={onUploadImage}
      />
    );

    // Todo FAB is hidden when readOnly is true
    expect(container.querySelector('.dme-todo-fab')).toBeNull();

    // Checkbox widget is disabled and clicking it does not mutate the doc
    const checkbox = container.querySelector<HTMLInputElement>(
      'input.cm-lp-checkbox'
    );
    expect(checkbox).not.toBeNull();
    expect(checkbox?.disabled).toBe(true);
    fireEvent.mouseDown(checkbox!);
    expect(onChange).not.toHaveBeenCalled();

    // Imperative insertMarkdown is a no-op in readOnly mode
    act(() => {
      editorRef.current?.insertMarkdown({ kind: 'raw', text: 'SHOULD NOT INSERT' });
    });
    expect(onChange).not.toHaveBeenCalled();

    // Paste image does not trigger onUploadImage in readOnly mode
    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const file = new File([new Uint8Array([1, 2, 3])], 'pic.png', {
      type: 'image/png',
    });
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [{ type: 'image/png', getAsFile: () => file }],
        files: [file],
      },
    });
    fireEvent(cmContent, pasteEvent);
    expect(onUploadImage).not.toHaveBeenCalled();
  });

  it('replaces async paste upload placeholder accurately even when user keeps typing', async () => {
    let resolveUpload: ((result: UploadedImageResult | null) => void) | null =
      null;
    const onUploadImage = vi.fn(
      () =>
        new Promise<UploadedImageResult | null>((resolve) => {
          resolveUpload = resolve;
        })
    );

    let latestValue = 'Hello ';
    const onChange = vi.fn((next: string) => {
      latestValue = next;
    });
    const editorRef = createRef<ObsidianMarkdownEditorHandle>();

    const { container } = render(
      <ObsidianMarkdownEditor
        ref={editorRef}
        value={latestValue}
        onChange={onChange}
        onUploadImage={onUploadImage}
        labels={{ imageUploading: 'Uploading' }}
      />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    // Place caret at end of "Hello "
    view.dispatch({ selection: { anchor: latestValue.length } });

    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', {
      type: 'image/png',
    });
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [{ type: 'image/png', getAsFile: () => file }],
        files: [file],
      },
    });
    fireEvent(cmContent, pasteEvent);

    // Placeholder should be inserted immediately
    expect(latestValue).toMatch(/^Hello \[Uploading \(#\d+\)\]$/);

    // Simulate user typing both BEFORE and AFTER the placeholder while upload is in flight
    act(() => {
      view.dispatch({
        changes: [
          { from: 0, to: 0, insert: 'Prefix: ' },
          { from: view.state.doc.length, to: view.state.doc.length, insert: ' trailing text' },
        ],
      });
    });
    expect(latestValue).toMatch(/^Prefix: Hello \[Uploading \(#\d+\)\] trailing text$/);

    // Resolve upload
    await act(async () => {
      resolveUpload!({ refPath: 'assets/shot.png', alt: 'Screenshot' });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(latestValue).toBe(
        'Prefix: Hello ![Screenshot](assets/shot.png) trailing text'
      );
    });
  });

  it('clears the upload placeholder if onUploadImage returns null or rejects', async () => {
    let rejectUpload: ((err: Error) => void) | null = null;
    const onUploadImage = vi.fn(
      () =>
        new Promise<UploadedImageResult | null>((_resolve, reject) => {
          rejectUpload = reject;
        })
    );

    let latestValue = 'Start ';
    const { container } = render(
      <ObsidianMarkdownEditor
        value={latestValue}
        onChange={(next) => {
          latestValue = next;
        }}
        onUploadImage={onUploadImage}
        labels={{ imageUploading: 'Uploading' }}
      />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    view.dispatch({ selection: { anchor: latestValue.length } });

    const file = new File([new Uint8Array([1])], 'fail.png', {
      type: 'image/png',
    });
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [{ type: 'image/png', getAsFile: () => file }],
        files: [file],
      },
    });
    fireEvent(cmContent, pasteEvent);
    expect(latestValue).toContain('Uploading');

    await act(async () => {
      rejectUpload!(new Error('upload failed'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(latestValue).toBe('Start ');
    });
  });

  it('applies custom labels to Todo FAB, Frontmatter card, checkboxes, and HR', () => {
    const md = [
      '---',
      'author: Alice',
      '---',
      '',
      '- [ ] Buy milk',
      '---',
    ].join('\n');

    const { container } = render(
      <ObsidianMarkdownEditor
        value={md}
        labels={{
          todoFabTooltip: 'Toggle Todo',
          frontmatterTitle: 'Metadata',
          frontmatterEditHint: 'Click to edit',
          taskTodoAria: 'Unchecked task',
          hrAria: 'Divider',
        }}
      />
    );

    const fab = container.querySelector('.dme-todo-fab');
    expect(fab?.getAttribute('aria-label')).toBe('Toggle Todo');
    expect(fab?.getAttribute('title')).toBe('Toggle Todo');

    expect(
      container.querySelector('.cm-lp-frontmatter-title')?.textContent
    ).toBe('Metadata');
    expect(
      container.querySelector('.cm-lp-frontmatter-hint')?.textContent
    ).toBe('Click to edit');

    const checkbox = container.querySelector('input.cm-lp-checkbox');
    expect(checkbox?.getAttribute('aria-label')).toBe('Unchecked task');

    const hr = container.querySelector('.cm-lp-hr');
    expect(hr?.getAttribute('aria-label')).toBe('Divider');
  });

  it('calls view.requestMeasure() when an inline image finishes loading and blocks SVG data URIs by default', async () => {
    const requestMeasureSpy = vi.spyOn(EditorView.prototype, 'requestMeasure');

    const md = [
      'Intro line',
      '![photo](https://example.com/photo.png)',
      '![svg](data:image/svg+xml,<svg onload=alert(1)>)',
    ].join('\n');

    const { container } = render(
      <ObsidianMarkdownEditor
        value={md}
        labels={{ imageError: 'Denied: {src}' }}
      />
    );

    const img = container.querySelector('img.cm-lp-image') as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toBe('https://example.com/photo.png');

    // SVG data URI must be blocked by default
    const errors = container.querySelectorAll('.cm-lp-image-error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.textContent).toContain('Denied:');

    requestMeasureSpy.mockClear();
    fireEvent.load(img);
    expect(requestMeasureSpy).toHaveBeenCalledTimes(1);
  });

  it('uses data-tooltip instead of native title on heading fold controls', () => {
    const md = ['# Section', 'Body line'].join('\n');
    const { container } = render(
      <ObsidianMarkdownEditor
        value={md}
        labels={{
          foldHeadingAria: 'Collapse heading',
          unfoldHeadingAria: 'Expand heading',
        }}
      />
    );

    const toggle = container.querySelector('.cm-heading-fold-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-label')).toBe('Collapse heading');
    expect(toggle?.getAttribute('data-tooltip')).toBe('Collapse heading');
    expect(toggle?.getAttribute('title')).toBeNull();

    fireEvent.mouseDown(toggle!, { button: 0 });

    const foldedToggle = container.querySelector('.cm-heading-fold-toggle');
    expect(foldedToggle).not.toBeNull();
    expect(foldedToggle?.getAttribute('aria-label')).toBe('Expand heading');
    expect(foldedToggle?.getAttribute('data-tooltip')).toBe('Expand heading');
    expect(foldedToggle?.getAttribute('title')).toBeNull();

    const placeholder = container.querySelector('.cm-heading-fold-placeholder');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.getAttribute('aria-label')).toBe('Expand heading');
    expect(placeholder?.getAttribute('data-tooltip')).toBe('Expand heading');
    expect(placeholder?.getAttribute('title')).toBeNull();
  });

  it('defers external value sync while IME composition is active without interrupting input', async () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    let composing = true;
    vi.spyOn(view, 'composing', 'get').mockImplementation(() => composing);

    fireEvent.compositionStart(cmContent);
    expect(view.composing).toBe(true);

    const dispatchSpy = vi.spyOn(view, 'dispatch');
    rerender(<ObsidianMarkdownEditor value="External update" mode="live" />);

    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('Hello');

    await act(async () => {
      composing = false;
      fireEvent.compositionEnd(cmContent);
      await vi.advanceTimersByTimeAsync(60);
    });

    expect(view.composing).toBe(false);
    expect(view.state.doc.toString()).toBe('External update');
  });

  it('guards the initial compositionstart window when view.composing is still false but view.compositionStarted is true', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" onChange={onChange} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;

    // Real CodeMirror 6 lifecycle without mocking view.composing:
    // compositionstart sets inputState.composing = 0 => composing === false, compositionStarted === true
    fireEvent.compositionStart(cmContent);
    expect(view.composing).toBe(false);
    expect(view.compositionStarted).toBe(true);

    const dispatchSpy = vi.spyOn(view, 'dispatch');
    rerender(
      <ObsidianMarkdownEditor
        value="External during start window"
        onChange={onChange}
        mode="live"
      />
    );
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('Hello');

    await act(async () => {
      fireEvent.compositionEnd(cmContent);
      await Promise.resolve();
    });
    // Still waiting for the 50ms delayed DOM flush window
    expect(view.state.doc.toString()).toBe('Hello');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
    });

    expect(view.compositionStarted).toBe(false);
    expect(view.state.doc.toString()).toBe('External during start window');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not overwrite locally committed IME text with a stale external value after compositionend', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" onChange={onChange} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    let composing = true;
    vi.spyOn(view, 'composing', 'get').mockImplementation(() => composing);

    fireEvent.compositionStart(cmContent);
    expect(view.composing).toBe(true);

    // Stale external value arrives during composition and is deferred
    rerender(
      <ObsidianMarkdownEditor
        value="Stale external"
        onChange={onChange}
        mode="live"
      />
    );
    expect(view.state.doc.toString()).toBe('Hello');

    // Local IME edit happens during composition
    act(() => {
      view.dispatch({
        changes: { from: 5, to: 5, insert: '世界' },
        userEvent: 'input.type.compose',
      });
    });
    expect(onChange).toHaveBeenCalledWith('Hello世界');
    expect(view.state.doc.toString()).toBe('Hello世界');

    // Composition ends: stale external value must be dropped instead of overwriting local text
    await act(async () => {
      composing = false;
      fireEvent.compositionEnd(cmContent);
      await vi.advanceTimersByTimeAsync(60);
    });

    expect(view.composing).toBe(false);
    expect(view.state.doc.toString()).toBe('Hello世界');

    // Subsequent external sync outside composition works normally
    rerender(
      <ObsidianMarkdownEditor
        value="Converged after composition"
        onChange={onChange}
        mode="live"
      />
    );
    expect(view.state.doc.toString()).toBe('Converged after composition');
  });

  it('cancels pending external sync if a delayed IME commit arrives within the post-compositionend flush window', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" onChange={onChange} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;

    fireEvent.compositionStart(cmContent);
    rerender(
      <ObsidianMarkdownEditor
        value="Stale external"
        onChange={onChange}
        mode="live"
      />
    );
    expect(view.state.doc.toString()).toBe('Hello');

    // compositionend fires before CM6's delayed DOM flush commits the text
    await act(async () => {
      fireEvent.compositionEnd(cmContent);
      await Promise.resolve();
    });
    expect(view.state.doc.toString()).toBe('Hello');

    // Delayed IME commit arrives 20ms later (inside the 50ms flush window)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
      view.dispatch({
        changes: { from: 5, to: 5, insert: '你好' },
        userEvent: 'input.type.compose',
      });
      await vi.advanceTimersByTimeAsync(60);
    });

    expect(onChange).toHaveBeenCalledWith('Hello你好');
    expect(view.state.doc.toString()).toBe('Hello你好');
  });

  it('converges to pending external value after compositionend when no local edit occurred', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" onChange={onChange} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    let composing = true;
    vi.spyOn(view, 'composing', 'get').mockImplementation(() => composing);

    fireEvent.compositionStart(cmContent);
    expect(view.composing).toBe(true);

    rerender(
      <ObsidianMarkdownEditor
        value={'External converged\r\nLine 2'}
        onChange={onChange}
        mode="live"
      />
    );
    expect(view.state.doc.toString()).toBe('Hello');

    await act(async () => {
      composing = false;
      fireEvent.compositionEnd(cmContent);
      await vi.advanceTimersByTimeAsync(60);
    });

    expect(view.composing).toBe(false);
    expect(view.state.doc.toString()).toBe('External converged\nLine 2');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not let stale external value from composition #1 overwrite committed text when composition #2 starts immediately and is cancelled', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" onChange={onChange} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;

    // Composition #1: stale external value arrives, then user commits Chinese text
    fireEvent.compositionStart(cmContent);
    rerender(
      <ObsidianMarkdownEditor
        value="Stale external from #1"
        onChange={onChange}
        mode="live"
      />
    );
    act(() => {
      view.dispatch({
        changes: { from: 5, to: 5, insert: '中文' },
        userEvent: 'input.type.compose',
      });
    });
    expect(view.state.doc.toString()).toBe('Hello中文');

    // Composition #1 ends, and Composition #2 starts immediately BEFORE #1's microtask runs
    fireEvent.compositionEnd(cmContent);
    fireEvent.compositionStart(cmContent);

    // User presses Esc to cancel Composition #2 without any local edit
    await act(async () => {
      fireEvent.compositionEnd(cmContent);
      await vi.advanceTimersByTimeAsync(80);
    });

    // Newly committed Chinese text must NOT be overwritten by stale external value from #1
    expect(view.state.doc.toString()).toBe('Hello中文');
  });

  it('recovers composition state and flushes pending external sync on real blur when compositionend is missed', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" onChange={onChange} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;

    // Real CodeMirror 6 without mocking compositionStarted:
    // CM6's observers.blur does NOT reset inputState.composing, so compositionStarted stays true.
    fireEvent.compositionStart(cmContent);
    expect(view.compositionStarted).toBe(true);

    rerender(
      <ObsidianMarkdownEditor
        value="External after real blur"
        onChange={onChange}
        mode="live"
      />
    );
    expect(view.state.doc.toString()).toBe('Hello');

    // Blur without compositionend while view.hasFocus is false
    await act(async () => {
      fireEvent.blur(cmContent);
      await vi.advanceTimersByTimeAsync(40);
    });

    expect(view.state.doc.toString()).toBe('External after real blur');
    expect(onChange).not.toHaveBeenCalled();

    // Subsequent external updates while still blurred must also continue syncing
    rerender(
      <ObsidianMarkdownEditor
        value="Second external while blurred"
        onChange={onChange}
        mode="live"
      />
    );
    expect(view.state.doc.toString()).toBe('Second external while blurred');
  });

  it('releases inCompositionRef after flush retry limit is exhausted so subsequent external sync is not deadlocked', async () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    let composing = true;
    vi.spyOn(view, 'composing', 'get').mockImplementation(() => composing);

    fireEvent.compositionStart(cmContent);
    rerender(<ObsidianMarkdownEditor value="Deferred value" mode="live" />);
    expect(view.state.doc.toString()).toBe('Hello');

    // compositionEnd fires while view.composing stays stuck true through all retries (3 x 50ms)
    await act(async () => {
      fireEvent.compositionEnd(cmContent);
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(view.state.doc.toString()).toBe('Hello');

    // Once CM6 finally leaves composing state, subsequent external sync must NOT be deadlocked
    composing = false;
    rerender(<ObsidianMarkdownEditor value="Recovered after timeout" mode="live" />);
    expect(view.state.doc.toString()).toBe('Recovered after timeout');
  });

  it('cleans up pending composition timers and refs cleanly on mode switch or unmount during composition', async () => {
    vi.useFakeTimers();
    const { container, rerender, unmount } = render(
      <ObsidianMarkdownEditor value="Hello" mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    fireEvent.compositionStart(cmContent);
    rerender(<ObsidianMarkdownEditor value="Pending during mode switch" mode="live" />);
    fireEvent.compositionEnd(cmContent);

    // Switch to reading mode while the 50ms post-compositionend timer is still pending
    rerender(<ObsidianMarkdownEditor value="Pending during mode switch" mode="reading" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
    });
    expect(container.querySelector('.dme-reading')?.textContent).toContain(
      'Pending during mode switch'
    );

    // Switch back to live mode, start another composition, and unmount with a pending timer
    rerender(<ObsidianMarkdownEditor value="Back in live" mode="live" />);
    const cmContent2 = container.querySelector('.cm-content') as HTMLElement;
    fireEvent.compositionStart(cmContent2);
    rerender(<ObsidianMarkdownEditor value="Pending on unmount" mode="live" />);
    fireEvent.compositionEnd(cmContent2);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
    });
  });
});
