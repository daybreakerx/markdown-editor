export type {
  EditorLabels,
  EditorMode,
  InsertMarkdownPayload,
  UploadedImageResult,
} from './types';

export {
  DEFAULT_EDITOR_LABELS,
  formatImageErrorLabel,
  formatWikilinkCreateLabel,
  resolveEditorLabels,
} from './labels';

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
  createTodoExtension,
  findTodoShorthandReplacement,
  handleTodoBackspace,
  handleTodoEnter,
  toggleTaskAtIndex,
  toggleTodoOnSelection,
} from './todoCommands';

export {
  buildWikilinkDecorations,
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
