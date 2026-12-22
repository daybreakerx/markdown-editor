import type { EditorState, Extension, Range } from '@codemirror/state';
import { StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
} from '@codemirror/view';
import { resolveEditorLabels } from './labels';
import type { EditorLabels } from './types';
import { parseWikilinksInLine } from './wikilinks';

export type FrontmatterPropertyKind =
  | 'string'
  | 'boolean'
  | 'list'
  | 'empty'
  | 'complex';

export interface FrontmatterProperty {
  key: string;
  kind: FrontmatterPropertyKind;
  /** Display value: string for text/boolean, joined items for lists, raw-ish for complex. */
  value: string;
  /** Parsed list items (empty for non-list properties). */
  items: string[];
  /** Raw YAML value as written after the colon (empty for block lists). */
  rawValue: string;
}

export interface ParsedFrontmatter {
  from: 0;
  to: number;
  rawYaml: string;
  properties: FrontmatterProperty[];
}

export interface FrontmatterExtensionOptions {
  onOpenWikilink?: (target: string) => void;
  getLabels?: () => Required<EditorLabels>;
}

function stripYamlQuotes(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const inner = value.slice(1, -1);
      if (first === "'") {
        return inner.replace(/''/g, "'");
      }
      return inner.replace(/\\(["\\nrt])/g, (_match, ch: string) => {
        if (ch === 'n') return '\n';
        if (ch === 'r') return '\r';
        if (ch === 't') return '\t';
        return ch;
      });
    }
  }
  return value;
}

function parseInlineList(rawValue: string): string[] | null {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;

  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];

  const items: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === undefined) continue;
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        current += ch + (inner[i + 1] ?? '');
        i += 1;
        continue;
      }
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ',') {
      const item = stripYamlQuotes(current);
      if (item) items.push(item);
      current = '';
      continue;
    }
    current += ch;
  }

  const last = stripYamlQuotes(current);
  if (last) items.push(last);
  return items;
}

function parseYamlProperties(lines: string[]): FrontmatterProperty[] {
  const properties: FrontmatterProperty[] = [];
  let index = 0;

  while (index < lines.length) {
    const rawLine = lines[index] ?? '';
    const line = rawLine.replace(/\r$/, '');
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith('#')) {
      index += 1;
      continue;
    }
    if (/^\s/.test(line) || /^\s*-/.test(trimmed)) {
      index += 1;
      continue;
    }

    const colonIndex = line.indexOf(':');
    if (colonIndex <= 0) {
      index += 1;
      continue;
    }

    const key = stripYamlQuotes(line.slice(0, colonIndex).trim());
    const rawValue = line.slice(colonIndex + 1).trim();
    if (!key) {
      index += 1;
      continue;
    }

    if (rawValue === '') {
      const items: string[] = [];
      const nestedLines: string[] = [];
      let next = index + 1;

      while (next < lines.length) {
        const nextLine = (lines[next] ?? '').replace(/\r$/, '');
        const nextTrimmed = nextLine.trim();
        if (!nextTrimmed || nextTrimmed.startsWith('#')) {
          next += 1;
          continue;
        }
        const listMatch = /^\s*-(?:\s+(.*))?$/.exec(nextLine);
        if (listMatch) {
          const item = stripYamlQuotes(listMatch[1] ?? '');
          if (item) items.push(item);
          next += 1;
          continue;
        }
        if (/^\s+/.test(nextLine)) {
          nestedLines.push(nextTrimmed);
          next += 1;
          continue;
        }
        break;
      }

      if (items.length > 0) {
        properties.push({
          key,
          kind: 'list',
          value: items.join(', '),
          items,
          rawValue: '',
        });
      } else if (nestedLines.length > 0) {
        properties.push({
          key,
          kind: 'complex',
          value: nestedLines.join(' '),
          items: [],
          rawValue: nestedLines.join('\n'),
        });
      } else {
        properties.push({
          key,
          kind: 'empty',
          value: '',
          items: [],
          rawValue: '',
        });
      }
      index = next;
      continue;
    }

    const inlineList = parseInlineList(rawValue);
    if (rawValue.startsWith('[') && inlineList !== null) {
      properties.push({
        key,
        kind: 'list',
        value: inlineList.join(', '),
        items: inlineList,
        rawValue,
      });
      index += 1;
      continue;
    }

    const isComplex =
      rawValue.startsWith('{') ||
      rawValue.startsWith('|') ||
      rawValue.startsWith('>') ||
      (rawValue.startsWith('[') && inlineList === null);

    if (isComplex) {
      const continuation: string[] = [];
      let next = index + 1;
      while (next < lines.length) {
        const nextLine = (lines[next] ?? '').replace(/\r$/, '');
        if (!nextLine.trim()) {
          next += 1;
          continue;
        }
        if (/^\s+/.test(nextLine)) {
          continuation.push(nextLine.trim());
          next += 1;
          continue;
        }
        break;
      }
      properties.push({
        key,
        kind: 'complex',
        value: continuation.length > 0 ? continuation.join(' ') : rawValue,
        items: [],
        rawValue,
      });
      index = next;
      continue;
    }

    if (/^(true|false)$/i.test(rawValue)) {
      properties.push({
        key,
        kind: 'boolean',
        value: rawValue.toLowerCase(),
        items: [],
        rawValue,
      });
      index += 1;
      continue;
    }

    properties.push({
      key,
      kind: 'string',
      value: stripYamlQuotes(rawValue),
      items: [],
      rawValue,
    });
    index += 1;
  }

  return properties;
}

