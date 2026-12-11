'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { History, Plus, Power, PowerOff, RefreshCw, RotateCcw, Square } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  listSources,
  createSource,
  updateSource,
  deleteSource,
  syncSource,
  getIngestionJob,
  cancelIngestionJob,
  listIngestionJobs,
  clearSyncHistory,
} from '@/lib/api/sources';
import { retryFailedDownloads } from '@/lib/api/ingestion';
import { listCategories } from '@/lib/api/categories';
import { SOURCE_TYPE_LABELS } from '@/lib/constants';
import { IngestionJobStatus, IngestionJobType } from '@aurum/shared-types';
import type { SourceItem, IngestionJobItem, CategoryTreeNode } from '@/lib/types';

const SOURCE_TYPES = Object.entries(SOURCE_TYPE_LABELS);

/** 下载目录选择器里「不归档」的哨兵值（Radix Select 不允许空字符串） */
const NO_DOWNLOAD_FOLDER_VALUE = '__no_download_folder__';

/** 把资源库的文件夹树摊平成「父 / 子」形式的选项 */
function flattenFolderOptions(
  nodes: CategoryTreeNode[],
  prefix = '',
): { id: string; label: string }[] {
  return nodes.flatMap((node) => {
    const label = prefix ? `${prefix} › ${node.name}` : node.name;
    return [{ id: node.id, label }, ...flattenFolderOptions(node.children, label)];
  });
}

/** 有后台连接器、支持 sync_source 的来源类型 */
const SYNC_SOURCE_TYPES = new Set(['civitai', 'github', 'rss']);

/** 定时自动同步间隔选项（小时）；'off' = 关闭 */
const AUTO_SYNC_INTERVAL_OPTIONS = [
  { value: 'off', label: '关闭' },
  { value: '1', label: '每小时' },
  { value: '6', label: '每 6 小时' },
  { value: '24', label: '每天' },
  { value: '168', label: '每周' },
];

/** 每次同步数量的预设。连接器默认值（GitHub 为 30）和 API 写入的其它值不在此列。 */
const SYNC_LIMIT_PRESETS = ['10', '50', '100', '200'] as const;
const SYNC_LIMIT_PRESET_VALUES = new Set<string>(SYNC_LIMIT_PRESETS);

/** 同步页数的预设。非预设值需要单独补选项，否则下拉触发器不显示当前值。 */
const SYNC_MAX_PAGES_PRESETS = [
  { value: '1', label: '1 页' },
  { value: '3', label: '3 页' },
  { value: '5', label: '5 页' },
  { value: '10', label: '10 页' },
  { value: '20', label: '20 页' },
] as const;
const SYNC_MAX_PAGES_PRESET_VALUES = new Set<string>(
  SYNC_MAX_PAGES_PRESETS.map((option) => option.value),
);

/** 格式化自动同步间隔显示（支持预设之外的任意小时数） */
function autoSyncIntervalLabel(hours: number | null | undefined): string {
  if (!hours || hours < 1) return '关闭';
  if (hours === 1) return '每小时';
  if (hours === 6) return '每 6 小时';
  if (hours === 24) return '每天';
  if (hours === 168) return '每周';
  return `每 ${hours} 小时`;
}

const SYNC_TERMINAL = new Set<IngestionJobStatus>([
  IngestionJobStatus.completed,
  IngestionJobStatus.failed,
  IngestionJobStatus.canceled,
]);

interface SyncProgress {
  pagesProcessed?: number;
  itemsProcessed?: number;
  downloadedCount?: number;
  skippedCount?: number;
  failedCount?: number;
  totalItems?: number | null;
}

function parseSyncProgress(job: IngestionJobItem): SyncProgress | null {
  try {
    return job.result ? (JSON.parse(job.result) as SyncProgress) : null;
  } catch {
    return null;
  }
}

type SyncMode = 'auto_download' | 'manual_review' | 'downloads_disabled';

function sourceAllowedModes(source: SourceItem): string[] {
  return source.allowedModes.split(',').map((mode) => mode.trim());
}

function sourceSyncMode(source: SourceItem): SyncMode {
  const modes = sourceAllowedModes(source);
  if (source.requiresReview && (modes.includes('mirror_file') || modes.includes('metadata_only'))) {
    return 'manual_review';
  }
  return modes.includes('mirror_file') ? 'auto_download' : 'downloads_disabled';
}

function sourceSyncFields(source: SourceItem) {
  let config;
  try {
    config = source.config ? JSON.parse(source.config) : null;
  } catch {
    config = null;
  }
  const defaultLimit = source.sourceType === 'github' ? 30 : source.sourceType === 'rss' ? 50 : 100;
  return {
    sort: config?.filters?.sort ?? config?.sort ?? 'Newest',
    period: config?.filters?.period ?? config?.period ?? 'AllTime',
    nsfw: config?.filters?.nsfw ?? config?.nsfw ?? false,
    repo: typeof config?.repo === 'string' ? config.repo : '',
    limit: String(config?.limit ?? defaultLimit),
    maxPages: String(config?.maxPages ?? 1),
  };
}

/**
 * 表单里的数量/页数 → 正整数。
 *
 * 下拉里可能出现非预设的历史值（直接来自 config），Number('abc') 是 NaN，
 * JSON.stringify 会把它变成 null，后端 @IsInt/@Min(1) 整条 PATCH 都会 400。
 * 解析不出正整数时返回 undefined，由调用方决定回退默认值还是不带这个字段。
 */
