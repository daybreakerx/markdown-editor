# `@daybreakerx/markdown-editor` v0.1.0 实现规范

> 本文件为阶段 1 云端实现规范，上游参考代码已置入 `reference/daynote/`（实现并完成测试迁移后请删除 `reference/` 目录）。

## 1. 导出入口

- `.`（`src/index.ts`）：重导出 `/react` 与常用 `/core` API、类型。
- `/core`（`src/core/index.ts`）：纯 CodeMirror 6 扩展与 Lezer 解析辅助（框架无关）。
- `/react`（`src/react/index.ts`）：`<ObsidianMarkdownEditor />`、`<MarkdownReadingView />` 及相关 Props/Handle 类型。
- `/styles.css`（`src/styles.css` → `dist/styles.css`）：全部基于 `--dme-*` CSS Variables 的样式。

## 2. 功能矩阵（对齐 `DayNote` 桌面端 + 纯阅读模式）

| 能力模块 | 实时预览（`live`） | 纯阅读（`reading`） | 安全与交互要求 |
| --- | --- | --- | --- |
| 标题 H1–H6 | 光标离行隐藏 `#`，按层级缩放 | `<h1>`–`<h6>` | Lezer AST 驱动 |
| 行内格式 | `**粗体**`、`*斜体*`、`~~删除线~~`、`` `代码` ``、`==高亮==` | 对应语义标签与 `<mark>` | Lezer AST + `parseHighlightsInLine` |
| 链接 | 隐藏 URL，`Ctrl/Cmd+Click` 调 `onOpenLink` | 可点击，加 `rel="noopener noreferrer"` | 严格 `isSafeHttpUrl`（仅 `http(s)://`） |
| 待办复选框 | `- [ ]`/`- [x]` 自定义 Checkbox Widget；`Cmd/Ctrl+L` 切换 | 渲染 Checkbox（支持可选 `onToggleTask`） | `CheckboxWidget`、`todoCommands`、Todo FAB 全部守卫 `readOnly` |
| YAML Frontmatter | 顶部 `---` 渲染属性卡片（`StateField` 块级 Widget），打开时初始光标置正文首行 | 只读属性卡片 | 支持 `labels.frontmatterTitle` / `frontmatterEditHint` |
| 标题折叠 | 标题左侧折叠按钮 + `foldedHeadings` 指纹持久化 | 全部展开 | 支持 `labels.foldHeadingAria` / `unfoldHeadingAria` |
| `[[双链]]` | `[[target]]`、`[[target\|alias]]`、`[[target#heading]]`、存在态区分、输入 `[[` 弹出补全 | 可点击双链芯片，触发 `onOpenWikilink` | 支持 `labels.wikilinkListAria` / `wikilinkCreatePrefix` |
| 图片 | `![](path)` 与 `![[path\|width]]`，异步 `resolveImageSrc`；**`img.onload` 后调用 `view.requestMeasure()`**；粘贴/拖拽触发 `onUploadImage` 时先插入唯一占位符，上传完成后按占位符替换（修复异步期间继续打字导致的光标偏移） | 异步渲染图片，含加载/错误态 | **安全收敛**：默认直连正则仅放行 `https?://` 与光栅 `data:image/(?:png\|jpeg\|jpg\|webp\|gif);`，**严禁放行 `data:image/svg+xml`**；提供可选 `allowSvgImages?: boolean`（默认 `false`） |
| 引用 / 分割线 / 代码块 | `>` 引用竖线、`---` 分割线 Widget、代码块等宽样式 | `<blockquote>`、`<hr>`、`<pre><code>` | 视觉一致 |
| 格式化快捷键 | `Cmd/Ctrl+B/I/E/Shift+X/Shift+H/K/L` | N/A | `readOnly` 时不生效 |

## 3. 纯阅读模式安全硬约束

