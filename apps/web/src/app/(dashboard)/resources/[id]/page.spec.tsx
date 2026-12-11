import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ResourceDetail } from '@/lib/types';
import { getResource, getResourceNeighbors } from '@/lib/api/resources';
import ResourceDetailPage from './page';

const replace = vi.fn();

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'res-1' }),
  useRouter: () => ({ replace, push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams('q=cat'),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/api/resources', () => ({
  getResource: vi.fn(),
  getResourceNeighbors: vi.fn(),
  updateResource: vi.fn(),
  batchSetResourceFavorite: vi.fn(),
  softDeleteResource: vi.fn(),
  restoreResource: vi.fn(),
  reprocessResource: vi.fn(),
  getResourceDownloadUrl: vi.fn((id: string) => `/api/resources/${id}/download`),
  getResourcePreviewUrl: vi.fn((id: string) => `/api/resources/${id}/preview`),
  getResourceThumbnailUrl: vi.fn((id: string) => `/api/resources/${id}/thumbnail`),
  getResourceFileDownloadUrl: vi.fn((id: string) => `/api/resources/${id}/files/file-1`),
  checkResourceLocators: vi.fn(),
  mirrorRemoteResource: vi.fn(),
  captureResourceSnapshot: vi.fn(),
}));

vi.mock('@/lib/api/ingestion', () => ({
  cancelIngestionJob: vi.fn(),
  listIngestionJobs: vi.fn(async () => ({
    items: [],
    total: 0,
    page: 1,
    pageSize: 1,
    totalPages: 0,
  })),
}));

vi.mock('@/lib/api/categories', () => ({
  listCategories: vi.fn(async () => ({ items: [] })),
}));

/** 外链资源：没有任何 locator，也没有本地文件 → 详情页没有可渲染的预览 */
function externalResourceWithoutLocators(): ResourceDetail {
  return {
    id: 'res-1',
    title: '外链资源',
    description: null,
    originalFilename: 'x',
    resourceType: 'image',
    mimeType: 'image/jpeg',
    extension: 'jpg',
    sizeBytes: '0',
    sha256: null,
    categoryId: null,
    source: null,
    author: null,
    acquisitionMode: 'link_only',
    sourceId: 'source-1',
    isFavorite: false,
    processingStatus: 'pending',
    duplicateOfId: null,
    width: null,
    height: null,
    durationSeconds: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    files: [],
    locators: [],
    isDuplicate: false,
    duplicateOf: null,
  } as unknown as ResourceDetail;
}

describe('资源详情页的相邻资源导航', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getResource).mockResolvedValue(externalResourceWithoutLocators());
  });

  it('没有可预览内容时仍然显示上一个/下一个', async () => {
    vi.mocked(getResourceNeighbors).mockResolvedValue({
      previousId: 'res-0',
      nextId: 'res-2',
      currentIndex: 2,
      total: 5,
    });

    render(<ResourceDetailPage />);

    const previous = await screen.findByRole('button', { name: '上一个资源' });
    const next = screen.getByRole('button', { name: '下一个资源' });
    expect(previous).toBeEnabled();
    expect(next).toBeEnabled();
    expect(screen.getByText('2 / 5')).toBeInTheDocument();

    // 切换相邻资源时保留列表的筛选上下文
    await userEvent.click(next);
    expect(replace).toHaveBeenCalledWith('/resources/res-2?q=cat');
  });

  it('列表首尾时对应方向不可用', async () => {
    vi.mocked(getResourceNeighbors).mockResolvedValue({
      previousId: null,
      nextId: 'res-2',
      currentIndex: 1,
      total: 5,
    });

    render(<ResourceDetailPage />);

    expect(await screen.findByRole('button', { name: '上一个资源' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下一个资源' })).toBeEnabled();
  });

  it('资源不属于任何列表上下文时隐藏导航', async () => {
    vi.mocked(getResourceNeighbors).mockResolvedValue({
      previousId: null,
      nextId: null,
      currentIndex: null,
      total: 0,
    });

    render(<ResourceDetailPage />);

    await waitFor(() => expect(getResource).toHaveBeenCalled());
    await waitFor(() => expect(getResourceNeighbors).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '上一个资源' })).toBeNull();
    expect(screen.queryByRole('button', { name: '下一个资源' })).toBeNull();
  });
});
