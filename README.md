# @daybreakerx/markdown-editor

Obsidian-style Live Preview and XSS-safe Reading Mode Markdown editor built on CodeMirror 6, Lezer, and React 19.

## Features

- **Live Preview (`mode="live"`)**: AST-driven inline & block rendering (headings, bold/italic/strike/code, `==highlight==`, interactive task checkboxes, YAML frontmatter properties card, heading folding, `[[wikilinks]]` with completion, inline images, blockquotes, horizontal rules, formatting shortcuts).
- **Reading Mode (`mode="reading"`)**: Pure React AST rendering via `@lezer/markdown` with zero `dangerouslySetInnerHTML` and full parity with Live Preview.
- **Themeable via CSS Variables**: Customize with `--dme-*` variables to fit light, dark, or sticky-note paper themes.

## Usage

```tsx
import { ObsidianMarkdownEditor } from '@daybreakerx/markdown-editor';
import '@daybreakerx/markdown-editor/styles.css';
```

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) (`LicenseRef-MITNC-1.0`) — MIT-style permissions for everyone except Anthropic, PBC, its affiliates, and its automated crawlers or training pipelines. Independent third-party users remain free to use this package with their own chosen tools.