- `MarkdownReadingView` 必须直接使用 `@lezer/markdown`（`markdownLanguage.parser`）解析 AST 并结合 `parseFrontmatterBlock`、`parseWikilinksInLine`、`parseImagesInLine`、`parseHighlightsInLine` 渲染纯 React 元素树。
- **严禁使用 `dangerouslySetInnerHTML`**，不引入 `marked` 等 HTML 字符串拼接库。
- `HTMLTag` / `HTMLBlock` 按纯文本转义渲染，杜绝 XSS。

## 4. TypeScript 公共接口契约

```ts
export type EditorMode = 'live' | 'reading';

export interface UploadedImageResult {
  refPath: string;
  alt?: string;
}

export interface EditorLabels {
  placeholder?: string;
  frontmatterTitle?: string;
  frontmatterEditHint?: string;
  imageLoading?: string;
  imageError?: string;        // 支持 {src} 占位
  imageUploading?: string;
  taskTodoAria?: string;
  taskDoneAria?: string;
  hrAria?: string;
  foldHeadingAria?: string;
  unfoldHeadingAria?: string;
  wikilinkListAria?: string;
  wikilinkCreatePrefix?: string;
  todoFabTooltip?: string;
}

export interface InsertMarkdownPayload {
  kind: 'wrap' | 'prefix' | 'block' | 'raw';
  before?: string;
  after?: string;
  text?: string;
  placeholder?: string;
}

export interface ObsidianMarkdownEditorHandle {
  focus: () => void;
  insertMarkdown: (payload: InsertMarkdownPayload) => void;
}

export interface ObsidianMarkdownEditorProps {
  value: string;
  onChange?: (next: string) => void;
  mode?: EditorMode;                  // 默认 'live'
  readOnly?: boolean;                 // 默认 false
  showTodoFab?: boolean;              // 默认 true（readOnly 时隐藏）
  allowSvgImages?: boolean;           // 默认 false
  labels?: EditorLabels;
  className?: string;
  noteTitles?: string[];
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  resolveImageSrc?: (src: string) => Promise<string | null>;
  onUploadImage?: (file: File) => Promise<UploadedImageResult | null>;
  initialFoldedHeadings?: string[];
  onFoldedHeadingsChange?: (fingerprints: string[]) => void;
  extraExtensions?: Extension[];
}

export interface MarkdownReadingViewProps {
  value: string;
  className?: string;
  allowSvgImages?: boolean;           // 默认 false
  labels?: EditorLabels;
  noteTitles?: string[];
  onOpenLink?: (url: string) => void;
  onOpenWikilink?: (target: string) => void;
  resolveImageSrc?: (src: string) => Promise<string | null>;
  onToggleTask?: (taskIndex: number, nextChecked: boolean) => void;
}
```

## 5. CSS Variables 契约（`src/styles.css`）

根容器类名为 `.dme-root`（编辑器模式 `.dme-editor`，阅读模式 `.dme-reading`），全部样式仅依赖以下变量并提供默认暖米色回退值：
- `--dme-bg`、`--dme-text`、`--dme-muted`、`--dme-accent`、`--dme-border`
- `--dme-code-bg`、`--dme-quote-border`、`--dme-highlight-bg`、`--dme-font-sans`、`--dme-font-mono`

## 6. 单元测试与收尾要求

1. 迁移 `reference/daynote/editor/*.test.ts` 并补齐以下测试：
   - `MarkdownReadingView`：标题/行内/高亮/待办交互/Frontmatter/双链/异步图片 + **XSS 测试（`<script>`、`<img onerror>`、`<svg onload>`、`javascript:` 链接、`data:image/svg+xml` 均不得执行或渲染为原始 HTML/SVG）**；
   - `ObsidianMarkdownEditor`：`live` ↔ `reading` 切换、`readOnly` 禁用 Checkbox/编辑/上传、粘贴图片占位符在继续打字后仍精确替换、自定义 `labels` 生效、`img.load` 触发测量。
2. 全部实现完成且 `pnpm check` 全绿后，**删除 `reference/` 目录**。
