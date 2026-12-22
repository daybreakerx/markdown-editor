# `@daybreakerx/markdown-editor` 开发规范

## 定位

公开开源的 Obsidian 风格 Markdown 实时预览与安全纯阅读模式编辑器包（基于 CodeMirror 6 + Lezer + React 19，MIT 协议），服务于 `DayNote`（开源桌面端）、`DayNote-Cloud`（Web 工作台）及其他前端项目。

## 架构与安全红线

1. **零业务耦合**：不得依赖 Tauri、Next.js、后端 API 或特定路由协议；图片解析/上传、双链跳转、外链打开、折叠持久化全部通过 Props/Adapter 注入。
2. **纯阅读模式零 XSS**：`MarkdownReadingView` 必须基于 `@lezer/markdown`（`markdownLanguage.parser`）与纯 React 元素树渲染，严禁使用 `dangerouslySetInnerHTML`，所有 HTML 标签按纯文本转义。
3. **图片与链接安全**：外链仅放行 `http(s)://`（加 `rel="noopener noreferrer"`）；默认直连图片正则仅放行 `https?://` 与光栅 `data:image/(?:png|jpeg|jpg|webp|gif);`，严禁默认放行 `data:image/svg+xml`。
4. **样式契约**：所有样式放入 `src/styles.css` 并统一使用 `--dme-*` CSS Variables，不得强依赖 Tailwind 或外部图标库。
5. **只读与国际化**：所有交互装饰器（Checkbox、粘贴/拖拽上传、Todo FAB）严格检查 `readOnly`；禁止硬编码无法覆盖的中文文案，全部通过 `labels` 提供默认与覆写。

## 验证命令

提交前必须确保 `pnpm check`（`typecheck` + `test` + `build`）全部通过。