/**
 * Parses a YAML Frontmatter block anchored at the very start of the document.
 * Only documents starting with `---\n` (or `---\r\n`) and closed by a
 * standalone `---` line are recognized; anything else returns null.
 */
export function parseFrontmatterBlock(doc: string): ParsedFrontmatter | null {
  if (!doc.startsWith('---\n') && !doc.startsWith('---\r\n')) {
    return null;
  }

  const firstNewline = doc.indexOf('\n');
  if (firstNewline < 0) return null;
  const firstLineEnd = firstNewline + 1;

  let cursor = firstLineEnd;
  let closeLineStart = -1;
  let closeLineEnd = -1;

  while (cursor <= doc.length) {
    const newlineIndex = doc.indexOf('\n', cursor);
    const lineEnd = newlineIndex === -1 ? doc.length : newlineIndex;
    const rawLine = doc.slice(cursor, lineEnd);
    const lineText = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    if (/^---[ \t]*$/.test(lineText)) {
      closeLineStart = cursor;
      closeLineEnd = lineEnd - (rawLine.endsWith('\r') ? 1 : 0);
      break;
    }
    if (newlineIndex === -1) break;
    cursor = newlineIndex + 1;
  }

  if (closeLineStart < 0) return null;

  const inner = doc.slice(firstLineEnd, closeLineStart);
  const rawYaml = inner.replace(/\r?\n$/, '');
  const lines = rawYaml.length > 0 ? rawYaml.split(/\r?\n/) : [];
  const properties = parseYamlProperties(lines);

  return {
    from: 0,
    to: closeLineEnd,
    rawYaml,
    properties,
  };
}

function selectionTouchesRange(
  state: EditorState,
  from: number,
  to: number
): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function appendValueWithWikilinks(
  container: HTMLElement,
  text: string,
  onOpenWikilink?: (target: string) => void
): void {
  const matches = parseWikilinksInLine(text, 0);
  if (matches.length === 0) {
    container.textContent = text;
    return;
  }

  let cursor = 0;
  for (const match of matches) {
    if (match.from > cursor) {
      container.appendChild(
        document.createTextNode(text.slice(cursor, match.from))
      );
    }
    const link = document.createElement('span');
    link.className = 'cm-lp-frontmatter-wikilink';
    link.setAttribute('role', 'button');
    link.setAttribute('tabindex', '0');
    link.setAttribute('data-frontmatter-wikilink', match.target);
    link.textContent = match.displayText;
    link.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    link.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onOpenWikilink?.(match.target);
    });
    container.appendChild(link);
    cursor = match.to;
  }

  if (cursor < text.length) {
    container.appendChild(document.createTextNode(text.slice(cursor)));
  }
}

