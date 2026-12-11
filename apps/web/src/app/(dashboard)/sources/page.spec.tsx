import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SourceItem } from '@/lib/types';
import { clearSyncHistory, listSources, updateSource } from '@/lib/api/sources';
import SourcesPage from './page';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('@/lib/api/sources', () => ({
  listSources: vi.fn(),
  createSource: vi.fn(),
  updateSource: vi.fn(),
  deleteSource: vi.fn(),
  syncSource: vi.fn(),
  getIngestionJob: vi.fn(),
  cancelIngestionJob: vi.fn(),
  listIngestionJobs: vi.fn(async () => ({
    items: [],
    total: 0,
    page: 1,
    pageSize: 100,
    totalPages: 0,
  })),
  clearSyncHistory: vi.fn(),
}));

vi.mock('@/lib/api/ingestion', () => ({
  retryFailedDownloads: vi.fn(),
}));

vi.mock('@/lib/api/categories', () => ({
  listCategories: vi.fn(async () => ({ items: [] })),
}));

function makeSource(overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    id: 'src-github',
    name: 'GitHub 仓库',
    slug: 'github-repo',
    baseUrl: null,
    sourceType: 'github',
    enabled: true,
    allowedModes: 'link_only,mirror_file',
    termsUrl: null,
    robotsUrl: null,
    rateLimitPerMinute: 30,
    downloadIntervalMs: 1000,
    maxConcurrency: 4,
    requiresReview: false,
    config: JSON.stringify({
      repo: 'owner/repo',
      limit: 30,
      maxPages: 4,
      cursor: '2',
    }),
    autoSyncIntervalHours: null,
    downloadDirectory: null,
    downloadCategoryId: null,
    lastSyncedAt: null,
    lastSyncStatus: null,
    lastSyncError: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function fieldCombobox(label: string): HTMLElement {
  const labelEl = screen.getByText(label, { selector: 'label' });
  const combo = labelEl.parentElement?.querySelector('[role="combobox"]');
  if (!(combo instanceof HTMLElement)) {
    throw new Error(`找不到「${label}」下拉框`);
  }
  return combo;
}

describe('来源编辑框的同步数量与页数', () => {
  const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

  afterEach(() => {
    if (scrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoView);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(clearSyncHistory).mockResolvedValue({ deleted: 0, cursorReset: true });
    vi.mocked(listSources).mockResolvedValue({
      items: [makeSource()],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });
    vi.mocked(updateSource).mockResolvedValue(makeSource());
  });

  it('编辑名称时保留 API 配置的下载禁令', async () => {
    vi.mocked(listSources).mockResolvedValue({
      items: [makeSource({ allowedModes: 'link_only,metadata_only', requiresReview: false })],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });
    const user = userEvent.setup();
    render(<SourcesPage />);

    await user.click(await screen.findByRole('button', { name: '编辑' }));
    expect(fieldCombobox('获取方式')).toHaveTextContent('仅同步元数据，禁止下载');
    await user.clear(screen.getByLabelText('名称 *'));
    await user.type(screen.getByLabelText('名称 *'), '改个名字');
    await user.click(screen.getByRole('button', { name: '保存' }));

    const payload = vi.mocked(updateSource).mock.calls[0][1];
    expect(payload.allowedModes).toBeUndefined();
    expect(payload.requiresReview).toBeUndefined();
  });

  it('单独启用页面快照时保留下载禁令和同步期间推进的游标', async () => {
    let savedSource = makeSource({
      allowedModes: 'link_only,metadata_only',
      requiresReview: false,
    });
    vi.mocked(listSources).mockResolvedValue({
      items: [savedSource],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });
    vi.mocked(updateSource).mockImplementation(async (_id, payload) => {
      savedSource = {
        ...savedSource,
        config: payload.config === undefined ? savedSource.config : payload.config,
      };
      return savedSource;
    });
    const user = userEvent.setup();
    render(<SourcesPage />);

    await user.click(await screen.findByRole('button', { name: '编辑' }));
    savedSource = {
      ...savedSource,
      config: JSON.stringify({ repo: 'owner/repo', limit: 30, maxPages: 4, cursor: '3' }),
    };
    await user.click(screen.getByRole('checkbox', { name: /允许生成页面快照/ }));
    await user.click(screen.getByRole('button', { name: '保存' }));

    const payload = vi.mocked(updateSource).mock.calls[0][1];
    expect(payload.allowSnapshot).toBe(true);
    expect(payload.allowedModes).toBeUndefined();
    expect(payload.requiresReview).toBeUndefined();
    expect(payload.config).toBeUndefined();
    expect(JSON.parse(savedSource.config ?? '{}').cursor).toBe('3');
  });

  it('关闭来源唯一允许的快照模式时只发送快照变更', async () => {
    vi.mocked(listSources).mockResolvedValue({
      items: [makeSource({ allowedModes: 'archive_snapshot', requiresReview: true })],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });
    const user = userEvent.setup();
    render(<SourcesPage />);

    await user.click(await screen.findByRole('button', { name: '编辑' }));
    await user.click(screen.getByRole('checkbox', { name: /允许生成页面快照/ }));
    await user.click(screen.getByRole('button', { name: '保存' }));

    const payload = vi.mocked(updateSource).mock.calls[0][1];
    expect(payload.allowSnapshot).toBe(false);
    expect(payload.allowedModes).toBeUndefined();
    expect(payload.requiresReview).toBeUndefined();
  });

  it('非预设的 limit / maxPages 会显示当前值，保存其它字段时不改写', async () => {
    const user = userEvent.setup();
    render(<SourcesPage />);

    await user.click(await screen.findByRole('button', { name: '编辑' }));

    expect(fieldCombobox('每次同步数量')).toHaveTextContent(/^30$/);
    expect(fieldCombobox('同步页数')).toHaveTextContent(/^4 页$/);

    await user.clear(screen.getByLabelText('名称 *'));
    await user.type(screen.getByLabelText('名称 *'), '改个名字');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(updateSource).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(updateSource).mock.calls[0][1];
    expect(payload.config).toBeUndefined();
  });

  it('实际更改 GitHub 仓库时提交配置并清除旧游标', async () => {
    const user = userEvent.setup();
    render(<SourcesPage />);
    await user.click(await screen.findByRole('button', { name: '编辑' }));
    const repo = screen.getByLabelText('仓库 *');
    await user.clear(repo);
    await user.type(repo, 'owner/new-repo');
    await user.click(screen.getByRole('button', { name: '保存' }));

    const payload = vi.mocked(updateSource).mock.calls[0][1];
    expect(JSON.parse(payload.config ?? '{}')).toEqual({
      repo: 'owner/new-repo',
      limit: 30,
      maxPages: 4,
    });
  });

  it('修改同步页数时只提交页数，保留提交前推进的游标', async () => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    const user = userEvent.setup();
    let current = makeSource();
    vi.mocked(updateSource).mockImplementation(async (_id, payload) => {
      current = {
        ...current,
        config:
          payload.config ??
          JSON.stringify({ ...JSON.parse(current.config ?? '{}'), maxPages: payload.syncMaxPages }),
      };
      return current;
    });
    render(<SourcesPage />);
    await user.click(await screen.findByRole('button', { name: '编辑' }));
    current = { ...current, config: '{"repo":"owner/repo","limit":30,"maxPages":4,"cursor":"3"}' };
    fieldCombobox('同步页数').focus();
    await user.keyboard('{Enter}');
    const option = await screen.findByRole('option', { name: '5 页' });
    option.focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(updateSource).toHaveBeenCalledWith(
      current.id,
      expect.objectContaining({ config: undefined, syncLimit: undefined, syncMaxPages: 5 }),
    );
    expect(JSON.parse(current.config ?? '{}')).toMatchObject({ cursor: '3', maxPages: 5 });
  });

  it('预设数量和页数仍按原标签显示', async () => {
    vi.mocked(listSources).mockResolvedValue({
      items: [
        makeSource({
          config: JSON.stringify({ repo: 'owner/repo', limit: 100, maxPages: 1 }),
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });

    const user = userEvent.setup();
    render(<SourcesPage />);
    await user.click(await screen.findByRole('button', { name: '编辑' }));

    expect(fieldCombobox('每次同步数量')).toHaveTextContent(/^100$/);
    expect(fieldCombobox('同步页数')).toHaveTextContent(/^1 页$/);
  });
});

describe('来源操作列', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(clearSyncHistory).mockResolvedValue({ deleted: 0, cursorReset: true });
    vi.mocked(listSources).mockResolvedValue({
      items: [makeSource()],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });
  });

  it('同步操作带可见标签，清除下载记录仍需确认', async () => {
    const user = userEvent.setup();
    render(<SourcesPage />);

    const sync = await screen.findByRole('button', { name: '开始下载：GitHub 仓库' });
    const toggle = screen.getByRole('button', { name: '禁用来源：GitHub 仓库' });
    const retry = screen.getByRole('button', { name: '重试下载失败的远程资源：GitHub 仓库' });
    const clear = screen.getByRole('button', { name: '清除下载记录：GitHub 仓库' });

    expect(sync).toHaveTextContent('下载');
    expect(toggle).toHaveTextContent('禁用');
    expect(retry).toHaveTextContent('重试');
    expect(clear).toHaveTextContent('清除记录');

    await user.click(clear);
    expect(screen.getByRole('heading', { name: '清除下载记录' })).toBeInTheDocument();
    expect(clearSyncHistory).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /^清除$/ }));
    expect(clearSyncHistory).toHaveBeenCalledWith('src-github');
  });
});
