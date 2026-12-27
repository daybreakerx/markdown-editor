export type EditorMode = 'live' | 'reading';

export interface UploadedImageResult {
  refPath: string;
  alt?: string;
}

export interface EditorFeatures {
  tables?: boolean;
  mermaid?: boolean;
  math?: boolean;
  callouts?: boolean;
  codeHighlight?: boolean;
  footnotes?: boolean;
}

export interface EditorLabels {
  placeholder?: string;
  frontmatterTitle?: string;
  frontmatterEditHint?: string;
  imageLoading?: string;
  imageError?: string;
  imageUploading?: string;
  taskTodoAria?: string;
  taskDoneAria?: string;
  hrAria?: string;
  foldHeadingAria?: string;
  unfoldHeadingAria?: string;
  wikilinkListAria?: string;
  wikilinkCreatePrefix?: string;
  todoFabTooltip?: string;
  copyCode?: string;
  copiedCode?: string;
  mermaidLoading?: string;
  mermaidError?: string;
  mermaidEditHint?: string;
  tableEditHint?: string;
  mathError?: string;
  calloutToggleAria?: string;
  footnotesTitle?: string;
  footnoteBackAria?: string;
}

export interface InsertMarkdownPayload {
  kind: 'wrap' | 'prefix' | 'block' | 'raw';
  before?: string;
  after?: string;
  text?: string;
  placeholder?: string;
}