function renderPropertyValue(
  container: HTMLElement,
  property: FrontmatterProperty,
  onOpenWikilink?: (target: string) => void
): void {
  switch (property.kind) {
    case 'list': {
      if (property.items.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'cm-lp-frontmatter-muted';
        empty.textContent = '—';
        container.appendChild(empty);
        return;
      }
      for (const item of property.items) {
        const pill = document.createElement('span');
        pill.className = 'cm-lp-frontmatter-pill';
        pill.textContent = item;
        container.appendChild(pill);
      }
      return;
    }
    case 'boolean': {
      const isTrue = property.value === 'true';
      const badge = document.createElement('span');
      badge.className = 'cm-lp-frontmatter-bool';
      badge.dataset.value = isTrue ? 'true' : 'false';
      const box = document.createElement('span');
      box.className = 'cm-lp-frontmatter-bool-box';
      box.textContent = isTrue ? '✓' : '';
      const label = document.createElement('span');
      label.className = 'cm-lp-frontmatter-bool-text';
      label.textContent = isTrue ? 'true' : 'false';
      badge.append(box, label);
      container.appendChild(badge);
      return;
    }
    case 'empty': {
      const empty = document.createElement('span');
      empty.className = 'cm-lp-frontmatter-muted';
      empty.textContent = '—';
      container.appendChild(empty);
      return;
    }
    case 'complex': {
      const complex = document.createElement('span');
      complex.className = 'cm-lp-frontmatter-complex';
      complex.textContent = property.value || '…';
      container.appendChild(complex);
      return;
    }
    default: {
      if (!property.value) {
        const empty = document.createElement('span');
        empty.className = 'cm-lp-frontmatter-muted';
        empty.textContent = '—';
        container.appendChild(empty);
        return;
      }
      appendValueWithWikilinks(container, property.value, onOpenWikilink);
    }
  }
}

class FrontmatterCardWidget extends WidgetType {
  constructor(
    private readonly properties: FrontmatterProperty[],
    private readonly editPos: number,
    private readonly readOnly: boolean,
    private readonly titleLabel: string,
    private readonly editHintLabel: string,
    private readonly onOpenWikilink?: (target: string) => void
  ) {
    super();
  }

