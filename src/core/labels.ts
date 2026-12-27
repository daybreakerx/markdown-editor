import type { EditorFeatures, EditorLabels } from './types';

export const DEFAULT_EDITOR_FEATURES: Readonly<Required<EditorFeatures>> = {
  tables: true,
  mermaid: true,
  math: true,
  callouts: true,
  codeHighlight: true,
  footnotes: true,
};

export function resolveEditorFeatures(
  features?: EditorFeatures
): Required<EditorFeatures> {
  if (!features) {
    return { ...DEFAULT_EDITOR_FEATURES };
  }
  return {
    tables: features.tables ?? DEFAULT_EDITOR_FEATURES.tables,
    mermaid: features.mermaid ?? DEFAULT_EDITOR_FEATURES.mermaid,
    math: features.math ?? DEFAULT_EDITOR_FEATURES.math,
    callouts: features.callouts ?? DEFAULT_EDITOR_FEATURES.callouts,
    codeHighlight:
      features.codeHighlight ?? DEFAULT_EDITOR_FEATURES.codeHighlight,
    footnotes: features.footnotes ?? DEFAULT_EDITOR_FEATURES.footnotes,
  };
}

export const DEFAULT_EDITOR_LABELS: Readonly<Required<EditorLabels>> = {
  placeholder: '写点什么… 支持 Markdown 实时预览',
  frontmatterTitle: '属性',
  frontmatterEditHint: '点击编辑',
  imageLoading: '正在加载图片…',
  imageError: '无法加载图片：{src}',
  imageUploading: '正在上传图片…',
  taskTodoAria: '待办事项',
  taskDoneAria: '已完成',
  hrAria: '分割线',
  foldHeadingAria: '折叠标题内容',
  unfoldHeadingAria: '展开标题内容',
  wikilinkListAria: '双链补全',
  wikilinkCreatePrefix: '新建并链接',
  todoFabTooltip: '添加/切换待办',
  copyCode: '复制代码',
  copiedCode: '已复制',
  mermaidLoading: '正在渲染图表…',
  mermaidError: 'Mermaid 渲染失败',
  mermaidEditHint: '点击编辑',
  tableEditHint: '点击编辑表格',
  mathError: '公式渲染失败',
  calloutToggleAria: '切换折叠',
  footnotesTitle: 'Footnotes',
  footnoteBackAria: 'Back to reference',
};

export function resolveEditorLabels(
  labels?: EditorLabels
): Required<EditorLabels> {
  if (!labels) {
    return { ...DEFAULT_EDITOR_LABELS };
  }
  return {
    placeholder: labels.placeholder ?? DEFAULT_EDITOR_LABELS.placeholder,
    frontmatterTitle:
      labels.frontmatterTitle ?? DEFAULT_EDITOR_LABELS.frontmatterTitle,
    frontmatterEditHint:
      labels.frontmatterEditHint ?? DEFAULT_EDITOR_LABELS.frontmatterEditHint,
    imageLoading: labels.imageLoading ?? DEFAULT_EDITOR_LABELS.imageLoading,
    imageError: labels.imageError ?? DEFAULT_EDITOR_LABELS.imageError,
    imageUploading:
      labels.imageUploading ?? DEFAULT_EDITOR_LABELS.imageUploading,
    taskTodoAria: labels.taskTodoAria ?? DEFAULT_EDITOR_LABELS.taskTodoAria,
    taskDoneAria: labels.taskDoneAria ?? DEFAULT_EDITOR_LABELS.taskDoneAria,
    hrAria: labels.hrAria ?? DEFAULT_EDITOR_LABELS.hrAria,
    foldHeadingAria:
      labels.foldHeadingAria ?? DEFAULT_EDITOR_LABELS.foldHeadingAria,
    unfoldHeadingAria:
      labels.unfoldHeadingAria ?? DEFAULT_EDITOR_LABELS.unfoldHeadingAria,
    wikilinkListAria:
      labels.wikilinkListAria ?? DEFAULT_EDITOR_LABELS.wikilinkListAria,
    wikilinkCreatePrefix:
      labels.wikilinkCreatePrefix ?? DEFAULT_EDITOR_LABELS.wikilinkCreatePrefix,
    todoFabTooltip:
      labels.todoFabTooltip ?? DEFAULT_EDITOR_LABELS.todoFabTooltip,
    copyCode: labels.copyCode ?? DEFAULT_EDITOR_LABELS.copyCode,
    copiedCode: labels.copiedCode ?? DEFAULT_EDITOR_LABELS.copiedCode,
    mermaidLoading:
      labels.mermaidLoading ?? DEFAULT_EDITOR_LABELS.mermaidLoading,
    mermaidError: labels.mermaidError ?? DEFAULT_EDITOR_LABELS.mermaidError,
    mermaidEditHint:
      labels.mermaidEditHint ?? DEFAULT_EDITOR_LABELS.mermaidEditHint,
    tableEditHint: labels.tableEditHint ?? DEFAULT_EDITOR_LABELS.tableEditHint,
    mathError: labels.mathError ?? DEFAULT_EDITOR_LABELS.mathError,
    calloutToggleAria:
      labels.calloutToggleAria ?? DEFAULT_EDITOR_LABELS.calloutToggleAria,
    footnotesTitle:
      labels.footnotesTitle ?? DEFAULT_EDITOR_LABELS.footnotesTitle,
    footnoteBackAria:
      labels.footnoteBackAria ?? DEFAULT_EDITOR_LABELS.footnoteBackAria,
  };
}

export function formatImageErrorLabel(template: string, src: string): string {
  if (template.includes('{src}')) {
    return template.replace(/\{src\}/g, src);
  }
  return `${template}${src ? ` ${src}` : ''}`;
}

export function formatWikilinkCreateLabel(
  prefix: string,
  query: string
): string {
  if (prefix === DEFAULT_EDITOR_LABELS.wikilinkCreatePrefix) {
    return `${prefix}「${query}」`;
  }
  if (/[\s:：]$/.test(prefix)) {
    return `${prefix}${query}`;
  }
  return `${prefix} ${query}`;
}
