import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => {
  const replace = vi.fn();
  const push = vi.fn();
  const back = vi.fn();
  return {
    replace,
    push,
    back,
    router: { replace, push, back },
    searchParams: new URLSearchParams(''),
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  usePathname: () => '/resources',
  useSearchParams: () => mocks.searchParams,
}));

// next/link 依赖 App Router 上下文，单测里替换成普通 <a>
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/lib/api/resources', () => ({
  listResources: vi.fn(),
  listResourceIds: vi.fn(),
  batchDeleteResources: vi.fn(),
  batchMirrorResources: vi.fn(),
  batchRestoreResources: vi.fn(),
  batchSetResourceCategory: vi.fn(),
  batchSetResourceFavorite: vi.fn(),
  canStreamZipToDisk: () => false,
  downloadResourcesZip: vi.fn(),
  exportResourceCatalog: vi.fn(),
  restoreResource: vi.fn(),
  softDeleteResource: vi.fn(),
  getResourcePreviewUrl: (id: string) => `/api/resources/${id}/preview`,
  getResourceThumbnailUrl: (id: string) => `/api/resources/${id}/thumbnail`,
}));

vi.mock('@/lib/api/categories', () => ({
  listCategories: vi.fn(),
  createCategory: vi.fn(),
  deleteCategory: vi.fn(),
  updateCategory: vi.fn(),
}));

import {
  batchDeleteResources,
  batchMirrorResources,
  batchRestoreResources,
  batchSetResourceFavorite,
  exportResourceCatalog,
  listResourceIds,
  listResources,
  softDeleteResource,
} from '@/lib/api/resources';
import type { CategoryTreeNode, ResourceListItem } from '@/lib/types';
import { ProcessingStatus, ResourceType } from '@aurum/shared-types';
import { listCategories, deleteCategory } from '@/lib/api/categories';
import { setResourceViewMode } from '@/lib/resource-view-mode';
import { toast } from 'sonner';
import { filterSignature, filtersFromSearchParams } from '@/lib/resource-filters';
import { writeViewMemory } from '@/lib/view-memory';
import ResourcesPage from './page';

describe('资源库只看收藏', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('');
    window.sessionStorage.clear();
    // 空结果：只验证筛选参数的传递，不触发缩略图/预览等重资源
    vi.mocked(listResources).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      totalPages: 0,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [] });
  });

  it('开启后请求带 isFavorite，并写进可分享的 URL', async () => {
    render(<ResourcesPage />);

    await waitFor(() => expect(listResources).toHaveBeenCalled());
    expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]?.isFavorite).toBeUndefined();

    await userEvent.click(screen.getByRole('button', { name: /只看收藏/ }));

    await waitFor(() => {
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({
        isFavorite: true,
        page: 1,
      });
    });
    // 收藏跨文件夹：URL 明确落到全库，刷新/分享后不会退回根目录
    await waitFor(() => {
      expect(mocks.replace).toHaveBeenCalled();
      const [url, options] = mocks.replace.mock.calls.at(-1) as [string, { scroll?: boolean }];
      const params = new URLSearchParams(url.replace(/^\?/, ''));
      expect(params.get('favorite')).toBe('true');
      expect(params.get('scope')).toBe('all');
      expect(options).toEqual({ scroll: false });
    });
  });

  it('在文件夹里开启时清掉文件夹筛选，退出后回到原文件夹', async () => {
    mocks.searchParams = new URLSearchParams('categoryId=c1');
    render(<ResourcesPage />);

    // 进入的是文件夹 A
    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({ categoryId: 'c1' }),
    );

    await userEvent.click(screen.getByRole('button', { name: /只看收藏/ }));

    // 收藏视图必须跨文件夹：只带 isFavorite，不再带 categoryId / uncategorized，
    // 否则只能看到文件夹 A 里的收藏（用户会以为其它收藏丢了）。
    await waitFor(() => {
      const params = vi.mocked(listResources).mock.calls.at(-1)?.[0];
      expect(params).toMatchObject({ isFavorite: true, page: 1 });
      expect(params?.categoryId).toBeUndefined();
      expect(params?.uncategorized).toBeUndefined();
    });
    await waitFor(() => {
      const [url] = mocks.replace.mock.calls.at(-1) as [string, { scroll?: boolean }];
      const params = new URLSearchParams(url.replace(/^\?/, ''));
      expect(params.get('favorite')).toBe('true');
      expect(params.get('scope')).toBe('all');
      expect(params.get('categoryId')).toBeNull();
    });

    // 退出收藏视图：回到进入前的文件夹，而不是把用户丢在全库视图
    await userEvent.click(screen.getByRole('button', { name: /只看收藏/ }));
    await waitFor(() => {
      const params = vi.mocked(listResources).mock.calls.at(-1)?.[0];
      expect(params).toMatchObject({ categoryId: 'c1' });
      expect(params?.isFavorite).toBeUndefined();
    });
  });
});