  eq(other: FrontmatterCardWidget): boolean {
    return (
      other.editPos === this.editPos &&
      other.readOnly === this.readOnly &&
      other.titleLabel === this.titleLabel &&
      other.editHintLabel === this.editHintLabel &&
      other.onOpenWikilink === this.onOpenWikilink &&
      JSON.stringify(other.properties) === JSON.stringify(this.properties)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const shell = document.createElement('div');
    shell.className = 'cm-lp-frontmatter-shell';

    const card = document.createElement('div');
    card.className = `cm-lp-frontmatter-card${this.readOnly ? ' is-readonly' : ''}`;
    card.setAttribute('aria-label', this.titleLabel);

    const head = document.createElement('div');
    head.className = 'cm-lp-frontmatter-head';

    const title = document.createElement('span');
    title.className = 'cm-lp-frontmatter-title';
    title.textContent = this.titleLabel;
    head.appendChild(title);

    if (!this.readOnly) {
      const hint = document.createElement('span');
      hint.className = 'cm-lp-frontmatter-hint';
      hint.textContent = this.editHintLabel;
      head.appendChild(hint);
    }

    card.appendChild(head);

    if (this.properties.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cm-lp-frontmatter-empty';
      empty.textContent = this.readOnly ? '—' : this.editHintLabel;
      card.appendChild(empty);
    } else {
      const rows = document.createElement('div');
      rows.className = 'cm-lp-frontmatter-rows';
      for (const property of this.properties) {
        const row = document.createElement('div');
        row.className = 'cm-lp-frontmatter-row';

        const key = document.createElement('span');
        key.className = 'cm-lp-frontmatter-key';
        key.textContent = property.key;

        const value = document.createElement('span');
        value.className = 'cm-lp-frontmatter-value';
        renderPropertyValue(value, property, this.onOpenWikilink);

        row.append(key, value);
        rows.appendChild(row);
      }
      card.appendChild(rows);
    }

    if (!this.readOnly) {
      card.addEventListener('mousedown', (event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-frontmatter-wikilink]')) return;
        if (view.state.readOnly) return;
        event.preventDefault();
        event.stopPropagation();
        const anchor = Math.max(
          0,
          Math.min(this.editPos, view.state.doc.length)
        );
        view.dispatch({
          selection: { anchor },
          scrollIntoView: true,
        });
        view.focus();
      });
    }

    shell.appendChild(card);
    return shell;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildFrontmatterDecorations(
  state: EditorState,
  options: FrontmatterExtensionOptions
): DecorationSet {
  const frontmatter = parseFrontmatterBlock(state.doc.toString());
  if (!frontmatter) return Decoration.none;

  const labels = options.getLabels ? options.getLabels() : resolveEditorLabels();
  const decos: Range<Decoration>[] = [];
  const endPos = Math.min(frontmatter.to, state.doc.length);
  const closingLine = state.doc.lineAt(endPos);

  if (
    !state.readOnly &&
    selectionTouchesRange(state, frontmatter.from, closingLine.to)
  ) {
    const startLine = state.doc.lineAt(frontmatter.from).number;
    const endLine = closingLine.number;

    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber += 1) {
      const line = state.doc.line(lineNumber);
      const isDelimiter = lineNumber === startLine || lineNumber === endLine;
      const lineClass = isDelimiter
        ? 'cm-lp-frontmatter-raw-line cm-lp-frontmatter-delim'
        : 'cm-lp-frontmatter-raw-line';
      decos.push(Decoration.line({ class: lineClass }).range(line.from));

      if (!isDelimiter && !/^\s*-/.test(line.text)) {
        const keyMatch = /^([^:#\s][^:]*?)(\s*:)/.exec(line.text);
        if (keyMatch?.[1]) {
          const keyText = keyMatch[1].replace(/\s+$/, '');
          if (keyText) {
            decos.push(
              Decoration.mark({ class: 'cm-lp-frontmatter-key-source' }).range(
                line.from,
                line.from + keyText.length
              )
            );
          }
        }
      }
    }
  } else {
    const editPos = state.doc.lines >= 2 ? state.doc.line(2).from : 0;
    decos.push(
      Decoration.replace({
        block: true,
        widget: new FrontmatterCardWidget(
          frontmatter.properties,
          editPos,
          state.readOnly,
          labels.frontmatterTitle,
          labels.frontmatterEditHint,
          options.onOpenWikilink
        ),
      }).range(frontmatter.from, closingLine.to)
    );
  }

  return Decoration.set(decos, true);
}

/**
 * CodeMirror 6 extension that renders a YAML Frontmatter block as an
 * Obsidian-style properties card (block widget provided by a StateField)
 * and reveals raw YAML source when editable and selected.
 */
export function createFrontmatterExtension(
  optionsOrCallback?:
    | ((target: string) => void)
    | FrontmatterExtensionOptions
): Extension {
  const options: FrontmatterExtensionOptions =
    typeof optionsOrCallback === 'function'
      ? { onOpenWikilink: optionsOrCallback }
      : (optionsOrCallback ?? {});

  return StateField.define<DecorationSet>({
    create(state) {
      return buildFrontmatterDecorations(state, options);
    },
    update(_decorations, transaction) {
      return buildFrontmatterDecorations(transaction.state, options);
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}
