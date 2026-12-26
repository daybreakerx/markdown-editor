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
  cleanup();
  vi.restoreAllMocks();
});

describe('ObsidianMarkdownEditor', () => {
  it('switches cleanly between live and reading modes', () => {
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="# Hello World" mode="live" />
    );

    expect(container.querySelector('.dme-editor')).not.toBeNull();
    expect(container.querySelector('.cm-editor')).not.toBeNull();
    expect(container.querySelector('.dme-reading')).toBeNull();

    rerender(<ObsidianMarkdownEditor value="# Hello World" mode="reading" />);

    expect(container.querySelector('.dme-reading')).not.toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe('Hello World');
    expect(container.querySelector('.cm-editor')).toBeNull();

    rerender(<ObsidianMarkdownEditor value="# Hello World" mode="live" />);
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
      await Promise.resolve();
    });
  });

  it('guards the initial compositionstart window when view.composing is still false but view.compositionStarted is true', async () => {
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

    expect(view.compositionStarted).toBe(false);
    expect(view.state.doc.toString()).toBe('External during start window');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not overwrite locally committed IME text with a stale external value after compositionend', async () => {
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
      await Promise.resolve();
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

  it('converges to pending external value after compositionend when no local edit occurred', async () => {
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
      await Promise.resolve();
    });

    expect(view.composing).toBe(false);
    expect(view.state.doc.toString()).toBe('External converged\nLine 2');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('recovers composition state and flushes pending external sync on blur if compositionend was missed', async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <ObsidianMarkdownEditor value="Hello" onChange={onChange} mode="live" />
    );

    const cmContent = container.querySelector('.cm-content') as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;
    let compositionStarted = true;
    vi.spyOn(view, 'compositionStarted', 'get').mockImplementation(
      () => compositionStarted
    );

    fireEvent.compositionStart(cmContent);
    rerender(
      <ObsidianMarkdownEditor
        value="External after missed end"
        onChange={onChange}
        mode="live"
      />
    );
    expect(view.state.doc.toString()).toBe('Hello');

    // Simulate abnormal interruption where blur happens without compositionend
    await act(async () => {
      compositionStarted = false;
      fireEvent.blur(cmContent);
      await Promise.resolve();
    });

    expect(view.state.doc.toString()).toBe('External after missed end');
    expect(onChange).not.toHaveBeenCalled();
  });
});