function parsePositiveInt(value: string): number | undefined {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export default function SourcesPage() {
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 新建/编辑 Dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<SourceItem | null>(null);
  const [formName, setFormName] = useState('');
  const [formSlug, setFormSlug] = useState('');
  const [formSourceType, setFormSourceType] = useState('link_metadata');
  const [formBaseUrl, setFormBaseUrl] = useState('');
  const [formEnabled, setFormEnabled] = useState(true);
  const [formMaxConcurrency, setFormMaxConcurrency] = useState('4');
  const [formRateLimit, setFormRateLimit] = useState('30');
  const [formDownloadInterval, setFormDownloadInterval] = useState('1000');

  // Civitai 配置：获取方式 / 排序 / 时间范围 / NSFW / 每次数量 / 页数
  const [formSyncMode, setFormSyncMode] = useState<SyncMode>('auto_download');
  const [formCivitaiSort, setFormCivitaiSort] = useState('Newest');
  const [formCivitaiPeriod, setFormCivitaiPeriod] = useState('AllTime');
  const [formCivitaiNsfw, setFormCivitaiNsfw] = useState(false);
  // GitHub 配置：仓库（owner/repo 或 github.com URL）
  const [formGithubRepo, setFormGithubRepo] = useState('');
  const [formAllowSnapshot, setFormAllowSnapshot] = useState(false);
  const [formLimit, setFormLimit] = useState('100');
  const [formMaxPages, setFormMaxPages] = useState('1');
  const [formAutoSyncInterval, setFormAutoSyncInterval] = useState('off');
  // 下载目录 = 资源库里的文件夹（Category.id）；空串 = 不归档
  const [formDownloadCategoryId, setFormDownloadCategoryId] = useState('');
  // 资源库文件夹（树摊平后供下拉选择）
  const [folderOptions, setFolderOptions] = useState<{ id: string; label: string }[]>([]);

  // 可同步的来源类型（有后台连接器支持 sync_source）：civitai / github / rss
  const isSyncSource = SYNC_SOURCE_TYPES.has(formSourceType);

  // 同步状态
  const [activeSyncJobs, setActiveSyncJobs] = useState<Record<string, IngestionJobItem>>({});
  const [stoppingSyncSourceIds, setStoppingSyncSourceIds] = useState<string[]>([]);
  // 组件卸载后停止同步轮询（避免在其它页面弹出 toast / 更新已卸载组件）
  const syncPollCancelledRef = useRef(false);
  useEffect(() => {
    syncPollCancelledRef.current = false;
    return () => {
      syncPollCancelledRef.current = true;
    };
  }, []);

  // 删除确认
  const [deleteTarget, setDeleteTarget] = useState<SourceItem | null>(null);
  const [resetTarget, setResetTarget] = useState<SourceItem | null>(null);
  const [retryingFailedSourceIds, setRetryingFailedSourceIds] = useState<string[]>([]);

  const fetchSources = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, pendingJobs, processingJobs] = await Promise.all([
        listSources({ pageSize: 100 }),
        listIngestionJobs({
          status: IngestionJobStatus.pending,
          jobType: IngestionJobType.sync_source,
          pageSize: 100,
        }),
        listIngestionJobs({
          status: IngestionJobStatus.processing,
          jobType: IngestionJobType.sync_source,
          pageSize: 100,
        }),
      ]);
      const jobsBySource = [...pendingJobs.items, ...processingJobs.items].reduce<
        Record<string, IngestionJobItem>
      >((jobs, job) => (job.source ? { ...jobs, [job.source.id]: job } : jobs), {});
      setSources(data.items);
      setActiveSyncJobs(jobsBySource);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSources();
  }, [fetchSources]);

  // 加载资源库文件夹（下载目录选择用）。打开弹窗前会再拉一次，避免文件夹是刚建的。
  const loadFolderOptions = useCallback(async () => {
    try {
      const { items } = await listCategories();
      setFolderOptions(flattenFolderOptions(items));
    } catch {
      /* 文件夹加载失败不阻塞弹窗，下拉里只剩「不归档」 */
    }
  }, []);

  useEffect(() => {
    void loadFolderOptions();
  }, [loadFolderOptions]);

  useEffect(() => {
    const activeJobs = Object.values(activeSyncJobs);
    if (activeJobs.length === 0) return;

    const refreshActiveJobs = async () => {
      try {
        const latestJobs = await Promise.all(activeJobs.map((job) => getIngestionJob(job.id)));
        const terminalSourceIds = latestJobs
          .filter((job) => SYNC_TERMINAL.has(job.status) && job.source)
          .map((job) => job.source!.id);

        setActiveSyncJobs((jobs) => {
          const next = { ...jobs };
          for (const job of latestJobs) {
            const sourceId = job.source?.id;
            if (!sourceId || jobs[sourceId]?.id !== job.id) continue;
            if (SYNC_TERMINAL.has(job.status)) delete next[sourceId];
            else next[sourceId] = job;
          }
          return next;
        });
        if (terminalSourceIds.length > 0) {
          setStoppingSyncSourceIds((ids) => ids.filter((id) => !terminalSourceIds.includes(id)));
          await fetchSources();
        }
      } catch {
        // Keep the current display on transient polling failures and retry shortly.
      }
    };

    const timer = window.setInterval(() => void refreshActiveJobs(), 3000);
    return () => window.clearInterval(timer);
  }, [activeSyncJobs, fetchSources]);

  const resetForm = () => {
    setFormName('');
    setFormSlug('');
    setFormSourceType('link_metadata');
    setFormBaseUrl('');
    setFormEnabled(true);
    setFormMaxConcurrency('4');
    setFormRateLimit('30');
    setFormDownloadInterval('1000');
    setFormSyncMode('auto_download');
    setFormCivitaiSort('Newest');
    setFormCivitaiPeriod('AllTime');
    setFormCivitaiNsfw(false);
    setFormGithubRepo('');
    setFormAllowSnapshot(false);
    setFormLimit('100');
    setFormMaxPages('1');
    setFormAutoSyncInterval('off');
    setFormDownloadCategoryId('');
  };

  const openCreate = () => {
    setEditingSource(null);
    resetForm();
    void loadFolderOptions();
    setDialogOpen(true);
  };

  const openEdit = (source: SourceItem) => {
    setEditingSource(source);
    setFormName(source.name);
    setFormSlug(source.slug);
    setFormSourceType(source.sourceType);
    setFormBaseUrl(source.baseUrl ?? '');
    setFormEnabled(source.enabled);
    // maxConcurrency 现在就是实际生效值（1 = 串行下载）；
    // 超出 DTO 上限（10）的值钳回合法区间，避免保存时触发后端 @Max(10) 校验失败
    setFormMaxConcurrency(String(Math.min(10, Math.max(1, source.maxConcurrency || 4))));
    setFormRateLimit(String(Math.min(1000, Math.max(1, source.rateLimitPerMinute || 30))));
    setFormDownloadInterval(
      String(Math.min(60000, Math.max(0, source.downloadIntervalMs ?? 1000))),
    );
    setFormSyncMode(sourceSyncMode(source));
    const syncFields = sourceSyncFields(source);
    setFormCivitaiSort(syncFields.sort);
    setFormCivitaiPeriod(syncFields.period);
    setFormCivitaiNsfw(syncFields.nsfw);
    setFormGithubRepo(syncFields.repo);
    setFormLimit(syncFields.limit);
    setFormMaxPages(syncFields.maxPages);
    setFormAllowSnapshot(sourceAllowedModes(source).includes('archive_snapshot'));
    // 定时自动同步间隔是独立的 DB 字段（非 civitai config）
    setFormAutoSyncInterval(
      source.autoSyncIntervalHours && source.autoSyncIntervalHours > 0
        ? String(source.autoSyncIntervalHours)
        : 'off',
    );
    setFormDownloadCategoryId(source.downloadCategoryId ?? '');
    void loadFolderOptions();
    setDialogOpen(true);
  };

  const buildConfig = (): string => {
    const limit = parsePositiveInt(formLimit);
    const maxPages = parsePositiveInt(formMaxPages);
    const pagination = {
      limit:
        limit === undefined
          ? formSourceType === 'github'
            ? 30
            : formSourceType === 'rss'
              ? 50
              : 100
          : Math.min(limit, formSourceType === 'github' ? 100 : 200),
      maxPages: maxPages ?? 1,
    };
    return JSON.stringify({
      ...pagination,
      ...(formSourceType === 'civitai'
        ? { sort: formCivitaiSort, period: formCivitaiPeriod, nsfw: formCivitaiNsfw }
        : {}),
      ...(formSourceType === 'github' ? { repo: formGithubRepo.trim() } : {}),
    });
  };

  const handleSave = async () => {
    if (!formName.trim() || !formSlug.trim()) return;
    if (formSourceType === 'github' && !formGithubRepo.trim()) {
      toast.error('GitHub 来源需要填写仓库（owner/repo）');
      return;
    }
    if (formSourceType === 'rss' && !formBaseUrl.trim()) {
      toast.error('RSS 来源需要在 Base URL 填写 Feed 地址');
      return;
    }
    const existingSyncFields = editingSource && sourceSyncFields(editingSource);
    const replacesSyncConfig =
      !existingSyncFields ||
      formSourceType !== editingSource?.sourceType ||
      (formSourceType === 'civitai' &&
        (formCivitaiSort !== existingSyncFields.sort ||
          formCivitaiPeriod !== existingSyncFields.period ||
          formCivitaiNsfw !== existingSyncFields.nsfw)) ||
      (formSourceType === 'github' && formGithubRepo.trim() !== existingSyncFields.repo.trim());
    const config = isSyncSource && replacesSyncConfig ? buildConfig() : undefined;
    // 只提交确实改动的分页字段；值解析不出正整数时不提交（保持原值），
    // 避免把 null 发给后端导致整条 PATCH 400。
    const changedLimit =
      existingSyncFields && formLimit !== existingSyncFields.limit
        ? parsePositiveInt(formLimit)
        : undefined;
    const changedMaxPages =
      existingSyncFields && formMaxPages !== existingSyncFields.maxPages
        ? parsePositiveInt(formMaxPages)
        : undefined;
    const paginationChanges =
      isSyncSource && existingSyncFields && !replacesSyncConfig
        ? {
            syncLimit:
              changedLimit === undefined
                ? undefined
                : Math.min(changedLimit, formSourceType === 'github' ? 100 : 200),
            syncMaxPages: changedMaxPages,
          }
        : {};
    const syncPolicy = isSyncSource
      ? {
          // 与输入框 min=1/max=10 及后端 DTO 约束保持一致，避免 0 或超限值落库
          maxConcurrency: Math.min(10, Math.max(1, parseInt(formMaxConcurrency) || 4)),
          rateLimitPerMinute: Math.min(1000, Math.max(1, parseInt(formRateLimit) || 30)),
          downloadIntervalMs: Math.min(60000, Math.max(0, parseInt(formDownloadInterval) || 0)),
        }
      : {};
    // 定时自动同步间隔（小时）：仅同步型来源（civitai/github/rss）可配置。
    // 'off' = 关闭（创建时省略字段，更新时置 null 清除）。
    // 非同步来源不发送该字段：创建时省略、更新时保留原值，
    // 避免在创建对话框里把同步间隔残留写到不支持同步的来源上。
    const autoSyncIntervalHours = isSyncSource
      ? formAutoSyncInterval === 'off'
        ? null
        : Number.parseInt(formAutoSyncInterval, 10)
      : undefined;
    // 下载目录：仅同步型来源可配置——选资源库里的文件夹，下载的资源会自动归入该文件夹。
    // 选中写 id、留空传 null 清除；非同步来源不发送该字段。
    const downloadCategoryId = isSyncSource ? formDownloadCategoryId || null : undefined;
    try {
      if (editingSource) {
        // 更新：null 表示清除字段，undefined 表示不更新
        await updateSource(editingSource.id, {
          name: formName.trim(),
          slug: formSlug.trim(),
          sourceType: formSourceType === editingSource.sourceType ? undefined : formSourceType,
          baseUrl:
            formBaseUrl.trim() === (editingSource.baseUrl ?? '')
              ? undefined
              : formBaseUrl.trim() || null,
          ...(formEnabled !== editingSource.enabled ? { enabled: formEnabled } : {}),
          ...syncPolicy,
          ...(isSyncSource && formSyncMode !== sourceSyncMode(editingSource)
            ? { syncDownloadMode: formSyncMode }
            : {}),
          ...(isSyncSource &&
          formAllowSnapshot !== sourceAllowedModes(editingSource).includes('archive_snapshot')
            ? { allowSnapshot: formAllowSnapshot }
            : {}),
          config,
          ...paginationChanges,
          autoSyncIntervalHours,
          downloadCategoryId,
        });
        toast.success('来源已更新');
      } else {
        // 创建：undefined 表示省略字段
        await createSource({
          name: formName.trim(),
          slug: formSlug.trim(),
          sourceType: formSourceType,
          baseUrl: formBaseUrl.trim() || undefined,
          enabled: formEnabled,
          ...syncPolicy,
          ...(isSyncSource
            ? {
                allowedModes: [
                  'link_only',
                  ...(formSyncMode !== 'auto_download' ? ['metadata_only'] : []),
                  ...(formSyncMode !== 'downloads_disabled' ? ['mirror_file'] : []),
                  ...(formAllowSnapshot ? ['archive_snapshot'] : []),
                ].join(','),
                requiresReview: formSyncMode === 'manual_review',
              }
            : {}),
          config,
          autoSyncIntervalHours: autoSyncIntervalHours ?? undefined,
          ...(downloadCategoryId ? { downloadCategoryId } : {}),
        });
        toast.success('来源已创建');
      }
      setDialogOpen(false);
      await fetchSources();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  const handleToggleEnabled = async (source: SourceItem) => {
    try {
      await updateSource(source.id, { enabled: !source.enabled });
      toast.success(source.enabled ? '来源已禁用' : '来源已启用');
      await fetchSources();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  /**
   * 轮询 ingestion 任务直到终态（completed/failed/canceled），
   * 返回最终任务；超时（默认 10 分钟）返回当前状态。
   * 组件卸载后抛出 AbortError 结束轮询。
   */
  const waitForJobTerminal = async (
    jobId: string,
    onProgress: (job: IngestionJobItem) => void,
    maxWaitMs = 10 * 60 * 1000,
  ): Promise<IngestionJobItem> => {
    const startedAt = Date.now();
    let consecutiveErrors = 0;
    while (Date.now() - startedAt < maxWaitMs) {
      if (syncPollCancelledRef.current) throw new DOMException('cancelled', 'AbortError');
      try {
        const job = await getIngestionJob(jobId);
        consecutiveErrors = 0;
        onProgress(job);
        if (SYNC_TERMINAL.has(job.status)) return job;
      } catch {
        // 瞬时网络错误：连续失败 3 次才放弃，避免误报同步失败
        consecutiveErrors++;
        if (consecutiveErrors >= 3) throw new Error('无法查询同步任务状态');
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    return getIngestionJob(jobId);
  };

  const handleSync = async (source: SourceItem) => {
    try {
      const job = await syncSource(source.id);
      setActiveSyncJobs((jobs) => ({ ...jobs, [source.id]: job }));
      const terminal = await waitForJobTerminal(job.id, (currentJob) => {
        setActiveSyncJobs((jobs) => ({ ...jobs, [source.id]: currentJob }));
      });

      if (syncPollCancelledRef.current) return;

      if (terminal.status === IngestionJobStatus.completed) {
        let detail = '';
        try {
          const data = JSON.parse(terminal.result ?? '{}');
          const items = data.itemsProcessed ?? 0;
          const downloaded = data.downloadedCount ?? 0;
          const failed = data.failedCount ?? 0;
          const skipped = data.skippedCount ?? 0;
          const parts = [`已同步 ${items} 条`];
          if (downloaded > 0) parts.push(`下载 ${downloaded}`);
          if (failed > 0) parts.push(`失败 ${failed}`);
          if (skipped > 0) parts.push(`跳过下载 ${skipped}`);
          // 每个任务只抓 maxPages 页；还有下一页时后端会排续排任务接着抓，
          // 不在这里提示的话用户会以为整个来源已经同步完了。
          // 以 hasMore 为准：连接器没推进游标时 nextCursor 仍非空，但不会续排。
          if (data.hasMore === true) {
            parts.push('剩余内容在后台继续同步');
          }
          detail = parts.join('，');
        } catch {
          // 解析失败时只显示通用文案
        }
        toast.success(`来源 "${source.name}" 同步完成${detail ? `：${detail}` : ''}`);
      } else if (terminal.status === IngestionJobStatus.canceled) {
        toast.info(`来源 "${source.name}" 下载已停止`);
      } else if (SYNC_TERMINAL.has(terminal.status)) {
        const reason = terminal.errorMessage || terminal.errorCode || '未知错误';
        toast.error(`来源 "${source.name}" 同步失败：${reason}`);
      } else {
        // 超过轮询时限仍未结束 → 任务在后台继续，不要误报失败
        toast.info(`来源 "${source.name}" 仍在下载中，可稍后刷新查看结果`);
      }
      await fetchSources();
    } catch (e) {
      // 组件卸载导致的取消不提示
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        toast.error(e instanceof Error ? e.message : '同步失败');
      }
    } finally {
      if (!syncPollCancelledRef.current) {
        setActiveSyncJobs((jobs) => {
          const activeJob = jobs[source.id];
          if (activeJob && !SYNC_TERMINAL.has(activeJob.status)) return jobs;
          const remainingJobs = { ...jobs };
          delete remainingJobs[source.id];
          return remainingJobs;
        });
        setStoppingSyncSourceIds((ids) => ids.filter((id) => id !== source.id));
      }
    }
  };

  const handleStopSync = async (source: SourceItem) => {
    const job = activeSyncJobs[source.id];
    if (!job) return;
    setStoppingSyncSourceIds((ids) => [...ids, source.id]);
    try {
      await cancelIngestionJob(job.id);
      toast.info(`正在停止来源 "${source.name}" 的下载`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '停止下载失败');
      setStoppingSyncSourceIds((ids) => ids.filter((id) => id !== source.id));
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteSource(deleteTarget.id);
      toast.success(`已删除来源 "${deleteTarget.name}"`);
      setDeleteTarget(null);
      await fetchSources();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败');
    }
  };

  /** 批量重排该来源下载失败的远程资源（不受自动补漏次数上限限制） */
  const handleRetryFailedDownloads = async (source: SourceItem) => {
    setRetryingFailedSourceIds((ids) => [...ids, source.id]);
    try {
      const { queued, skipped } = await retryFailedDownloads({
        sourceId: source.id,
        limit: 200,
      });
      if (queued > 0) {
        toast.success(
          `已为来源 "${source.name}" 排队 ${queued} 个失败下载${skipped > 0 ? `，跳过 ${skipped} 个` : ''}`,
          { description: '任务会按来源限速逐个重试，可在资源库查看下载状态' },
        );
      } else {
        toast.info(
          skipped > 0
            ? `来源 "${source.name}" 有 ${skipped} 个失败下载无法重试（来源已禁用或不允许镜像下载）`
            : `来源 "${source.name}" 没有下载失败的资源`,
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '重试失败下载失败');
    } finally {
      setRetryingFailedSourceIds((ids) => ids.filter((id) => id !== source.id));
    }
  };

  /** 清除同步记录：删除台账后，已彻底删除的条目会在下次同步时重新下载 */
  const handleClearSyncHistory = async () => {
    if (!resetTarget) return;
    try {
      const { deleted, cursorReset } = await clearSyncHistory(resetTarget.id);
      const cursorNote = cursorReset ? '，并已重置翻页游标' : '';
      toast.success(
        deleted > 0
          ? `已清除来源 "${resetTarget.name}" 的 ${deleted} 条下载记录${cursorNote}，下次同步会重新下载这些条目`
          : `来源 "${resetTarget.name}" 没有可清除的下载记录${cursorNote}`,
      );
      setResetTarget(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '清除下载记录失败');
    }
  };

  const columns: Column<SourceItem>[] = [
    {
      key: 'name',
      header: '来源名称',
      render: (s) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{s.name}</span>
          <span className="text-xs text-muted-foreground">{s.slug}</span>
        </div>
      ),
    },
    {
      key: 'sourceType',
      header: '类型',
      className: 'w-28',
      render: (s) => (
        <Badge variant="secondary">{SOURCE_TYPE_LABELS[s.sourceType] ?? s.sourceType}</Badge>
      ),
    },
    {
      key: 'enabled',
      header: '状态',
      className: 'w-20',
      render: (s) => (
        <Badge variant={s.enabled ? 'default' : 'outline'}>{s.enabled ? '启用' : '禁用'}</Badge>
      ),
    },
    {
      key: 'syncMode',
      header: '同步方式',
      className: 'w-28',
      render: (s) => {
        // 仅登记的同步型来源有获取方式；其它来源显示占位符
        if (!SYNC_SOURCE_TYPES.has(s.sourceType)) {
          return (
            <Badge variant="outline" className="text-xs">
              —
            </Badge>
          );
        }
        const mode = sourceSyncMode(s);
        return mode !== 'auto_download' ? (
          <Badge variant="secondary" className="text-xs">
            {mode === 'manual_review' ? '审核后下载' : '禁止下载'}
          </Badge>
        ) : (
          <Badge variant="default" className="text-xs">
            自动下载
          </Badge>
        );
      },
    },
    {
      key: 'autoSync',
      header: '自动同步',
      className: 'w-24',
      render: (s) => {
        if (!s.autoSyncIntervalHours || s.autoSyncIntervalHours < 1) {
          return (
            <Badge variant="outline" className="text-xs">
              —
            </Badge>
          );
        }
        return (
          <Badge variant="secondary" className="text-xs">
            {autoSyncIntervalLabel(s.autoSyncIntervalHours)}
          </Badge>
        );
      },
    },
    {
      key: 'lastSyncedAt',
      header: '上次同步',
      className: 'w-40',
      render: (s) => {
        const activeJob = activeSyncJobs[s.id];
        const isSyncing = Boolean(activeJob);
        const syncProgress = activeJob ? parseSyncProgress(activeJob) : null;
        const stoppingSync = stoppingSyncSourceIds.includes(s.id);
        if (isSyncing) {
          const progressParts: string[] = [];
          if (syncProgress?.itemsProcessed !== undefined) {
            progressParts.push(`已处理 ${syncProgress.itemsProcessed}`);
          }
          if (syncProgress?.downloadedCount !== undefined) {
            progressParts.push(`下载 ${syncProgress.downloadedCount}`);
          }
          if (syncProgress?.failedCount) progressParts.push(`失败 ${syncProgress.failedCount}`);
          return (
            <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <RefreshCw className="h-3 w-3 animate-spin" />
                {stoppingSync ? '正在停止…' : '下载中…'}
              </span>
              {progressParts.length > 0 && <span>{progressParts.join('，')}</span>}
            </div>
          );
        }
        if (s.lastSyncStatus === 'failed') {
          return (
            <div className="flex flex-col gap-0.5">
              <Badge variant="destructive" className="w-fit text-xs">
                同步失败
              </Badge>
              {s.lastSyncedAt && (
                <span className="text-xs text-muted-foreground">
                  {new Date(s.lastSyncedAt).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}
              {s.lastSyncError && (
                <span className="text-xs text-destructive line-clamp-1" title={s.lastSyncError}>
                  {s.lastSyncError}
                </span>
              )}
            </div>
          );
        }
        if (s.lastSyncStatus === 'completed') {
          return (
            <div className="flex flex-col gap-0.5">
              <Badge variant="success" className="w-fit text-xs">
                成功
              </Badge>
              {s.lastSyncedAt && (
                <span className="text-xs text-muted-foreground">
                  {new Date(s.lastSyncedAt).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}
            </div>
          );
        }
        if (s.lastSyncStatus === 'canceled') {
          return (
            <Badge variant="outline" className="w-fit text-xs">
              已停止
            </Badge>
          );
        }
        return (
          <span className="text-xs text-muted-foreground">
            {s.lastSyncedAt
              ? new Date(s.lastSyncedAt).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : '从未'}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: '操作',
      className: 'w-48 text-right',
      render: (s) => (
        <div className="flex flex-wrap justify-end gap-1">
          {SYNC_SOURCE_TYPES.has(s.sourceType) && activeSyncJobs[s.id] ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleStopSync(s)}
              disabled={stoppingSyncSourceIds.includes(s.id)}
              title="停止下载"
              aria-label={`停止下载：${s.name}`}
              className="gap-1 px-2 text-destructive hover:text-destructive"
            >
              <Square className="h-3.5 w-3.5" />
              <span>停止</span>
            </Button>
          ) : (
            SYNC_SOURCE_TYPES.has(s.sourceType) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleSync(s)}
                disabled={!s.enabled}
                title="开始下载"
                aria-label={`开始下载：${s.name}`}
                className="gap-1 px-2"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>下载</span>
              </Button>
            )
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => handleToggleEnabled(s)}
            title={s.enabled ? '禁用' : '启用'}
            aria-label={`${s.enabled ? '禁用' : '启用'}来源：${s.name}`}
            className="gap-1 px-2"
          >
            {s.enabled ? <PowerOff className="h-3.5 w-3.5" /> : <Power className="h-3.5 w-3.5" />}
            <span>{s.enabled ? '禁用' : '启用'}</span>
          </Button>
          {SYNC_SOURCE_TYPES.has(s.sourceType) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleRetryFailedDownloads(s)}
              disabled={retryingFailedSourceIds.includes(s.id)}
              title="重试下载失败的远程资源（最多 200 条）"
              aria-label={`重试下载失败的远程资源：${s.name}`}
              className="gap-1 px-2"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重试</span>
            </Button>
          )}
          {SYNC_SOURCE_TYPES.has(s.sourceType) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setResetTarget(s)}
              title="清除下载记录（允许重新下载已删除的条目）"
              aria-label={`清除下载记录：${s.name}`}
              className="gap-1 px-2"
            >
              <History className="h-3.5 w-3.5" />
              <span>清除记录</span>
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => openEdit(s)}>
            编辑
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDeleteTarget(s)}
            className="text-destructive hover:text-destructive"
          >
            删除
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="来源管理" description="管理外部资源来源配置和策略">
        <Button size="sm" className="gap-1" onClick={openCreate}>
          <Plus className="h-4 w-4" />
          新建来源
        </Button>
      </PageHeader>

      <DataTable
        columns={columns}
        data={sources}
        loading={loading}
        error={error ?? undefined}
        onRetry={fetchSources}
        emptyTitle="暂无来源"
        emptyDescription="创建来源配置来管理外部资源导入策略"
        keyExtractor={(s) => s.id}
      />

      {/* 新建/编辑 Dialog */}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) {
            setEditingSource(null);
            resetForm();
          }
        }}
      >
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingSource ? '编辑来源' : '新建来源'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="source-name">名称 *</Label>
                <Input
                  id="source-name"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="来源名称"
                  maxLength={100}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="source-slug">标识符 *</Label>
                <Input
                  id="source-slug"
                  value={formSlug}
                  onChange={(e) => setFormSlug(e.target.value.replace(/[^a-z0-9-]/g, ''))}
                  placeholder="my-source"
                  maxLength={50}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>来源类型 *</Label>
                <Select value={formSourceType} onValueChange={setFormSourceType}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SOURCE_TYPES.map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="source-base-url">
                  {formSourceType === 'rss' ? 'Feed 地址' : 'Base URL'}
                  {formSourceType === 'rss' && ' *'}
                </Label>
                <Input
                  id="source-base-url"
                  value={formBaseUrl}
                  onChange={(e) => setFormBaseUrl(e.target.value)}
                  placeholder={
                    formSourceType === 'rss'
                      ? 'https://example.com/feed.xml'
                      : 'https://example.com'
                  }
                />
                {formSourceType === 'rss' && (
                  <p className="text-xs text-muted-foreground">
                    支持 RSS 2.0 / Atom / JSON Feed；条目带 enclosure 或 media:content
                    时下载附件，否则只记录页面链接。
                  </p>
                )}
              </div>
            </div>
            {/* 同步来源（civitai / github / rss）设置 */}
            {isSyncSource && (
              <div className="space-y-3 border rounded-md p-3">
                <Label className="text-sm font-medium">同步设置</Label>
                {formSourceType === 'github' && (
                  <div className="space-y-2">
                    <Label htmlFor="source-github-repo" className="text-xs">
                      仓库 *
                    </Label>
                    <Input
                      id="source-github-repo"
                      value={formGithubRepo}
                      onChange={(e) => setFormGithubRepo(e.target.value)}
                      placeholder="owner/repo 或 https://github.com/owner/repo"
                      maxLength={200}
                      className="h-8 text-xs"
                    />
                    <p className="text-xs text-muted-foreground">
                      同步该仓库的 Release 资产（无资产的 Release 回退到 tag
                      源码包）。私有仓库需配置 GITHUB_TOKEN。
                    </p>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">获取方式</Label>
                    <Select
                      value={formSyncMode}
                      onValueChange={(value) => setFormSyncMode(value as SyncMode)}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto_download">
                          {formSourceType === 'civitai' ? '自动下载图片' : '自动下载文件'}
                        </SelectItem>
                        <SelectItem value="manual_review">仅同步元数据，可审核后下载</SelectItem>
                        <SelectItem value="downloads_disabled">仅同步元数据，禁止下载</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="source-concurrency" className="text-xs">
                      下载并发
                    </Label>
                    <Input
                      id="source-concurrency"
                      type="number"
                      value={formMaxConcurrency}
                      onChange={(e) => setFormMaxConcurrency(e.target.value)}
                      min={1}
                      max={10}
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={formAllowSnapshot}
                    onChange={(e) => setFormAllowSnapshot(e.target.checked)}
                    className="rounded border-gray-300"
                  />
                  允许生成页面快照
                  <span className="text-muted-foreground">
                    资源详情页可手动抓取页面 HTML（archive_snapshot），用于日后追溯来源内容
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label htmlFor="source-rate-limit" className="text-xs">
                      每分钟请求上限
                    </Label>
                    <Input
                      id="source-rate-limit"
                      type="number"
                      value={formRateLimit}
                      onChange={(e) => setFormRateLimit(e.target.value)}
                      min={1}
                      max={1000}
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="source-download-interval" className="text-xs">
                      下载间隔（毫秒）
                    </Label>
                    <Input
                      id="source-download-interval"
                      type="number"
                      value={formDownloadInterval}
                      onChange={(e) => setFormDownloadInterval(e.target.value)}
                      min={0}
                      max={60000}
                      step={100}
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
                {formSourceType === 'civitai' && (
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <Label className="text-xs">排序</Label>
                      <Select value={formCivitaiSort} onValueChange={setFormCivitaiSort}>
                        <SelectTrigger className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Newest">最新</SelectItem>
                          <SelectItem value="Most Reactions">最多反应</SelectItem>
                          <SelectItem value="Most Comments">最多评论</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-xs">时间范围</Label>
                      <Select value={formCivitaiPeriod} onValueChange={setFormCivitaiPeriod}>
                        <SelectTrigger className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="AllTime">全部</SelectItem>
                          <SelectItem value="Year">一年</SelectItem>
                          <SelectItem value="Month">一月</SelectItem>
                          <SelectItem value="Week">一周</SelectItem>
                          <SelectItem value="Day">一天</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex items-end gap-2 pb-1">
                      <label className="flex items-center gap-1.5 text-xs">
                        <input
                          type="checkbox"
                          checked={formCivitaiNsfw}
                          onChange={(e) => setFormCivitaiNsfw(e.target.checked)}
                          className="rounded border-gray-300"
                        />
                        NSFW
                      </label>
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">每次同步数量</Label>
                    <Select value={formLimit} onValueChange={setFormLimit}>
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SYNC_LIMIT_PRESETS.map((value) => (
                          <SelectItem key={value} value={value}>
                            {value}
                          </SelectItem>
                        ))}
                        {/* 兼容非预设数量（如 GitHub 默认 30，或 API 直接写入的值） */}
                        {formLimit && !SYNC_LIMIT_PRESET_VALUES.has(formLimit) && (
                          <SelectItem value={formLimit}>{formLimit}</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">同步页数</Label>
                    <Select value={formMaxPages} onValueChange={setFormMaxPages}>
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SYNC_MAX_PAGES_PRESETS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                        {/* 兼容非预设页数，避免当前值不在候选项时触发器空白 */}
                        {formMaxPages && !SYNC_MAX_PAGES_PRESET_VALUES.has(formMaxPages) && (
                          <SelectItem value={formMaxPages}>{formMaxPages} 页</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {/* 同步按链推进：单个任务只抓「同步页数」页，抓完自动排下一个任务接着抓，
                    所以这里描述的是每个任务的分片大小，不是一次点击的总量。 */}
                <p className="text-[11px] text-muted-foreground">
                  同步页数是单个任务抓取的页数；抓完会自动继续，直到整个来源同步完成。
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">定时自动同步</Label>
                    <Select value={formAutoSyncInterval} onValueChange={setFormAutoSyncInterval}>
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {AUTO_SYNC_INTERVAL_OPTIONS.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                        {/* 兼容非预设间隔值（如 API 直接设置的 12 小时） */}
                        {formAutoSyncInterval !== 'off' &&
                          !AUTO_SYNC_INTERVAL_OPTIONS.some(
                            (o) => o.value === formAutoSyncInterval,
                          ) && (
                            <SelectItem value={formAutoSyncInterval}>
                              每 {formAutoSyncInterval} 小时
                            </SelectItem>
                          )}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-end pb-1">
                    <p className="text-xs text-muted-foreground">
                      到点自动拉取新内容；关闭则仅手动同步。
                    </p>
                  </div>
                </div>
                {/* 下载目录：从资源库文件夹里选，下载的资源自动归入该文件夹 */}
                <div className="space-y-2">
                  <Label htmlFor="source-download-folder" className="text-xs">
                    下载目录
                  </Label>
                  <Select
                    value={formDownloadCategoryId || NO_DOWNLOAD_FOLDER_VALUE}
                    onValueChange={(value) =>
                      setFormDownloadCategoryId(value === NO_DOWNLOAD_FOLDER_VALUE ? '' : value)
                    }
                  >
                    <SelectTrigger id="source-download-folder" className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_DOWNLOAD_FOLDER_VALUE}>不归档（默认）</SelectItem>
                      {folderOptions.map((folder) => (
                        <SelectItem key={folder.id} value={folder.id}>
                          {folder.label}
                        </SelectItem>
                      ))}
                      {/* 文件夹列表尚未加载完（或加载失败）时先兜住当前值，避免显示成「不归档」 */}
                      {formDownloadCategoryId &&
                        !folderOptions.some((folder) => folder.id === formDownloadCategoryId) && (
                          <SelectItem value={formDownloadCategoryId}>当前文件夹</SelectItem>
                        )}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    {folderOptions.length === 0
                      ? '资源库还没有文件夹，可在「资源库」页新建后再选；不选则不归档。'
                      : '同步下载的资源会自动归入所选文件夹；选「不归档」则不归入任何文件夹。'}
                  </p>
                </div>
              </div>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={formEnabled}
                onChange={(e) => setFormEnabled(e.target.checked)}
                className="rounded border-gray-300"
              />
              启用
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button onClick={handleSave} disabled={!formName.trim() || !formSlug.trim()}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(v) => {
          if (!v) setDeleteTarget(null);
        }}
        title="删除来源"
        description={`确定要删除来源 "${deleteTarget?.name}" 吗？其名下的资源仍会保留，但与其关联的定位器/溯源记录将失去来源归属，已接受的条款记录及限流配额会被一并清除。此操作不可撤销。`}
        variant="destructive"
        confirmLabel="删除"
        onConfirm={handleDelete}
      />

      {/* 清除下载记录确认 */}
      <ConfirmDialog
        open={!!resetTarget}
        onOpenChange={(v) => {
          if (!v) setResetTarget(null);
        }}
        title="清除下载记录"
        description={`清除来源 "${resetTarget?.name}" 的远端条目台账，并重置翻页游标（否则已翻过的页不会再被抓到）。清除后这些条目在下次同步时会重新下载；未被清除的已下载条目仍会被跳过。`}
        variant="destructive"
        confirmLabel="清除"
        onConfirm={handleClearSyncHistory}
      />
    </div>
  );
}