describe('资源库只看重复', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('');
    window.sessionStorage.clear();
    vi.mocked(listResources).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      totalPages: 0,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [] });
  });

  it('开启后请求带 duplicateOnly，并写进可分享的 URL', async () => {
    render(<ResourcesPage />);

    await waitFor(() => expect(listResources).toHaveBeenCalled());
    expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]?.duplicateOnly).toBeUndefined();

    await userEvent.click(screen.getByRole('button', { name: /只看重复/ }));

    await waitFor(() => {
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({
        duplicateOnly: true,
        page: 1,
      });
    });
    // 重复项可能散落在任意文件夹：URL 落到全库，刷新/分享后不会退回根目录
    await waitFor(() => {
      expect(mocks.replace).toHaveBeenCalled();
      const [url] = mocks.replace.mock.calls.at(-1) as [string, { scroll?: boolean }];
      const params = new URLSearchParams(url.replace(/^\?/, ''));
      expect(params.get('duplicate')).toBe('true');
      expect(params.get('scope')).toBe('all');
    });
  });

  it('在文件夹里开启时清掉文件夹筛选，退出后回到原文件夹', async () => {
    mocks.searchParams = new URLSearchParams('categoryId=c1');
    render(<ResourcesPage />);

    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({ categoryId: 'c1' }),
    );

    await userEvent.click(screen.getByRole('button', { name: /只看重复/ }));

    await waitFor(() => {
      const params = vi.mocked(listResources).mock.calls.at(-1)?.[0];
      expect(params).toMatchObject({ duplicateOnly: true, page: 1 });
      expect(params?.categoryId).toBeUndefined();
      expect(params?.uncategorized).toBeUndefined();
    });

    await userEvent.click(screen.getByRole('button', { name: /只看重复/ }));
    await waitFor(() => {
      const params = vi.mocked(listResources).mock.calls.at(-1)?.[0];
      expect(params).toMatchObject({ categoryId: 'c1' });
      expect(params?.duplicateOnly).toBeUndefined();
    });
  });
  it('收藏与重复同时开启时，最后退出的一方把用户送回原文件夹', async () => {
    mocks.searchParams = new URLSearchParams('categoryId=c1');
    render(<ResourcesPage />);

    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({ categoryId: 'c1' }),
    );

    await userEvent.click(screen.getByRole('button', { name: /只看收藏/ }));
    await userEvent.click(screen.getByRole('button', { name: /只看重复/ }));

    // 先退出收藏：重复视图仍生效，不能提前把文件夹还原回来
    await userEvent.click(screen.getByRole('button', { name: /只看收藏/ }));
    await waitFor(() => {
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({
        duplicateOnly: true,
      });
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]?.categoryId).toBeUndefined();
    });

    // 退出最后一个跨文件夹视图时才还原最初的文件夹
    await userEvent.click(screen.getByRole('button', { name: /只看重复/ }));
    await waitFor(() => {
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({ categoryId: 'c1' });
    });
  });
});

