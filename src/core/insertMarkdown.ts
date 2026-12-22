import {
  EditorSelection,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { InsertMarkdownPayload } from './types';

/**
 * Computes a CodeMirror transaction spec for programmatic Markdown insertion:
 * - `kind: 'wrap'`: wraps non-empty selection with `before + selected + after`,
 *   or inserts `before + placeholder + after` and selects `placeholder`.
 * - `kind: 'prefix'`: inserts `before` (or `text`) at the start of the active line.
 * - `kind: 'block'`: inserts `before + placeholder + after` on the current line when
 *   empty/whitespace-only, or appends `\n` + snippet at the end of the current line.
 * - `kind: 'raw'`: inserts `text` (or `before`) verbatim at the current selection.
 */
export function buildInsertMarkdownTransaction(
  state: EditorState,
  payload: InsertMarkdownPayload
): TransactionSpec {
  const before = payload.before ?? '';
  const after = payload.after ?? '';
  const placeholder = payload.placeholder ?? '';
  const range = state.selection.main;

  if (payload.kind === 'raw') {
    const insert = payload.text ?? before;
    return {
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.cursor(range.from + insert.length),
      scrollIntoView: true,
      userEvent: 'input.insert',
    };
  }

  if (payload.kind === 'prefix') {
    const prefix = before || payload.text || '';
    const line = state.doc.lineAt(range.from);
    if (line.text.trim().length === 0) {
      const snippet = `${prefix}${placeholder}`;
      const placeholderStart = line.from + prefix.length;
      return {
        changes: { from: line.from, to: line.to, insert: snippet },
        selection: EditorSelection.range(
          placeholderStart,
          placeholderStart + placeholder.length
        ),
        scrollIntoView: true,
        userEvent: 'input.insert',
      };
    }

    return {
      changes: { from: line.from, to: line.from, insert: prefix },
      selection: EditorSelection.range(
        range.from + prefix.length,
        range.to + prefix.length
      ),
      scrollIntoView: true,
      userEvent: 'input.insert',
    };
  }

  if (payload.kind === 'block') {
    const blockBefore = before || payload.text || '';
    const line = state.doc.lineAt(range.to);
    const snippet = `${blockBefore}${placeholder}${after}`;

    if (line.text.trim().length === 0) {
      const placeholderStart = line.from + blockBefore.length;
      return {
        changes: { from: line.from, to: line.to, insert: snippet },
        selection: EditorSelection.range(
          placeholderStart,
          placeholderStart + placeholder.length
        ),
        scrollIntoView: true,
        userEvent: 'input.insert',
      };
    }

    const insertPos = line.to;
    const placeholderStart = insertPos + 1 + blockBefore.length;
    return {
      changes: { from: insertPos, to: insertPos, insert: `\n${snippet}` },
      selection: EditorSelection.range(
        placeholderStart,
        placeholderStart + placeholder.length
      ),
      scrollIntoView: true,
      userEvent: 'input.insert',
    };
  }

  // kind === 'wrap'
  if (!range.empty) {
    const selected = state.doc.sliceString(range.from, range.to);
    const insert = `${before}${selected}${after}`;
    const contentStart = range.from + before.length;
    return {
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.range(
        contentStart,
        contentStart + selected.length
      ),
      scrollIntoView: true,
      userEvent: 'input.insert',
    };
  }

  const insert = `${before}${placeholder}${after}`;
  const placeholderStart = range.from + before.length;
  return {
    changes: { from: range.from, to: range.to, insert },
    selection: EditorSelection.range(
      placeholderStart,
      placeholderStart + placeholder.length
    ),
    scrollIntoView: true,
    userEvent: 'input.insert',
  };
}

export function applyInsertMarkdown(
  view: EditorView,
  payload: InsertMarkdownPayload
): void {
  if (view.state.readOnly) return;
  const spec = buildInsertMarkdownTransaction(view.state, payload);
  view.dispatch(spec);
  view.focus();
}
