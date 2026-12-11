import { designGet as get, designPost as post } from '../api-client';

export type DesignKind =
  'foundation' | 'theme' | 'component' | 'layout' | 'style_pack' | 'animation';

export interface DesignVersion {
  id: string;
  versionNumber: number;
  summary?: string | null;
  content: string;
  publishedAt?: string | null;
}
export interface DesignDocument {
  id: string;
  slug: string;
  name: string;
  kind: DesignKind;
  status: string;
  currentPublishedVersionId?: string | null;
  currentPublishedVersion?: DesignVersion | null;
  versions?: DesignVersion[];
}
export interface DesignTask {
  id: string;
  taskType: string;
  status: string;
  candidateId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  retryCount: number;
  createdAt: string;
  /** 任务产物（JSON 字符串）：对话生成的方案、预览图键、门禁结论都放这里 */
  result?: string | null;
}

export type DesignControlType = 'color' | 'scale' | 'choose' | 'range';

export interface DesignControlOption {
  label: string;
  value: string;
  /** 颜色选项的色值，用来画色块 */
  swatch?: string;
}

/** 服务端从内容反推出来的可视控件。只改已存在声明的值，不加属性、不改结构。 */
export interface DesignControl {
  key: string;
  label: string;
  type: DesignControlType;
  property: string;
  value: string;
  options?: DesignControlOption[];
  min?: number;
  max?: number;
  step?: number;
  numeric?: number;
}

export interface DesignGate {
  passed: boolean;
  errors: string[];
  contrasts: Array<{ source: string; ratio: number; threshold: number }>;
  undeterminable: string[];
}

export interface ComposePreviewResult {
  content: Record<string, unknown>;
  /** 实时预览用的派生 CSS（含 :root token 定义与 var() 引用） */
  css: string;
  /** 派生 HTML 骨架 */
  html: string;
  tokensUsed: string[];
  skippedTokens: string[];
  controls: DesignControl[];
  applied: string[];
  skipped: Array<{ key: string; reason: string }>;
  gate: DesignGate;
}

export interface ComposePublishResult {
  published: boolean;
  gate?: DesignGate;
  documentId?: string;
  versionId?: string | null;
  candidateId?: string;
  taskId?: string;
}

export interface DesignRecipeSummary {
  id: string;
  name: string;
  blurb: string;
  category: 'palette' | 'button' | 'card' | 'text' | 'motion';
  kind: DesignKind;
}

/** 效果配方清单。用于"试试这些"芯片。 */
export function listDesignRecipes() {
  return get<DesignRecipeSummary[]>('/design/recipes');
}

/** 从现成效果起手：不花 AI 调用，成品质量由服务端配方测试保证。 */
export function composeDesignRecipe(input: { recipeId: string; themeDocumentId?: string }) {
  return post<ComposePreviewResult & { kind: DesignKind }>('/design/compose/recipe', input);
}

/** 实时编译（含控件编辑）。不落库、不花 AI 调用、不开浏览器。 */
export function composeDesignPreview(input: {
  kind: DesignKind;
  content: Record<string, unknown>;
  themeDocumentId?: string;
  edits?: Record<string, string | number>;
}) {
  return post<ComposePreviewResult>('/design/compose/preview', input);
}

/** 让 AI 出方案。返回任务号，产物在任务的 result 里。 */
export function composeDesignGenerate(input: {
  kind: DesignKind;
  intent: string;
  themeDocumentId?: string;
  recipeId?: string;
  count?: number;
  reference?: Record<string, unknown>;
}) {
  return post<{ taskId: string }>('/design/compose/generate', input);
}

/**
 * 一句话生成：不传类别。模型自己判断这是配色、组件还是动效，服务端把三种
 * 基底一起交给它；`themeDocumentId` 是给发布用的默认配色。
 *
 * `bootstrappedTheme` 只在库里一套可用配色都没有、服务端当场装上内置默认配色
 * 时才有值——全新安装第一次点生成就是这种情况，页面要据此告诉用户多出了一套。
 */
export function composeDesignAuto(input: {
  intent: string;
  count?: number;
  reference?: Record<string, unknown>;
  /** 资源库素材：服务端会把它作为组件的媒体区并锁定 media 字段。 */
  mediaResourceId?: string;
}) {
  return post<{
    taskId: string;
    themeDocumentId: string;
    bootstrappedTheme: { documentId: string; name: string } | null;
  }>('/design/compose/auto', input);
}

/** 一键保存并发布。门禁不通过时不写库，直接返回实测比值。 */
export function composeDesignPublish(input: {
  name: string;
  slug: string;
  kind: DesignKind;
  content: Record<string, unknown>;
  themeDocumentId?: string;
  summary?: string;
}) {
  return post<ComposePublishResult>('/design/compose/publish', input);
}

export function getDesignTask(taskId: string) {
  return get<DesignTask>(`/design/tasks/${taskId}`);
}

/** 仅渲染任务可重试；门禁失败会被服务端拒绝。 */
export function retryDesignTask(taskId: string) {
  return post<DesignTask>(`/design/tasks/${taskId}/retry`);
}

export function listDesignDocuments(kind?: string) {
  return get<DesignDocument[]>('/design/documents', kind ? { kind } : undefined);
}

/** 样式实验室的参考图分析入口：基于已发布的主题文档建一份草稿。 */
export function createReferenceDraft(
  documentId: string,
  profile: Record<string, unknown>,
  source = 'style-lab',
) {
  return post<{ draftId: string }>(`/design/documents/${documentId}/reference-draft`, {
    profile,
    source,
  });
}
