import type { KatexOptions } from 'katex';

export interface InlineMathMatch {
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
  tex: string;
}

export interface BlockMathMatch {
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
  tex: string;
}

export const KATEX_SAFE_OPTIONS: Readonly<KatexOptions> = {
  throwOnError: false,
  strict: false,
  trust: false,
  maxExpand: 200,
  maxSize: 100,
};

/**
 * Finds inline `$...$` LaTeX math expressions on a single line.
 * - Skips backtick inline code spans
 * - Skips escaped `\$`
 * - Skips double `$$`
 * - Disallows whitespace immediately after opening `$` or immediately before closing `$`
 *   (prevents currency expressions like `$100 and $200` from matching)
 * - Disallows ASCII digit immediately following closing `$`
 */
export function parseInlineMathInLine(
  lineText: string,
  lineFrom: number
): InlineMathMatch[] {
  const matches: InlineMathMatch[] = [];
  const len = lineText.length;
  let i = 0;

  while (i < len) {
    const ch = lineText[i];

    // Skip escaped characters
    if (ch === '\\') {
      i += 2;
      continue;
    }

    // Skip inline code spans (`...`, ``...``, etc.)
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

    if (ch === '$') {
      // Skip `$$` (block math delimiter)
      if (lineText[i + 1] === '$') {
        i += 2;
        while (i < len && lineText[i] === '$') i += 1;
        continue;
      }

      const contentStart = i + 1;
      if (contentStart >= len) break;

      const firstChar = lineText[contentStart];
      // Opening `$` cannot be followed by whitespace
      if (!firstChar || /\s/.test(firstChar)) {
        i += 1;
        continue;
      }

      // Find closing `$` on the same line
      let j = contentStart;
      let foundEnd = -1;
      while (j < len) {
        if (lineText[j] === '\\') {
          j += 2;
          continue;
        }
        if (lineText[j] === '`') {
          let tickLen = 1;
          while (j + tickLen < len && lineText[j + tickLen] === '`') {
            tickLen += 1;
          }
          const closer = '`'.repeat(tickLen);
          const closeIdx = lineText.indexOf(closer, j + tickLen);
          if (closeIdx !== -1) {
            j = closeIdx + tickLen;
            continue;
          }
          j += tickLen;
          continue;
        }
        if (lineText[j] === '$') {
          // Cannot be `$$`
          if (lineText[j + 1] === '$') {
            break;
          }
          const prevChar = lineText[j - 1];
          const nextChar = lineText[j + 1];
          // Closing `$` cannot be preceded by whitespace, and cannot be followed by a digit
          if (
            prevChar &&
            !/\s/.test(prevChar) &&
            (!nextChar || !/[0-9]/.test(nextChar))
          ) {
            foundEnd = j;
            break;
          }
          // Not a valid closing `$`, abort this candidate
          break;
        }
        j += 1;
      }

      if (foundEnd !== -1 && foundEnd > contentStart) {
        const tex = lineText.slice(contentStart, foundEnd);
        if (tex.trim().length > 0) {
          matches.push({
            from: lineFrom + i,
            to: lineFrom + foundEnd + 1,
            contentFrom: lineFrom + contentStart,
            contentTo: lineFrom + foundEnd,
            tex,
          });
          i = foundEnd + 1;
          continue;
        }
      }
    }

    i += 1;
  }

  return matches;
}

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

/**
 * Finds block-level `$$...$$` math blocks across a document (both single-line
 * `$$E = mc^2$$` and multi-line `$$\n...\n$$`), skipping YAML Frontmatter and
 * fenced code blocks.
 */
