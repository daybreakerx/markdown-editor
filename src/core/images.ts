export type ImageSyntax = 'markdown' | 'wiki';

export interface ImageMatch {
  from: number;
  to: number;
  src: string;
  alt: string;
  width?: number;
  syntax: ImageSyntax;
}

const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i;

/**
 * Safe direct image URLs: only http(s):// and raster data:image/* (png/jpeg/jpg/webp/gif).
 * `data:image/svg+xml` is explicitly excluded by default to prevent SVG script execution.
 */
export const DIRECT_RASTER_IMAGE_SRC_RE =
  /^(?:https?:\/\/|data:image\/(?:png|jpeg|jpg|webp|gif);)/i;

const SVG_DATA_IMAGE_SRC_RE = /^data:image\/svg\+xml[;,]/i;

const RESOLVED_SAFE_SCHEME_RE =
  /^(?:https?:\/\/|blob:|asset:\/\/|file:\/\/|\/(?!\/)|data:image\/(?:png|jpeg|jpg|webp|gif);)/i;

export function isSvgDataImageSrc(src: string): boolean {
  return SVG_DATA_IMAGE_SRC_RE.test(src.trim());
}

/**
 * Checks whether an un-resolved image `src` can be rendered directly in an `<img>`.
 * Disallows `data:image/svg+xml` unless `allowSvgImages` is explicitly `true`.
 */
export function isAllowedDirectImageSrc(
  src: string,
  allowSvgImages = false
): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (DIRECT_RASTER_IMAGE_SRC_RE.test(trimmed)) return true;
  if (allowSvgImages && SVG_DATA_IMAGE_SRC_RE.test(trimmed)) return true;
  return false;
}

/**
 * Checks whether a URL returned by `resolveImageSrc` is safe to assign to `<img src>`.
 * Rejects `javascript:`, `data:text/html`, and `data:image/svg+xml` (unless `allowSvgImages` is `true`).
 */
export function isAllowedResolvedImageSrc(
  url: string,
  allowSvgImages = false
): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (SVG_DATA_IMAGE_SRC_RE.test(trimmed)) {
    return allowSvgImages;
  }
  return RESOLVED_SAFE_SCHEME_RE.test(trimmed);
}

function isImageExtension(path: string): boolean {
  return IMAGE_EXTENSION_RE.test(path);
}

function parseWikiWidth(raw: string): number | undefined {
  const match = /^(\d+)(?:x\d+)?$/i.exec(raw.trim());
  if (!match?.[1]) return undefined;
  const width = Number.parseInt(match[1], 10);
  return Number.isFinite(width) && width > 0 ? width : undefined;
}

interface ParsedMarkdownImage {
  end: number;
  src: string;
  alt: string;
}

/**
 * Parses a standard Markdown image (`![alt](path)`) starting at `start`
 * (where `text[start] === "!"` and `text[start + 1] === "["`).
 * Returns null for unclosed brackets/parentheses or empty destinations.
 */
function parseMarkdownImageAt(
  text: string,
  start: number
): ParsedMarkdownImage | null {
  const altStart = start + 2;
  const closeBracket = text.indexOf(']', altStart);
  if (closeBracket < 0) return null;

  const openParen = closeBracket + 1;
  if (text[openParen] !== '(') return null;

  let depth = 1;
  let inAngle = false;
  let closeParen = -1;
  for (let i = openParen + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (inAngle) {
      if (ch === '>') inAngle = false;
      continue;
    }
    if (ch === '<') {
      inAngle = true;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen < 0) return null;

  const content = text.slice(openParen + 1, closeParen).trim();
  if (!content) return null;

  let src: string;
  if (content.startsWith('<')) {
    const closeAngle = content.indexOf('>');
    if (closeAngle < 0) return null;
    src = content.slice(1, closeAngle).trim();
  } else {
    const whitespace = content.search(/\s/);
    src = whitespace >= 0 ? content.slice(0, whitespace) : content;
  }
  if (!src) return null;

  return {
    end: closeParen + 1,
    src,
    alt: text.slice(altStart, closeBracket).trim(),
  };
}

/**
 * Parses inline image references inside a single line of Markdown.
 *
 * Supports:
 * - Standard Markdown images: `![alt](path)`, `![alt](<path with spaces>)`
 * - Obsidian image embeds: `![[path]]`, `![[path|width]]` (only when `path`
 *   ends with a common image extension, case-insensitive)
 */
export function parseImagesInLine(
  text: string,
  lineFrom: number
): ImageMatch[] {
  const matches: ImageMatch[] = [];
  let i = 0;

  while (i < text.length) {
    if (text[i] !== '!') {
      i += 1;
      continue;
    }

    // 1. Obsidian embed: ![[path]] / ![[path|width]]
    if (text.startsWith('![[', i)) {
      const close = text.indexOf(']]', i + 3);
      if (close >= 0) {
        const inner = text.slice(i + 3, close);
        const pipeIndex = inner.indexOf('|');
        const pathRaw = pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner;
        const widthRaw = pipeIndex >= 0 ? inner.slice(pipeIndex + 1) : '';
        const src = pathRaw.trim();

        if (src && isImageExtension(src)) {
          const width = pipeIndex >= 0 ? parseWikiWidth(widthRaw) : undefined;
          const match: ImageMatch = {
            from: lineFrom + i,
            to: lineFrom + close + 2,
            src,
            alt: '',
            syntax: 'wiki',
          };
          if (width !== undefined) match.width = width;
          matches.push(match);
        }
        i = close + 2;
        continue;
      }
      i += 1;
      continue;
    }

    // 2. Standard Markdown image: ![alt](path)
    if (text[i + 1] === '[') {
      const parsed = parseMarkdownImageAt(text, i);
      if (parsed) {
        matches.push({
          from: lineFrom + i,
          to: lineFrom + parsed.end,
          src: parsed.src,
          alt: parsed.alt,
          syntax: 'markdown',
        });
        i = parsed.end;
        continue;
      }
    }

    i += 1;
  }

  return matches;
}
