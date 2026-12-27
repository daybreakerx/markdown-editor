export type {
  EditorFeatures,
  EditorLabels,
  EditorMode,
  InsertMarkdownPayload,
  UploadedImageResult,
} from './types';

export {
  DEFAULT_EDITOR_FEATURES,
  DEFAULT_EDITOR_LABELS,
  formatImageErrorLabel,
  formatWikilinkCreateLabel,
  resolveEditorFeatures,
  resolveEditorLabels,
} from './labels';

export {
  createBlockPreviewExtension,
  type BlockPreviewOptions,
} from './blockPreview';

export {
  CALLOUT_ICON_PATHS,
  createCalloutIconElement,
  normalizeCalloutType,
  parseCalloutFromBlockquoteText,
  parseCalloutHeaderLine,
  type CalloutType,
  type ParsedCalloutHeader,
} from './callout';

export {
  codeLanguageDescriptions,
  createCodeHighlightExtension,
  dmeHighlightStyle,
  getCachedLanguageParser,
  highlightCodeWithParser,
  loadLanguageParser,
  type HighlightToken,
} from './codeHighlight';

export {
  parseObsidianCommentsInDoc,
  stripObsidianCommentsPreservingLines,
  type ObsidianCommentRange,
} from './comments';

export {
  parseFootnoteDefinitions,
  parseFootnoteRefsInLine,
  type FootnoteDefinition,
  type FootnoteRefMatch,
} from './footnotes';

export {
  createFormatCommandsExtension,
  insertMarkdownLink,
  toggleInlineWrap,
} from './formatCommands';

export {
  createFrontmatterExtension,
  parseFrontmatterBlock,
  type FrontmatterExtensionOptions,
  type FrontmatterProperty,
  type FrontmatterPropertyKind,
  type ParsedFrontmatter,
} from './frontmatter';

export {
  applyFoldedHeadingFingerprints,
  collectFoldedHeadingFingerprints,
  createHeadingFoldExtension,
  externalFoldSyncAnnotation,
  parseMarkdownHeadings,
  parseMarkdownHeadingsFromString,
  type HeadingFoldOptions,
  type MarkdownHeadingSection,
} from './headingFold';

export {
  DIRECT_RASTER_IMAGE_SRC_RE,
  isAllowedDirectImageSrc,
  isAllowedResolvedImageSrc,
  isSvgDataImageSrc,
  parseImagesInLine,
  type ImageMatch,
  type ImageSyntax,
} from './images';

export {
  applyInsertMarkdown,
  buildInsertMarkdownTransaction,
} from './insertMarkdown';

export {
  createLivePreviewExtension,
  isSafeHttpUrl,
  livePreviewExtension,
  parseHighlightsInLine,
  refreshLivePreviewEffect,
  selectionIntersects,
  toggleTaskMarkerText,
  type HighlightMatch,
  type LivePreviewOptions,
} from './livePreview';

export {
  KATEX_SAFE_OPTIONS,
  parseBlockMathInDoc,
  parseInlineMathInLine,
  renderKatexToElement,
  type BlockMathMatch,
  type InlineMathMatch,
} from './math';

export {
  clearMermaidCache,
  renderMermaidSvg,
  sanitizeSvgToElement,
} from './mermaid';

export {
  parseGfmTableText,
  parseTableDelimiterAlignments,
  renderBlockMarkdownToDom,
  renderInlineMarkdownToDom,
  type DomBlockRenderOptions,
  type DomInlineRenderOptions,
  type ParsedGfmTable,
  type ParsedTableCell,
  type ParsedTableRow,
  type TableColumnAlign,
} from './tableParser';

export {
  createTodoExtension,
  findTodoShorthandReplacement,
  handleTodoBackspace,
  handleTodoEnter,
  toggleTaskAtIndex,
  toggleTodoOnSelection,
} from './todoCommands';

export {
  buildWikilinkDecorations,
  findDocumentAnchorLine,
  findWikilinkQueryAtCursor,
  getWikilinkCompletionItems,
  isPositionInCode,
  normalizeWikilinkTitle,
  parseWikilinksInLine,
  type WikilinkCompletionItem,
  type WikilinkDecorationOptions,
  type WikilinkMatch,
  type WikilinkQuery,
} from './wikilinks';