describe('资源库表格重复角标', () => {
  const duplicateResource: ResourceListItem = {
    id: 'dup-1',
    title: '重复图',
    description: null,
    originalFilename: 'dup.png',
    resourceType: ResourceType.image,
    mimeType: 'image/png',
    extension: 'png',
    sizeBytes: '2048',
    sha256: null,
    categoryId: null,
    source: null,
    author: null,
    isFavorite: false,
    processingStatus: ProcessingStatus.completed,
    duplicateOfId: 'origin-1',
    width: 100,
    height: 100,
    durationSeconds: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('');
    window.sessionStorage.clear();
    vi.mocked(listResources).mockResolvedValue({
      items: [duplicateResource],
      total: 1,
      page: 1,
      pageSize: 50,
      totalPages: 1,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [] });
    setResourceViewMode('table');
  });

  afterEach(() => {
    setResourceViewMode('grid');
  });

  it('批量选择态下点击重复角标只切换选中，不会跳转并丢失选择', async () => {
    const { container } = render(<ResourcesPage />);
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull());

    await userEvent.click(screen.getByRole('button', { name: /批量编辑/ }));
    const table = container.querySelector('table') as HTMLElement;
    await userEvent.click(within(table).getByTitle('与另一条资源内容重复'));

    expect(mocks.push).not.toHaveBeenCalled();
    expect(within(table).getByRole('checkbox', { name: '选择资源 重复图' })).toBeChecked();
  });

  it('普通态下重复角标携带当前筛选上下文跳转原资源', async () => {
    mocks.searchParams = new URLSearchParams('duplicate=true');
    const { container } = render(<ResourcesPage />);
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull());

    const table = container.querySelector('table') as HTMLElement;
    const link = within(table).getByTitle(
      '与另一条资源内容重复，点击查看原资源',
    ) as HTMLAnchorElement;
    const href = link.getAttribute('href') ?? '';
    const params = new URLSearchParams(href.split('?')[1] ?? '');
    expect(href.startsWith('/resources/origin-1?')).toBe(true);
    expect(params.get('duplicate')).toBe('true');
    expect(params.get('scope')).toBe('all');
  });
});

describe('资源库跨文件夹视图的还原位置', () => {
  const folder: CategoryTreeNode = {
    id: 'c1',
    name: '文件夹A',
    parentId: null,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    resourceCount: 0,
    children: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('categoryId=c1');
    window.sessionStorage.clear();
    vi.mocked(listResources).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      totalPages: 0,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [folder] });
  });

  it('待还原的文件夹被删除后，退出重复视图不会还原到已删除分类', async () => {
    render(<ResourcesPage />);
    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]).toMatchObject({ categoryId: 'c1' }),
    );
    await waitFor(() => expect(screen.getAllByText('文件夹A').length).toBeGreaterThan(0));

    // 进入重复视图：记下 c1，并清空文件夹条件
    await userEvent.click(screen.getByRole('button', { name: /只看重复/ }));
    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]?.duplicateOnly).toBe(true),
    );
    expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]?.categoryId).toBeUndefined();

    // 重复视图里仍能看到文件夹网格，直接删掉待还原的文件夹
    await userEvent.click(screen.getByTitle('删除'));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith('c1'));

    // 退出重复视图：不能把 categoryId 还原成已删除的 c1
    await userEvent.click(screen.getByRole('button', { name: /只看重复/ }));
    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]?.duplicateOnly).toBeUndefined(),
    );
    expect(vi.mocked(listResources).mock.calls.at(-1)?.[0]?.categoryId).toBeUndefined();
  });
});

