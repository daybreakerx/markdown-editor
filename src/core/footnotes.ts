export interface FootnoteDefinition {
  id: string;
  content: string;
  from: number;
  to: number;
  markerFrom: number;
  markerTo: number;
  contentFrom: number;
  lineNumber: number;
}

export interface FootnoteRefMatch {
  id: string;
  from: number;
  to: number;
}

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const FOOTNOTE_DEF_RE = /^([ ]{0,3})(\[\^([^\]\s]+)\]:)([ \t]*)(.*)$/;
const CONTINUATION_RE = /^(?: {2,}|\t)/;

/**
 * Parses GFM/Obsidian footnote definitions (`[^id]: content`) across a document,
 * including optional indented continuation lines, while skipping YAML
 * Frontmatter and fenced code blocks.
 */
export function parseFootnoteDefinitions(
  docText: string,
  frontmatterEnd = 0
): FootnoteDefinition[] {
  const definitions: FootnoteDefinition[] = [];

  interface LineInfo {
    text: string;
    from: number;
    to: number;
    lineNumber: number;
  }

  const lines: LineInfo[] = [];
  let cursor = 0;
  let lineNumber = 1;
  while (cursor <= docText.length) {
    const nl = docText.indexOf('\n', cursor);
    const end = nl === -1 ? docText.length : nl;
    const raw = docText.slice(cursor, end);
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    lines.push({ text, from: cursor, to: end, lineNumber });
    if (nl === -1) break;
    cursor = nl + 1;
    lineNumber += 1;
  }

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.from < frontmatterEnd) {
      i += 1;
      continue;
    }

    if (inFence) {
      const closeRe = new RegExp(
        `^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`
      );
      if (closeRe.test(line.text)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      i += 1;
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line.text);
    if (fenceMatch?.[1]) {
      inFence = true;
      fenceChar = fenceMatch[1][0] ?? '`';
      fenceLen = fenceMatch[1].length;
      i += 1;
      continue;
    }

    const match = FOOTNOTE_DEF_RE.exec(line.text);
    if (!match || !match[2] || !match[3]) {
      i += 1;
      continue;
    }

    const leadSpaces = match[1] ?? '';
    const marker = match[2];
    const id = match[3];
    const gap = match[4] ?? '';
    const firstContent = match[5] ?? '';

    const markerFrom = line.from + leadSpaces.length;
    const markerTo = markerFrom + marker.length;
    const contentFrom = markerTo + gap.length;

    const contentParts: string[] = [];
    if (firstContent.length > 0) {
      contentParts.push(firstContent);
    }

    let lastLineIdx = i;
    let j = i + 1;
    while (j < lines.length) {
      const nextLine = lines[j]!;
      if (nextLine.text.trim().length === 0) {
        // Look ahead: only consume blank line if followed by an indented continuation line
        let k = j + 1;
        while (k < lines.length && lines[k]!.text.trim().length === 0) {
          k += 1;
        }
        if (k < lines.length && CONTINUATION_RE.test(lines[k]!.text)) {
          contentParts.push('');
          j += 1;
          continue;
        }
        break;
      }
      if (CONTINUATION_RE.test(nextLine.text)) {
        const dedented = nextLine.text.replace(/^(?: {1,4}|\t)/, '');
        contentParts.push(dedented);
        lastLineIdx = j;
        j += 1;
        continue;
      }
      break;
    }

    definitions.push({
      id,
      content: contentParts.join('\n').trim(),
      from: line.from,
      to: lines[lastLineIdx]!.to,
      markerFrom,
      markerTo,
      contentFrom,
      lineNumber: line.lineNumber,
    });

    i = lastLineIdx + 1;
  }

  return definitions;
}

/**
 * Finds inline footnote references (`[^id]`) on a single line while skipping
 * escaped `\[^`, inline code backticks, and a footnote definition marker
 * (`[^id]:`) at the start of the line.
 */
export function parseFootnoteRefsInLine(
  lineText: string,
  lineFrom: number
): FootnoteRefMatch[] {
  const matches: FootnoteRefMatch[] = [];
  const len = lineText.length;

  // Skip leading definition marker `[^id]:` if present on this line
  let startOffset = 0;
  const defMatch = FOOTNOTE_DEF_RE.exec(lineText);
  if (defMatch && defMatch[2]) {
    startOffset = (defMatch[1]?.length ?? 0) + defMatch[2].length;
  }

  let i = startOffset;
  while (i < len) {
    const ch = lineText[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < len && lineText[i + tickLen] === '`') {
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

    if (ch === '[' && lineText[i + 1] === '^') {
      // Avoid matching `[[...]]` wikilinks (e.g. `[[#^block-id]]`)
      if (i > 0 && lineText[i - 1] === '[') {
        i += 1;
        continue;
      }
      const closeBracket = lineText.indexOf(']', i + 2);
      if (closeBracket > i + 2) {
        const id = lineText.slice(i + 2, closeBracket);
        // Valid footnote ID: no whitespace, no nested brackets
        if (id.length > 0 && !/[\s\[\]]/.test(id)) {
          matches.push({
            id,
            from: lineFrom + i,
            to: lineFrom + closeBracket + 1,
          });
          i = closeBracket + 1;
          continue;
        }
      }
    }

    i += 1;
  }

  return matches;
}