export function parseBlockMathInDoc(
  docText: string,
  frontmatterEnd = 0
): BlockMathMatch[] {
  const matches: BlockMathMatch[] = [];
  const len = docText.length;

  let offset = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  let inMath = false;
  let mathStart = 0;
  let mathContentStart = 0;

  while (offset <= len) {
    const nl = docText.indexOf('\n', offset);
    const lineEnd = nl === -1 ? len : nl;
    const rawLine = docText.slice(offset, lineEnd);
    const lineText = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const trimmed = lineText.trim();

    if (offset < frontmatterEnd) {
      if (nl === -1) break;
      offset = nl + 1;
      continue;
    }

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

    if (!inMath) {
      const fenceMatch = FENCE_OPEN_RE.exec(lineText);
      if (fenceMatch?.[1]) {
        inFence = true;
        fenceChar = fenceMatch[1][0] ?? '`';
        fenceLen = fenceMatch[1].length;
        if (nl === -1) break;
        offset = nl + 1;
        continue;
      }

      // Single-line `$$...$$`
      if (
        trimmed.startsWith('$$') &&
        trimmed.endsWith('$$') &&
        trimmed.length > 4
      ) {
        const inner = trimmed.slice(2, -2).trim();
        if (inner.length > 0 && !inner.includes('$$')) {
          const leadSpaces = lineText.indexOf('$$');
          const contentFrom = offset + leadSpaces + 2;
          const closeIdx = lineText.lastIndexOf('$$');
          matches.push({
            from: offset,
            to: lineEnd,
            contentFrom,
            contentTo: offset + closeIdx,
            tex: inner,
          });
        }
        if (nl === -1) break;
        offset = nl + 1;
        continue;
      }

      // Opening `$$` line for multi-line block math
      if (/^[ \t]{0,3}\$\$[ \t]*$/.test(lineText)) {
        inMath = true;
        mathStart = offset;
        mathContentStart = nl === -1 ? lineEnd : nl + 1;
        if (nl === -1) break;
        offset = nl + 1;
        continue;
      }
    } else {
      // Closing `$$` line
      if (/^[ \t]{0,3}\$\$[ \t]*$/.test(lineText)) {
        const contentEnd = offset > mathContentStart ? offset - 1 : offset;
        const tex = docText.slice(mathContentStart, contentEnd).trim();
        if (tex.length > 0) {
          matches.push({
            from: mathStart,
            to: lineEnd,
            contentFrom: mathContentStart,
            contentTo: contentEnd,
            tex,
          });
        }
        inMath = false;
        if (nl === -1) break;
        offset = nl + 1;
        continue;
      }
    }

    if (nl === -1) break;
    offset = nl + 1;
  }

  return matches;
}

function sanitizeKatexTree(root: HTMLElement): void {
  const disallowed = root.querySelectorAll(
    'script, iframe, object, embed, foreignobject'
  );
  for (const el of Array.from(disallowed)) {
    el.remove();
  }
  const all = root.querySelectorAll('*');
  for (const el of Array.from(all)) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === 'href' || name === 'xlink:href' || name === 'src') &&
        !/^(https?:\/\/|#)/i.test(attr.value.trim())
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
}

let katexLoaderPromise: Promise<typeof import('katex')> | null = null;
let katexCssPromise: Promise<unknown> | null = null;

async function loadKatex(): Promise<typeof import('katex')> {
  if (typeof document !== 'undefined' && !katexCssPromise) {
    // @ts-expect-error CSS side-effect import resolved by host bundler (e.g. Vite)
    katexCssPromise = import('katex/dist/katex.min.css').catch(() => {});
  }
  if (!katexLoaderPromise) {
    katexLoaderPromise = import('katex');
  }
  const [mod] = await Promise.all([
    katexLoaderPromise,
    katexCssPromise ?? Promise.resolve(),
  ]);
  return mod;
}

/**
 * Lazily loads KaTeX (awaiting both KaTeX runtime and CSS) and renders LaTeX
 * into a safe detached DOM element.
 * Enforces `trust: false`, `throwOnError: false`, `strict: false`, `maxExpand: 200`, `maxSize: 100`.
 */
export async function renderKatexToElement(
  tex: string,
  displayMode: boolean,
  targetDocument: Document = document
): Promise<HTMLElement> {
  const mod = await loadKatex();
  const katex =
    (mod as unknown as { default?: typeof import('katex') }).default ?? mod;
  const container = targetDocument.createElement(displayMode ? 'div' : 'span');
  container.className = displayMode
    ? 'dme-katex-display'
    : 'dme-katex-inline';
  katex.render(tex, container, {
    ...KATEX_SAFE_OPTIONS,
    displayMode,
  });
  sanitizeKatexTree(container);
  return container;
}