describe('资源库位置记忆', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('');
    window.sessionStorage.clear();
    vi.mocked(listResources).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      totalPages: 0,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [] });
  });

  it('URL 未规范化（缺省 scope）时仍能按同一组筛选恢复页码', async () => {
    // 上一次离开时 URL 已被规范化，记忆键基于规范化后的筛选签名。
    const normalized = filtersFromSearchParams(new URLSearchParams('resourceType=image'));
    writeViewMemory({ query: `${filterSignature(normalized)}|50`, page: 3, scrollY: 0 });

    // 这次从只带 resourceType 的入口进入：首帧 URL 与上次不同，但筛选条件等价。
    mocks.searchParams = new URLSearchParams('resourceType=image');
    render(<ResourcesPage />);

    await waitFor(() => {
      expect(vi.mocked(listResources).mock.calls.some(([params]) => params?.page === 3)).toBe(true);
    });
  });
});

describe('资源库批量下载到本地', () => {
  const resourceIds = Array.from({ length: 205 }, (_, index) => `remote-${index}`);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('');
    window.sessionStorage.clear();
    // 列表本身留空，避免渲染大量卡片；全选走独立的 IDs 接口
    vi.mocked(listResources).mockResolvedValue({
      items: [],
      total: resourceIds.length,
      page: 1,
      pageSize: 50,
      totalPages: 5,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [] });
    vi.mocked(listResourceIds).mockResolvedValue({ ids: resourceIds, total: resourceIds.length });
    vi.mocked(batchMirrorResources).mockImplementation(async (chunk) => ({
      resourceIds: chunk,
      queued: chunk.length,
      skipped: 0,
      skippedResources: [],
    }));
  });

  it('大选择集按分片提交并汇总入队数量', async () => {
    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());

    await userEvent.click(screen.getByRole('button', { name: /批量编辑/ }));
    await userEvent.click(screen.getByRole('button', { name: /全选当前目录/ }));

    await waitFor(() => {
      const button = screen.getByRole('button', { name: /下载到本地/ }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });
    const listCallsBeforeSubmit = vi.mocked(listResources).mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: /下载到本地/ }));

    await waitFor(() => expect(batchMirrorResources).toHaveBeenCalledTimes(3));
    expect(vi.mocked(batchMirrorResources).mock.calls.map(([chunk]) => chunk.length)).toEqual([
      100, 100, 5,
    ]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('已加入下载队列 205 个资源'));
    // 成功后也要刷新列表
    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.length).toBeGreaterThan(listCallsBeforeSubmit),
    );
  });

  it('后续分片失败时保留已入队数量并刷新列表', async () => {
    vi.mocked(batchMirrorResources)
      .mockResolvedValueOnce({
        resourceIds: resourceIds.slice(0, 100),
        queued: 100,
        skipped: 0,
        skippedResources: [],
      })
      .mockRejectedValueOnce(new Error('网络中断'));

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());

    await userEvent.click(screen.getByRole('button', { name: /批量编辑/ }));
    await userEvent.click(screen.getByRole('button', { name: /全选当前目录/ }));
    await waitFor(() => {
      const button = screen.getByRole('button', { name: /下载到本地/ }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });
    const listCallsBeforeSubmit = vi.mocked(listResources).mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: /下载到本地/ }));

    // 已成功的批次数量要保留，并提示后续批次失败
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '已加入下载队列 100 个资源，后续批次提交失败',
        expect.objectContaining({ description: expect.stringContaining('网络中断') }),
      ),
    );
    // 失败路径也要刷新列表，让已入队的任务反映出来
    await waitFor(() =>
      expect(vi.mocked(listResources).mock.calls.length).toBeGreaterThan(listCallsBeforeSubmit),
    );
  });
});

