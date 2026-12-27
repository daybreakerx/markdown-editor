import { syntaxTree } from '@codemirror/language';
import type { EditorState, Range } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { Decoration } from '@codemirror/view';
import { parseFrontmatterBlock } from './frontmatter';
import { parseMarkdownHeadingsFromString } from './headingFold';
import { DEFAULT_EDITOR_LABELS, formatWikilinkCreateLabel } from './labels';

export interface WikilinkMatch {
  from: number;
  to: number;
  target: string;
  heading: string;
  alias: string;
  displayText: string;
  raw: string;
}

export interface WikilinkQuery {
  from: number;
  to: number;
  query: string;
}

export interface WikilinkCompletionItem {
  label: string;
  title: string;
  isNew: boolean;
}

export interface WikilinkDecorationOptions {
  state: EditorState;
  visibleRanges: readonly { from: number; to: number }[];
  frontmatter?: { from: number; to: number } | null;
  hasNote?: (target: string) => boolean;
  excludedRanges?: readonly { from: number; to: number }[];
}

const CODE_NODE_NAMES = new Set(['InlineCode', 'FencedCode', 'CodeBlock']);
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripInlineHeadingMarkers(text: string): string {
  return text
    .replace(/\*\*|__|~~|==|`/g, '')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Finds the 1-based line number of a same-document heading (`#Heading`) or
 * Obsidian block ID (`#^block-id`) anchor within `markdown`.
 * Pass `anchor` WITHOUT the leading `#` (e.g. `"2. 字体与行内样式"` or `"^block-id-demo"`).
 */
export function findDocumentAnchorLine(
  markdown: string,
  anchor: string
): number | null {
  const rawNeedle = anchor.trim();
  const needle = rawNeedle.startsWith('#') ? rawNeedle.slice(1).trim() : rawNeedle;
  if (!needle) return null;

  const normalized = markdown.replace(/\r\n?/g, '\n');

  if (needle.startsWith('^')) {
    const blockId = needle.slice(1).trim();
    if (!blockId) return null;

    const frontmatter = parseFrontmatterBlock(normalized);
    const frontmatterEnd = frontmatter ? frontmatter.to : 0;

    const exactRe = new RegExp(`(?:^|\\s)\\^${escapeRegExp(blockId)}\\s*$`);
    const caseInsensitiveRe = new RegExp(
      `(?:^|\\s)\\^${escapeRegExp(blockId)}\\s*$`,
      'i'
    );

    const lines = normalized.split('\n');
    let offset = 0;
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let ciFallbackLine: number | null = null;

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx]!;
      const lineStart = offset;
      offset += lineText.length + 1;

      if (lineStart < frontmatterEnd) continue;

      if (inFence) {
        const closeRe = new RegExp(
          `^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`
        );
        if (closeRe.test(lineText)) {
          inFence = false;
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }

      const fenceMatch = FENCE_OPEN_RE.exec(lineText);
      if (fenceMatch?.[1]) {
        inFence = true;
        fenceChar = fenceMatch[1][0] ?? '`';
        fenceLen = fenceMatch[1].length;
        continue;
      }

      if (exactRe.test(lineText)) {
        return idx + 1;
      }
      if (ciFallbackLine === null && caseInsensitiveRe.test(lineText)) {
        ciFallbackLine = idx + 1;
      }
    }

    return ciFallbackLine;
  }

  const headings = parseMarkdownHeadingsFromString(normalized);
  const lowerNeedle = needle.toLowerCase();

  for (const h of headings) {
    if (h.text.trim().toLowerCase() === lowerNeedle) {
      return h.lineNumber;
    }
  }

  const normalizedNeedle = stripInlineHeadingMarkers(needle).toLowerCase();
  if (normalizedNeedle) {
    for (const h of headings) {
      if (
        stripInlineHeadingMarkers(h.text).toLowerCase() === normalizedNeedle
      ) {
        return h.lineNumber;
      }
    }
  }

  const slugNeedle = normalizedNeedle.replace(/\s+/g, '-');
  if (slugNeedle) {
    for (const h of headings) {
      const hSlug = stripInlineHeadingMarkers(h.text).toLowerCase().replace(/\s+/g, '-');
      if (hSlug === slugNeedle) {
        return h.lineNumber;
      }
    }
  }

  return null;
}

/**
 * Parses Obsidian wikilinks inside a single line of Markdown.
 *
 * Supports `[[target]]`, `[[target|alias]]`, `[[target#heading]]`,
 * `[[target#heading|alias]]`, and same-document anchor links `[[#heading]]`,
 * `[[#heading|alias]]`, `[[#^block-id]]`, `[[#^block-id|alias]]`.
 * Embedded files (`![[...]]`), empty links (`[[]]` / `[[   ]]`) and cross-line
 * syntax are intentionally ignored.
 */
export function parseWikilinksInLine(
  text: string,
  lineFrom: number
): WikilinkMatch[] {
  const matches: WikilinkMatch[] = [];
  const re = /\[\[([^\[\]\n]+?)\]\]/g;
  let match: RegExpExecArray | null = re.exec(text);

  while (match !== null) {
    const raw = match[0];
    const start = match.index;
    const embedded = start > 0 && text[start - 1] === '!';
    const inner = match[1];
    if (!embedded && inner !== undefined) {
      if (inner.trim().length > 0) {
        const pipeIndex = inner.indexOf('|');
        const targetPartRaw =
          pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner;
        const alias =
          pipeIndex >= 0 ? inner.slice(pipeIndex + 1).trim() : '';
        const targetPart = targetPartRaw.trim();

        if (targetPart.length > 0) {
          const hashIndex = targetPart.indexOf('#');
          const target =
            hashIndex >= 0
              ? targetPart.slice(0, hashIndex).trim()
              : targetPart;
          const heading =
            hashIndex >= 0 ? targetPart.slice(hashIndex + 1).trim() : '';

          if (target.length > 0 || heading.length > 0) {
            const displayText =
              target.length === 0 && heading.length > 0
                ? alias || targetPart
                : alias || (heading ? `${target} › ${heading}` : target);
            matches.push({
              from: lineFrom + start,
              to: lineFrom + start + raw.length,
              target,
              heading,
              alias,
              displayText,
              raw,
            });
          }
        }
      }
    }
    match = re.exec(text);
  }

  return matches;
}

/**
 * Normalizes a note title for case-insensitive wikilink existence checks.
 */
export function normalizeWikilinkTitle(title: string): string {
  return title.trim().toLowerCase();
}

function isNodeInsideCode(tree: Tree, pos: number): boolean {
  let node: SyntaxNode | null = tree.resolveInner(pos, 1);
  while (node) {
    if (CODE_NODE_NAMES.has(node.name)) return true;
    node = node.parent;
  }
  return false;
}

/**
 * Returns true when the given document position sits inside inline code,
 * fenced code or an indented code block.
 */
export function isPositionInCode(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  const tree = syntaxTree(state);
  if (isNodeInsideCode(tree, clamped)) return true;
  if (clamped > 0 && isNodeInsideCode(tree, clamped - 1)) return true;
  return false;
}

/**
 * Detects an unclosed `[[query` immediately before the cursor on the same
 * line. Returns null when the cursor is not in a completable wikilink query,
 * inside code, or inside an embedded `![[...` snippet.
 */
export function findWikilinkQueryAtCursor(
  state: EditorState
): WikilinkQuery | null {
  const main = state.selection.main;
  if (!main.empty) return null;

  const head = main.head;
  if (isPositionInCode(state, head)) return null;

  const line = state.doc.lineAt(head);
  const before = state.doc.sliceString(line.from, head);
  const openIndex = before.lastIndexOf('[[');
  if (openIndex < 0) return null;
  if (openIndex > 0 && before[openIndex - 1] === '!') return null;

  const query = before.slice(openIndex + 2);
  if (
    query.includes(']]') ||
    query.includes('|') ||
    query.includes('#') ||
    query.includes('[')
  ) {
    return null;
  }

  return {
    from: line.from + openIndex,
    to: head,
    query,
  };
}

/**
 * Filters note titles for the `[[` completion popup. Matches are
 * case-insensitive, deduplicated and capped at `limit`. A trailing
 * "new note" entry is appended when the query is non-empty and does not
 * match any existing title.
 */
export function getWikilinkCompletionItems(
  query: string,
  noteTitles: readonly string[],
  limit = 6,
  createPrefix: string = DEFAULT_EDITOR_LABELS.wikilinkCreatePrefix
): WikilinkCompletionItem[] {
  const trimmedQuery = query.trim();
  const needle = trimmedQuery.toLowerCase();
  const items: WikilinkCompletionItem[] = [];
  const seen = new Set<string>();

  for (const rawTitle of noteTitles) {
    const title = rawTitle.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    if (needle && !key.includes(needle)) continue;
    if (items.length >= limit) break;
    seen.add(key);
    items.push({ label: title, title, isNew: false });
  }

  if (
    trimmedQuery.length > 0 &&
    !noteTitles.some((title) => normalizeWikilinkTitle(title) === needle)
  ) {
    items.push({
      label: formatWikilinkCreateLabel(createPrefix, trimmedQuery),
      title: trimmedQuery,
      isNew: true,
    });
  }

  return items;
}

function rangeIntersectsSelection(
  state: EditorState,
  from: number,
  to: number
): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

/**
 * Builds Live Preview decorations for Obsidian wikilinks in visible lines.
 */
export function buildWikilinkDecorations(
  options: WikilinkDecorationOptions
): Range<Decoration>[] {
  const { state, visibleRanges, frontmatter, excludedRanges } = options;
  const hasNote = options.hasNote ?? (() => true);
  const decos: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  const visitedLines = new Set<number>();
  let cachedDocText: string | null = null;
  const getDocText = (): string => {
    if (cachedDocText === null) {
      cachedDocText = state.doc.toString();
    }
    return cachedDocText;
  };

  for (const { from, to } of visibleRanges) {
    const startLine = state.doc.lineAt(from).number;
    const endLine = state.doc.lineAt(to).number;

    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber += 1) {
      if (visitedLines.has(lineNumber)) continue;
      visitedLines.add(lineNumber);

      const line = state.doc.line(lineNumber);
      if (
        frontmatter &&
        line.from < frontmatter.to &&
        line.to > frontmatter.from
      ) {
        continue;
      }

      const matches = parseWikilinksInLine(line.text, line.from);
      for (const match of matches) {
        if (
          frontmatter &&
          match.from < frontmatter.to &&
          match.to > frontmatter.from
        ) {
          continue;
        }
        if (
          excludedRanges &&
          excludedRanges.some(
            (range) => match.from < range.to && match.to > range.from
          )
        ) {
          continue;
        }
        if (
          isNodeInsideCode(tree, match.from) ||
          isNodeInsideCode(tree, match.to - 1)
        ) {
          continue;
        }
        if (rangeIntersectsSelection(state, match.from, match.to)) continue;

        const isSameDocAnchor = match.target === '' && match.heading.length > 0;
        const dataTarget = isSameDocAnchor
          ? `#${match.heading}`
          : match.target;
        const exists = isSameDocAnchor
          ? findDocumentAnchorLine(getDocText(), match.heading) !== null
          : hasNote(match.target);
        const className = exists
          ? 'cm-lp-wikilink'
          : 'cm-lp-wikilink cm-lp-wikilink-missing';
        const mark = Decoration.mark({
          class: className,
          attributes: { 'data-wikilink': dataTarget },
        });

        if (match.alias) {
          const raw = match.raw;
          const pipeIndex = raw.indexOf('|');
          const afterPipe = raw.slice(pipeIndex + 1, raw.length - 2);
          const leadingSpaces =
            afterPipe.length - afterPipe.trimStart().length;
          const aliasFrom = match.from + pipeIndex + 1 + leadingSpaces;
          const aliasTo = aliasFrom + match.alias.length;

          if (aliasFrom > match.from) {
            decos.push(Decoration.replace({}).range(match.from, aliasFrom));
          }
          if (aliasTo > aliasFrom) {
            decos.push(mark.range(aliasFrom, aliasTo));
          }
          if (aliasTo < match.to) {
            decos.push(Decoration.replace({}).range(aliasTo, match.to));
          }
        } else {
          const innerFrom = match.from + 2;
          const innerTo = match.to - 2;
          decos.push(Decoration.replace({}).range(match.from, innerFrom));
          if (innerTo > innerFrom) {
            decos.push(mark.range(innerFrom, innerTo));
          }
          decos.push(Decoration.replace({}).range(innerTo, match.to));
        }
      }
    }
  }

  return decos;
}
