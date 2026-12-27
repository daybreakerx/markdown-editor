export type CalloutType =
  | 'note'
  | 'info'
  | 'tip'
  | 'warning'
  | 'danger'
  | 'success'
  | 'question'
  | 'example'
  | 'quote'
  | 'abstract'
  | 'todo'
  | 'bug'
  | 'failure';

export interface ParsedCalloutHeader {
  rawType: string;
  normalizedType: CalloutType;
  fold: '+' | '-' | null;
  title: string;
}

const CALLOUT_TYPE_ALIASES: Readonly<Record<string, CalloutType>> = {
  note: 'note',
  info: 'info',
  tip: 'tip',
  hint: 'tip',
  important: 'tip',
  warning: 'warning',
  caution: 'warning',
  attention: 'warning',
  danger: 'danger',
  error: 'danger',
  success: 'success',
  check: 'success',
  done: 'success',
  question: 'question',
  help: 'question',
  faq: 'question',
  example: 'example',
  quote: 'quote',
  cite: 'quote',
  abstract: 'abstract',
  summary: 'abstract',
  tldr: 'abstract',
  todo: 'todo',
  bug: 'bug',
  failure: 'failure',
  fail: 'failure',
  missing: 'failure',
};

const CALLOUT_HEADER_RE = /^\[!([a-zA-Z0-9_-]+)\]([+-])?(?:[ \t]+(.*))?$/;

export function normalizeCalloutType(rawType: string): CalloutType {
  const key = rawType.trim().toLowerCase();
  return CALLOUT_TYPE_ALIASES[key] ?? 'note';
}

function defaultCalloutTitle(rawType: string): string {
  const trimmed = rawType.trim();
  if (!trimmed) return 'Note';
  return trimmed[0]!.toUpperCase() + trimmed.slice(1).toLowerCase();
}

/**
 * Parses an Obsidian callout header line such as:
 * - `[!note]`
 * - `[!tip]+ Custom Title`
 * - `[!warning]- Collapsed Title`
 */
export function parseCalloutHeaderLine(
  firstLineText: string
): ParsedCalloutHeader | null {
  const trimmed = firstLineText.trim();
  const match = CALLOUT_HEADER_RE.exec(trimmed);
  if (!match?.[1]) return null;

  const rawType = match[1];
  const fold = (match[2] as '+' | '-' | undefined) ?? null;
  const explicitTitle = (match[3] ?? '').trim();

  return {
    rawType,
    normalizedType: normalizeCalloutType(rawType),
    fold,
    title: explicitTitle || defaultCalloutTitle(rawType),
  };
}

/**
 * Minimal Lucide-style SVG path strings (24x24 viewBox) for each CalloutType.
 * Rendered via createElementNS / JSX without external icon dependencies or innerHTML.
 */
export const CALLOUT_ICON_PATHS: Readonly<Record<CalloutType, readonly string[]>> = {
  note: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'],
  info: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z', 'M12 16v-4', 'M12 8h.01'],
  tip: [
    'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z',
  ],
  warning: [
    'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z',
    'M12 9v4',
    'M12 17h.01',
  ],
  danger: ['M13 2 3 14h9l-1 8 10-12h-9l1-8Z'],
  success: ['M20 6 9 17l-5-5'],
  question: [
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z',
    'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3',
    'M12 17h.01',
  ],
  example: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
  quote: [
    'M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1Z',
    'M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1Z',
  ],
  abstract: [
    'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2',
    'M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v0a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2Z',
    'M9 12h6',
    'M9 16h6',
  ],
  todo: [
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z',
    'm9 12 2 2 4-4',
  ],
  bug: [
    'm8 2 1.88 1.88',
    'M14.12 3.88 16 2',
    'M9 7.13v-1a3.003 3.003 0 1 1 6 0v1',
    'M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6Z',
    'M12 20v-9',
    'M6.53 9C4.6 8.8 3 7.1 3 5',
    'M6 13H2',
    'M3 21c0-2.1 1.7-3.9 3.8-4',
    'M20.97 5c0 2.1-1.6 3.8-3.5 4',
    'M22 13h-4',
    'M17.2 17c2.1.1 3.8 1.9 3.8 4',
  ],
  failure: ['M18 6 6 18', 'm6 6 12 12'],
};

/**
 * Strips leading blockquote markers (`> `) from raw blockquote lines and
 * parses a Callout header + body markdown string.
 */
export function parseCalloutFromBlockquoteText(rawBlockquote: string): {
  header: ParsedCalloutHeader;
  bodyMarkdown: string;
} | null {
  const lines = rawBlockquote.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length === 0) return null;

  const strippedLines = lines.map((line) => line.replace(/^[ \t]*>[ \t]?/, ''));
  const firstLine = strippedLines[0] ?? '';
  const header = parseCalloutHeaderLine(firstLine);
  if (!header) return null;

  const bodyMarkdown = strippedLines.slice(1).join('\n').trim();
  return { header, bodyMarkdown };
}

/**
 * Creates a safe inline SVG icon element for a CalloutType.
 */
export function createCalloutIconElement(
  type: CalloutType,
  targetDocument: Document = document
): SVGSVGElement {
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = targetDocument.createElementNS(svgNs, 'svg');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of CALLOUT_ICON_PATHS[type]) {
    const path = targetDocument.createElementNS(svgNs, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}
