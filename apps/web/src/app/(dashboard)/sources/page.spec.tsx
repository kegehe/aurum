import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SourceItem } from '@/lib/types';
import { listSources, updateSource } from '@/lib/api/sources';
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
  beforeEach(() => {
    vi.mocked(listSources).mockResolvedValue({
      items: [makeSource()],
      total: 1,
      page: 1,
      pageSize: 100,
      totalPages: 1,
    });
    vi.mocked(updateSource).mockResolvedValue(makeSource());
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
    expect(JSON.parse(payload.config ?? '{}')).toMatchObject({
      repo: 'owner/repo',
      limit: 30,
      maxPages: 4,
      cursor: '2',
    });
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
