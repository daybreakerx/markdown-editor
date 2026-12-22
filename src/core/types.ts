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
}

export interface InsertMarkdownPayload {
  kind: 'wrap' | 'prefix' | 'block' | 'raw';
  before?: string;
  after?: string;
  text?: string;
  placeholder?: string;
}
