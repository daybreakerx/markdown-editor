export interface ObsidianCommentRange {
  from: number;
  to: number;
  multiline: boolean;
}

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

/**
 * Finds Obsidian `%%...%%` comment ranges (both single-line and multi-line)
 * across a document while skipping YAML Frontmatter, fenced code blocks,
 * inline code spans, and escaped `\%%`.
 */
export function parseObsidianCommentsInDoc(
  docText: string,
  frontmatterEnd = 0
): ObsidianCommentRange[] {
  const ranges: ObsidianCommentRange[] = [];
  const len = docText.length;

  let offset = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  let inComment = false;
  let commentStart = 0;

  while (offset < len) {
    const nl = docText.indexOf('\n', offset);
    const lineEnd = nl === -1 ? len : nl;
    const rawLine = docText.slice(offset, lineEnd);
    const lineText = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    if (offset < frontmatterEnd) {
      if (nl === -1) break;
      offset = nl + 1;
      continue;
    }

    if (!inComment) {
      if (inFence) {
        const closeRe = new RegExp(
          `^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`
        );
        if (closeRe.test(lineText)) {
          inFence = false;
          fenceChar = '';
          fenceLen = 0;
        }
        if (nl === -1) break;
        offset = nl + 1;
        continue;
      }

      const fenceMatch = FENCE_OPEN_RE.exec(lineText);
      if (fenceMatch?.[1]) {
        inFence = true;
        fenceChar = fenceMatch[1][0] ?? '`';
        fenceLen = fenceMatch[1].length;
        if (nl === -1) break;
        offset = nl + 1;
        continue;
      }
    }

    let i = 0;
    const lineLen = lineText.length;
    while (i < lineLen) {
      const ch = lineText[i];

      if (ch === '\\') {
        i += 2;
        continue;
      }

      if (!inComment && ch === '`') {
        let tickLen = 1;
        while (i + tickLen < lineLen && lineText[i + tickLen] === '`') {
          tickLen += 1;
        }
        const closer = '`'.repeat(tickLen);
        const closeIdx = lineText.indexOf(closer, i + tickLen);
        if (closeIdx !== -1) {
          i = closeIdx + tickLen;
        } else {
          i += tickLen;
        }
        continue;
      }

      if (ch === '%' && lineText[i + 1] === '%') {
        if (!inComment) {
          inComment = true;
          commentStart = offset + i;
          i += 2;
          continue;
        } else {
          const commentEnd = offset + i + 2;
          const multiline = docText.slice(commentStart, commentEnd).includes('\n');
          ranges.push({
            from: commentStart,
            to: commentEnd,
            multiline,
          });
          inComment = false;
          i += 2;
          continue;
        }
      }

      i += 1;
    }

    if (nl === -1) break;
    offset = nl + 1;
  }

  return ranges;
}

/**
 * Strips all valid Obsidian `%%...%%` comments from text while preserving every
 * `\n` newline character so 1-based line numbers (`data-source-line`) remain
 * 100% aligned with the original document.
 *
 * Lines that contained comments and become whitespace-only after stripping are
 * cleared to empty lines so Markdown parsers do not emit empty paragraphs or
 * indented code blocks.
 */
export function stripObsidianCommentsPreservingLines(
  text: string,
  frontmatterEnd = 0
): string {
  const ranges = parseObsidianCommentsInDoc(text, frontmatterEnd);
  if (ranges.length === 0) return text;

  const out: string[] = [];
  let cursor = 0;

  for (const range of ranges) {
    if (range.from > cursor) {
      out.push(text.slice(cursor, range.from));
    }
    const commentText = text.slice(range.from, range.to);
    for (let i = 0; i < commentText.length; i += 1) {
      if (commentText[i] === '\n') {
        out.push('\n');
      }
    }
    cursor = range.to;
  }

  if (cursor < text.length) {
    out.push(text.slice(cursor));
  }

  const joined = out.join('');

  // Clear whitespace-only lines that were touched by comment removal
  // so 4+ leftover spaces cannot accidentally form an indented CodeBlock.
  const touchedLines = new Set<number>();
  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') lineStarts.push(i + 1);
  }
  const offsetToLineIdx = (off: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid]! <= off) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return Math.max(0, lo - 1);
  };

  for (const range of ranges) {
    const startIdx = offsetToLineIdx(range.from);
    const endIdx = offsetToLineIdx(Math.max(range.from, range.to - 1));
    for (let ln = startIdx; ln <= endIdx; ln += 1) {
      touchedLines.add(ln);
    }
  }

  const lines = joined.split('\n');
  for (const ln of touchedLines) {
    if (ln < lines.length && /^[ \t]+$/.test(lines[ln]!)) {
      lines[ln] = '';
    }
  }
  return lines.join('\n');
}
