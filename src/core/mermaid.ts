const MERMAID_CACHE_MAX_SIZE = 100;
const mermaidSvgCache = new Map<string, string>();
const inFlightRenders = new Map<string, Promise<string>>();

const DISALLOWED_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'link',
  'base',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
]);

const URL_ATTRS = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
]);

function normalizeMermaidSource(source: string): string {
  return source.replace(/\r\n?/g, '\n').trim();
}

function getCachedSvg(key: string): string | undefined {
  const hit = mermaidSvgCache.get(key);
  if (hit !== undefined) {
    // LRU promotion
    mermaidSvgCache.delete(key);
    mermaidSvgCache.set(key, hit);
  }
  return hit;
}

function setCachedSvg(key: string, svg: string): void {
  if (mermaidSvgCache.has(key)) {
    mermaidSvgCache.delete(key);
  } else if (mermaidSvgCache.size >= MERMAID_CACHE_MAX_SIZE) {
    const oldestKey = mermaidSvgCache.keys().next().value;
    if (oldestKey !== undefined) {
      mermaidSvgCache.delete(oldestKey);
    }
  }
  mermaidSvgCache.set(key, svg);
}

/**
 * Clears the in-memory LRU cache of rendered Mermaid SVGs.
 */
export function clearMermaidCache(): void {
  mermaidSvgCache.clear();
  inFlightRenders.clear();
}

/**
 * Lazily loads `pele/lazy` and renders a Mermaid diagram to SVG string with LRU caching.
 */
export async function renderMermaidSvg(source: string): Promise<string> {
  const normalized = normalizeMermaidSource(source);
  if (!normalized) {
    throw new Error('Empty Mermaid diagram');
  }

  const cached = getCachedSvg(normalized);
  if (cached !== undefined) {
    return cached;
  }

  const existing = inFlightRenders.get(normalized);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const { renderAsync } = await import('pele/lazy');
    const result = await renderAsync(normalized);
    if (!result || typeof result.svg !== 'string' || !result.svg.trim()) {
      throw new Error('Mermaid renderer returned empty SVG');
    }
    setCachedSvg(normalized, result.svg);
    return result.svg;
  })();

  inFlightRenders.set(normalized, promise);
  try {
    return await promise;
  } finally {
    inFlightRenders.delete(normalized);
  }
}

function isSafeSvgHref(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  return /^https?:\/\/[^\s]+$/i.test(trimmed);
}

function sanitizeSvgStyle(styleValue: string): string {
  // Strip CSS comments, expression(), behavior:, @import, and any url(...) that is not an internal #id reference
  return styleValue
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/behavior\s*:[^;]*;?/gi, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\s*\(\s*(?:['"]\s*)?(?!#)[^)]*\)/gi, 'none');
}

function sanitizeSvgSubtree(element: Element): void {
  const children = Array.from(element.children);
  for (const child of children) {
    const tag = (child.localName || child.tagName).toLowerCase();
    if (DISALLOWED_SVG_TAGS.has(tag)) {
      child.remove();
      continue;
    }
    if (tag === 'style' && child.textContent) {
      child.textContent = sanitizeSvgStyle(child.textContent);
    }
    sanitizeSvgSubtree(child);
  }

  for (const attr of Array.from(element.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith('on') || name === 'srcdoc') {
      element.removeAttribute(attr.name);
      continue;
    }
    if (URL_ATTRS.has(name) || name.endsWith(':href')) {
      if (!isSafeSvgHref(attr.value)) {
        element.removeAttribute(attr.name);
      }
      continue;
    }
    if (name === 'style') {
      const cleaned = sanitizeSvgStyle(attr.value);
      if (cleaned !== attr.value) {
        element.setAttribute(attr.name, cleaned);
      }
    }
  }
}

/**
 * Safely parses an SVG string using DOMParser (`image/svg+xml`), strips scripts,
 * foreignObject, event handlers, and unsafe links, and returns an imported SVGElement.
 * Never uses `innerHTML`.
 */
export function sanitizeSvgToElement(
  svgMarkup: string,
  targetDocument: Document = document
): SVGSVGElement | null {
  if (!svgMarkup || typeof DOMParser === 'undefined') return null;

  const parser = new DOMParser();
  const parsed = parser.parseFromString(svgMarkup, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) {
    return null;
  }

  const root = parsed.documentElement;
  if (!root || (root.localName || root.tagName).toLowerCase() !== 'svg') {
    return null;
  }

  sanitizeSvgSubtree(root);

  try {
    return targetDocument.importNode(root, true) as unknown as SVGSVGElement;
  } catch {
    return null;
  }
}
