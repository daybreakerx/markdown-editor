import {
  HighlightStyle,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import type { Extension } from '@codemirror/state';
import type { Parser } from '@lezer/common';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';

export interface HighlightToken {
  text: string;
  className?: string;
}

const TOKEN_STYLE_SPECS = [
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.operatorKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
    ],
    class: 'dme-tok-keyword',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.character],
    class: 'dme-tok-string',
  },
  {
    tag: [tags.number, tags.integer, tags.float],
    class: 'dme-tok-number',
  },
  {
    tag: [tags.bool, tags.null, tags.atom],
    class: 'dme-tok-bool',
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    class: 'dme-tok-comment',
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.definition(tags.function(tags.variableName)),
    ],
    class: 'dme-tok-function',
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
    class: 'dme-tok-type',
  },
  {
    tag: [tags.propertyName, tags.attributeName],
    class: 'dme-tok-property',
  },
  {
    tag: [tags.operator, tags.compareOperator, tags.logicOperator],
    class: 'dme-tok-operator',
  },
  {
    tag: [tags.regexp, tags.escape],
    class: 'dme-tok-regexp',
  },
  {
    tag: [tags.meta, tags.processingInstruction, tags.annotation],
    class: 'dme-tok-meta',
  },
  {
    tag: [tags.punctuation, tags.bracket, tags.separator],
    class: 'dme-tok-punctuation',
  },
  {
    tag: [tags.variableName, tags.self],
    class: 'dme-tok-variable',
  },
];

/**
 * CodeMirror HighlightStyle mapping Lezer tags to `--dme-*` themed CSS classes.
 */
export const dmeHighlightStyle = HighlightStyle.define(TOKEN_STYLE_SPECS);

const dmeTagHighlighter = tagHighlighter(TOKEN_STYLE_SPECS);

/**
 * CodeMirror extension enabling syntax highlighting for fenced code blocks.
 */
export function createCodeHighlightExtension(): Extension {
  return syntaxHighlighting(dmeHighlightStyle);
}

/**
 * Exposed language descriptions for `@codemirror/lang-markdown`'s lazy `codeLanguages` option.
 */
export const codeLanguageDescriptions: readonly LanguageDescription[] =
  languages;

const LANG_ALIAS_OVERRIDES: Readonly<Record<string, string>> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  rs: 'rust',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  yml: 'yaml',
  md: 'markdown',
  'c++': 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  h: 'c',
  hpp: 'cpp',
};

const parserCache = new Map<string, Parser | null>();
const inFlightParsers = new Map<string, Promise<Parser | null>>();

function normalizeLanguageKey(langName: string): string {
  const firstToken = langName.trim().split(/[\s,{]/)[0]?.toLowerCase() ?? '';
  if (!firstToken) return '';
  return LANG_ALIAS_OVERRIDES[firstToken] ?? firstToken;
}

/**
 * Lazily loads a Lezer `Parser` for the given fenced code language name.
 * Never loads any language package until a matching language is requested.
 */
export async function loadLanguageParser(
  langName: string
): Promise<Parser | null> {
  const key = normalizeLanguageKey(langName);
  if (!key) return null;

  if (parserCache.has(key)) {
    return parserCache.get(key) ?? null;
  }

  const pending = inFlightParsers.get(key);
  if (pending) return pending;

  const desc = LanguageDescription.matchLanguageName(languages, key, true);
  if (!desc) {
    parserCache.set(key, null);
    return null;
  }

  const promise = desc
    .load()
    .then((support) => {
      const parser = support.language.parser;
      parserCache.set(key, parser);
      return parser;
    })
    .catch(() => {
      parserCache.set(key, null);
      return null;
    });

  inFlightParsers.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlightParsers.delete(key);
  }
}

/**
 * Synchronously returns a cached Lezer parser if already loaded.
 */
export function getCachedLanguageParser(langName: string): Parser | null | undefined {
  const key = normalizeLanguageKey(langName);
  if (!key) return null;
  return parserCache.get(key);
}

/**
 * Tokenizes source code with a Lezer parser + `highlightTree` into contiguous
 * plain-text / className spans for pure React rendering (zero dangerouslySetInnerHTML).
 */
export function highlightCodeWithParser(
  code: string,
  parser: Parser
): HighlightToken[] {
  if (!code) return [];
  const tree = parser.parse(code);
  const tokens: HighlightToken[] = [];
  let cursor = 0;

  highlightTree(tree, dmeTagHighlighter, (from, to, classes) => {
    if (from > cursor) {
      tokens.push({ text: code.slice(cursor, from) });
    }
    if (to > from) {
      tokens.push({
        text: code.slice(from, to),
        className: classes || undefined,
      });
    }
    cursor = Math.max(cursor, to);
  });

  if (cursor < code.length) {
    tokens.push({ text: code.slice(cursor) });
  }

  return tokens;
}