function makeListItem(overrides: Partial<ResourceListItem> = {}): ResourceListItem {
  return {
    id: 'resource-0',
    title: '示例图片',
    description: null,
    originalFilename: 'sample.png',
    resourceType: ResourceType.image,
    mimeType: 'image/png',
    extension: 'png',
    sizeBytes: '2048',
    sha256: null,
    categoryId: null,
    source: null,
    author: null,
    isFavorite: false,
    processingStatus: ProcessingStatus.completed,
    duplicateOfId: null,
    width: 800,
    height: 600,
    durationSeconds: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

describe('资源库批量收藏与删除', () => {
  const resourceIds = Array.from({ length: 1205 }, (_, index) => `resource-${index}`);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('');
    window.sessionStorage.clear();
    // 列表留空：全选走独立的 IDs 接口，避免渲染上千张卡片
    vi.mocked(listResources).mockResolvedValue({
      items: [],
      total: resourceIds.length,
      page: 1,
      pageSize: 50,
      totalPages: 25,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [] });
    vi.mocked(listResourceIds).mockResolvedValue({ ids: resourceIds, total: resourceIds.length });
    vi.mocked(batchSetResourceFavorite).mockImplementation(async (chunk, isFavorite) => ({
      resourceIds: chunk,
      isFavorite,
      updated: chunk.length,
      failed: 0,
    }));
    vi.mocked(batchDeleteResources).mockImplementation(async (chunk) => ({
      resourceIds: chunk,
      deleted: chunk.length,
      failed: 0,
    }));
    vi.mocked(batchRestoreResources).mockImplementation(async (chunk) => ({
      resourceIds: chunk,
      restored: chunk.length,
      failed: 0,
      failedResourceIds: [],
    }));
  });

  const selectAll = async () => {
    await userEvent.click(screen.getByRole('button', { name: /批量编辑/ }));
    await userEvent.click(screen.getByRole('button', { name: /全选当前目录/ }));
    await waitFor(() => {
      const button = screen.getByRole('button', { name: '收藏' }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });
  };

  it('收藏按分片提交并汇总数量', async () => {
    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '收藏' }));

    await waitFor(() => expect(batchSetResourceFavorite).toHaveBeenCalledTimes(3));
    expect(vi.mocked(batchSetResourceFavorite).mock.calls.map(([chunk]) => chunk.length)).toEqual([
      500, 500, 205,
    ]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('已收藏 1205 个资源'));
  });

  it('提交过程中禁用批量操作按钮，避免重复提交', async () => {
    let resolveFirstChunk: (
      value: Awaited<ReturnType<typeof batchSetResourceFavorite>>,
    ) => void = () => {};
    const firstChunk = new Promise<Awaited<ReturnType<typeof batchSetResourceFavorite>>>(
      (resolve) => {
        resolveFirstChunk = resolve;
      },
    );
    vi.mocked(batchSetResourceFavorite)
      .mockReturnValueOnce(firstChunk)
      .mockImplementation(async (chunk, isFavorite) => ({
        resourceIds: chunk,
        isFavorite,
        updated: chunk.length,
        failed: 0,
      }));

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '收藏' }));
    await waitFor(() => expect(batchSetResourceFavorite).toHaveBeenCalledTimes(1));
    expect((screen.getByRole('button', { name: '收藏' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '批量删除' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    resolveFirstChunk({
      resourceIds: resourceIds.slice(0, 500),
      isFavorite: true,
      updated: 500,
      failed: 0,
    });

    await waitFor(() => expect(batchSetResourceFavorite).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('已收藏 1205 个资源'));
  });

  it('批量操作进行中拦截行内删除', async () => {
    vi.mocked(listResources).mockResolvedValue({
      items: [makeListItem()],
      total: 1,
      page: 1,
      pageSize: 50,
      totalPages: 1,
    });
    let resolveFirstChunk: (
      value: Awaited<ReturnType<typeof batchSetResourceFavorite>>,
    ) => void = () => {};
    const firstChunk = new Promise<Awaited<ReturnType<typeof batchSetResourceFavorite>>>(
      (resolve) => {
        resolveFirstChunk = resolve;
      },
    );
    vi.mocked(batchSetResourceFavorite)
      .mockReturnValueOnce(firstChunk)
      .mockImplementation(async (chunk, isFavorite) => ({
        resourceIds: chunk,
        isFavorite,
        updated: chunk.length,
        failed: 0,
      }));

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '收藏' }));
    await waitFor(() => expect(batchSetResourceFavorite).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(softDeleteResource).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith('正在处理批量操作，请稍候');

    resolveFirstChunk({
      resourceIds: resourceIds.slice(0, 500),
      isFavorite: true,
      updated: 500,
      failed: 0,
    });
    await waitFor(() => expect(batchSetResourceFavorite).toHaveBeenCalledTimes(3));
  });

  it('单条删除在途时不开始批量操作', async () => {
    vi.mocked(listResources).mockResolvedValue({
      items: [makeListItem()],
      total: 1,
      page: 1,
      pageSize: 50,
      totalPages: 1,
    });
    let resolveDelete: (value: { id: string; deletedAt: string }) => void = () => {};
    const deletePromise = new Promise<{ id: string; deletedAt: string }>((resolve) => {
      resolveDelete = resolve;
    });
    vi.mocked(softDeleteResource).mockReturnValueOnce(deletePromise);

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '删除' }));
    await userEvent.click(screen.getByRole('button', { name: '收藏' }));
    expect(batchSetResourceFavorite).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith('正在删除资源，请稍候');

    await act(async () => {
      resolveDelete({ id: 'resource-0', deletedAt: new Date().toISOString() });
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('已移到回收站', expect.anything()),
    );
  });

  it('后续分片失败时提示已成功的数量并保留选中', async () => {
    vi.mocked(batchSetResourceFavorite)
      .mockResolvedValueOnce({
        resourceIds: resourceIds.slice(0, 500),
        isFavorite: true,
        updated: 500,
        failed: 0,
      })
      .mockRejectedValueOnce(new Error('请求体过大'));

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '收藏' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '已收藏 500 个资源，后续批次提交失败',
        expect.objectContaining({ description: expect.stringContaining('请求体过大') }),
      ),
    );
    // 未处理的资源仍选中，按钮不因选择被清空而禁用
    expect((screen.getByRole('button', { name: '收藏' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('服务端一条都没更新时提示失败并保留选中', async () => {
    // 例如资源已被其它客户端删除：HTTP 成功但 updated 为 0
    vi.mocked(batchSetResourceFavorite).mockImplementation(async (chunk, isFavorite) => ({
      resourceIds: chunk,
      isFavorite,
      updated: 0,
      failed: chunk.length,
    }));

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '收藏' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('收藏失败，1205 个资源未能更新'));
    expect(toast.success).not.toHaveBeenCalled();
    // 保留选中，便于用户在刷新后核对/重试
    expect((screen.getByRole('button', { name: '收藏' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('删除按分片提交并汇总数量', async () => {
    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '批量删除' }));
    await userEvent.click(screen.getByRole('button', { name: '删除' }));

    await waitFor(() => expect(batchDeleteResources).toHaveBeenCalledTimes(3));
    expect(vi.mocked(batchDeleteResources).mock.calls.map(([chunk]) => chunk.length)).toEqual([
      500, 500, 205,
    ]);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '已将 1205 个资源移到回收站',
        expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) }),
      ),
    );
  });

  it('删除后续分片失败时保留未处理的选择，并只对已删除部分提供撤销', async () => {
    vi.mocked(batchDeleteResources)
      .mockResolvedValueOnce({
        resourceIds: resourceIds.slice(0, 500),
        deleted: 500,
        failed: 0,
      })
      .mockRejectedValueOnce(new Error('网络中断'));

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '批量删除' }));
    await userEvent.click(screen.getByRole('button', { name: '删除' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '已将 500 个资源移到回收站，后续批次提交失败',
        expect.objectContaining({
          description: expect.stringContaining('网络中断'),
          action: expect.objectContaining({ label: '撤销' }),
        }),
      ),
    );

    // 撤销必须只恢复已完整执行完的第 1 片，而不是整个选择集
    const errorCall = vi
      .mocked(toast.error)
      .mock.calls.find(([message]) => message === '已将 500 个资源移到回收站，后续批次提交失败');
    const undoAction = (errorCall?.[1] as { action?: { onClick: () => void } } | undefined)?.action;
    expect(undoAction).toBeDefined();
    await act(async () => {
      undoAction?.onClick();
    });
    await waitFor(() => expect(batchRestoreResources).toHaveBeenCalledTimes(1));
    expect(vi.mocked(batchRestoreResources).mock.calls[0][0]).toEqual(resourceIds.slice(0, 500));

    // 未处理的 705 条（第 2、3 片）应被重新选中，且必须是原来那两片而不是前 705 条
    await userEvent.click(screen.getByRole('button', { name: '收藏' }));
    await waitFor(() => expect(batchSetResourceFavorite).toHaveBeenCalledTimes(2));
    expect(vi.mocked(batchSetResourceFavorite).mock.calls.map(([chunk]) => chunk)).toEqual([
      resourceIds.slice(500, 1000),
      resourceIds.slice(1000),
    ]);
  });

  it('已处理分片存在未删除项时不提供撤销，避免误恢复回收站资源', async () => {
    vi.mocked(batchDeleteResources)
      .mockResolvedValueOnce({
        resourceIds: resourceIds.slice(0, 500),
        // 其中 1 条本就不在资源库（例如被其它客户端删除）
        deleted: 499,
        failed: 1,
      })
      .mockRejectedValueOnce(new Error('网络中断'));

    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '批量删除' }));
    await userEvent.click(screen.getByRole('button', { name: '删除' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '已将 499 个资源移到回收站，后续批次提交失败',
        expect.objectContaining({
          description: expect.stringContaining('部分资源未能删除'),
          action: undefined,
        }),
      ),
    );
    expect(batchRestoreResources).not.toHaveBeenCalled();
  });

  it('撤销按分片恢复并汇总数量，连点只提交一次', async () => {
    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());
    await selectAll();

    await userEvent.click(screen.getByRole('button', { name: '批量删除' }));
    await userEvent.click(screen.getByRole('button', { name: '删除' }));

    const successCall = vi
      .mocked(toast.success)
      .mock.calls.find(([message]) => message === '已将 1205 个资源移到回收站');
    const action = (successCall?.[1] as { action?: { onClick: () => void } } | undefined)?.action;
    expect(action).toBeDefined();

    await act(async () => {
      // 同一批仍在途时第二次点击必须被 per-ID 锁挡掉
      action?.onClick();
      action?.onClick();
    });

    await waitFor(() => expect(batchRestoreResources).toHaveBeenCalledTimes(3));
    expect(vi.mocked(batchRestoreResources).mock.calls.map(([chunk]) => chunk.length)).toEqual([
      500, 500, 205,
    ]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('已恢复 1205 个资源'));
  });
});

describe('资源库导出清单', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchParams = new URLSearchParams('');
    window.sessionStorage.clear();
    vi.mocked(listResources).mockResolvedValue({
      items: [],
      total: 2,
      page: 1,
      pageSize: 50,
      totalPages: 1,
    });
    vi.mocked(listCategories).mockResolvedValue({ items: [] });
    vi.mocked(exportResourceCatalog).mockResolvedValue({ count: 2, filename: '资源清单.csv' });
  });

  it('用当前筛选导出，不带分页参数', async () => {
    render(<ResourcesPage />);
    await waitFor(() => expect(listResources).toHaveBeenCalled());

    await userEvent.click(screen.getByRole('button', { name: '导出清单' }));
    await userEvent.click(screen.getByRole('button', { name: 'CSV' }));

    await waitFor(() => expect(exportResourceCatalog).toHaveBeenCalled());
    const [params, format] = vi.mocked(exportResourceCatalog).mock.calls[0];
    expect(format).toBe('csv');
    expect(params).toMatchObject({
      uncategorized: true,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
    expect(params).not.toHaveProperty('page');
    expect(params).not.toHaveProperty('pageSize');
    expect(toast.success).toHaveBeenCalledWith('已导出 2 条清单');
  });
});
