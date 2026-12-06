import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssetSummary } from '@/lib/api/assets';
import {
  listAssetCovers,
  listAssets,
  getAsset,
  getAssetExport,
  getAssetPreview,
  listAssetVersions,
} from '@/lib/api/assets';
import LibraryPage from './page';

// 减少动态效果的用例会替换全局 matchMedia；断言失败时也要还原，避免污染后续文件
afterEach(() => {
  vi.unstubAllGlobals();
});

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

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('@/lib/api/assets', () => ({
  listAssets: vi.fn(),
  listAssetCovers: vi.fn(),
  listAssetVersions: vi.fn(),
  getAsset: vi.fn(),
  getAssetPreview: vi.fn(),
  assetPreviewSignal: () => new AbortController().signal,
  getAssetExport: vi.fn(),
  diffAssetVersions: vi.fn(),
  archiveAsset: vi.fn(),
  captureAssetSnapshot: vi.fn(),
  seedSampleAsset: vi.fn(),
  toggleAssetFavorite: vi.fn(),
  assetCoverUrl: (id: string) => '/covers/' + id,
}));

function makeAsset(id: string, name: string): AssetSummary {
  return {
    id,
    slug: id,
    name,
    kind: 'component',
    subtype: null,
    description: null,
    format: 'package',
    status: 'published',
    favorite: false,
    tags: [],
    hasCover: false,
    coverStatus: 'succeeded',
    coverError: null,
    palette: [],
    states: [],
    tokens: [],
    animated: false,
    version: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const FIRST_PAGE = Array.from({ length: 24 }, (_, index) =>
  makeAsset('a' + index, 'Asset ' + index),
);

function mockPages() {
  vi.mocked(listAssets).mockImplementation(async (params) => {
    if (!params.cursor) return { items: FIRST_PAGE, nextCursor: 'a23' };
    return { items: [makeAsset('b1', 'Asset 第25个')], nextCursor: null };
  });
}

describe('资产库分页', () => {
  beforeEach(() => {
    mockPages();
  });

  it('超过 24 个资产时可以继续加载', async () => {
    render(<LibraryPage />);

    expect(await screen.findAllByText('Asset 0')).not.toHaveLength(0);
    expect(screen.queryAllByText('Asset 第25个')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: /加载更多/ }));

    expect(await screen.findAllByText('Asset 第25个')).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: /加载更多/ })).not.toBeInTheDocument();
    expect(vi.mocked(listAssets).mock.calls.map((call) => call[0].cursor)).toEqual([
      undefined,
      'a23',
    ]);
  });

  it('打开只看收藏后请求带 favorite=true，并重置游标', async () => {
    render(<LibraryPage />);
    await screen.findAllByText('Asset 0');

    await userEvent.click(screen.getByRole('button', { name: /只看收藏/ }));

    await waitFor(() => {
      const lastCall = vi.mocked(listAssets).mock.calls.at(-1)?.[0];
      expect(lastCall?.favorite).toBe('true');
      expect(lastCall?.cursor).toBeUndefined();
    });
  });

  it('切换筛选后从第一页重新开始，不会沿用旧游标', async () => {
    render(<LibraryPage />);

    await screen.findAllByText('Asset 0');
    await userEvent.click(screen.getByRole('button', { name: /加载更多/ }));
    await screen.findAllByText('Asset 第25个');

    await userEvent.type(screen.getByPlaceholderText('搜索名称、slug、描述'), '按钮');

    await waitFor(() => {
      const lastCall = vi.mocked(listAssets).mock.calls.at(-1)?.[0];
      expect(lastCall?.cursor).toBeUndefined();
      expect(lastCall?.q).toBe('按钮');
    });
    expect(await screen.findByRole('button', { name: /加载更多/ })).toBeInTheDocument();
  });

  it('封面生成中只查询未完成的封面，不重拉已加载列表', async () => {
    vi.mocked(listAssets).mockImplementation(async (params) => {
      if (!params.cursor) {
        return {
          items: [{ ...FIRST_PAGE[0], coverStatus: 'pending' as const }, ...FIRST_PAGE.slice(1)],
          nextCursor: 'a23',
        };
      }
      return { items: [makeAsset('b1', 'Asset 第25个')], nextCursor: null };
    });
    vi.mocked(listAssetCovers).mockResolvedValue({
      items: [{ id: 'a0', hasCover: true, coverStatus: 'succeeded', coverError: null }],
    });

    render(<LibraryPage />);

    await screen.findAllByText('Asset 0');
    await userEvent.click(screen.getByRole('button', { name: /加载更多/ }));
    await screen.findAllByText('Asset 第25个');
    const listCalls = vi.mocked(listAssets).mock.calls.length;

    await waitFor(
      () => {
        expect(vi.mocked(listAssetCovers)).toHaveBeenCalledWith(['a0']);
        expect(screen.getByRole('img', { name: 'Asset 0 封面' })).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
    expect(vi.mocked(listAssets)).toHaveBeenCalledTimes(listCalls);
    expect(
      vi.mocked(listAssets).mock.calls.filter((call) => call[0].cursor === 'a23'),
    ).toHaveLength(1);
    expect(screen.getAllByText('Asset 第25个')).not.toHaveLength(0);
  });

  it('动效 tab 同时请求 animation 与微交互组件', async () => {
    render(<LibraryPage />);
    await screen.findAllByText('Asset 0');

    // 标签里也可能有「动效」按钮；tab 在 DOM 中排在最前
    await userEvent.click(screen.getAllByRole('button', { name: '动效' })[0]);

    await waitFor(() => {
      const last = vi.mocked(listAssets).mock.calls.at(-1)?.[0];
      expect(last?.animated).toBe('true');
      expect(last?.kind).toBeUndefined();
    });
  });

  it('动效资产在卡片里加载实时预览，重播不重新请求', async () => {
    vi.mocked(listAssets).mockResolvedValue({
      items: [
        {
          ...makeAsset('anim-1', '动效卡'),
          animated: true,
          version: { id: 'v-anim', versionNumber: 1, publishedAt: null },
        },
      ],
      nextCursor: null,
    });
    vi.mocked(getAssetPreview).mockResolvedValue({
      html: '<!doctype html><html><body>animated</body></html>',
      css: '',
      js: '',
      classes: [],
      contentHash: 'hash',
      cssBytes: 0,
      jsBytes: 0,
    });

    render(<LibraryPage />);

    await waitFor(() => expect(vi.mocked(getAssetPreview).mock.calls[0]?.[0]).toBe('anim-1'));
    expect(await screen.findByTitle('动效卡 实时预览')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '重播 动效卡 动效' }));

    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle('动效卡 实时预览')).toBeInTheDocument();
  });

  it('点击已经载入动效预览的卡片不会重复下载同一份预览', async () => {
    const asset = {
      ...makeAsset('anim-cache', '缓存动效卡'),
      animated: true,
      version: { id: 'v-cache', versionNumber: 1, publishedAt: null },
    };
    vi.mocked(listAssets).mockResolvedValue({ items: [asset], nextCursor: null });
    vi.mocked(getAssetPreview).mockResolvedValue({
      html: '<!doctype html><html><body>cached</body></html>',
      css: '',
      js: '',
      classes: [],
      contentHash: 'hash',
      cssBytes: 0,
      jsBytes: 0,
    });
    vi.mocked(getAsset).mockResolvedValue({
      ...asset,
      whenToUse: null,
      manifest: null,
      content: null,
      files: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    vi.mocked(listAssetVersions).mockResolvedValue({ items: [] });
    vi.mocked(getAssetExport).mockResolvedValue({ format: 'react', files: [] });

    render(<LibraryPage />);
    await waitFor(() => expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1));
    await screen.findByTitle('缓存动效卡 实时预览');

    await userEvent.click(screen.getByRole('button', { name: '查看 缓存动效卡 详情' }));

    await waitFor(() => expect(vi.mocked(getAsset)).toHaveBeenCalledWith('anim-cache'));
    expect(await screen.findByText('生成封面')).toBeInTheDocument();
    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1);
  });

  it('系统开启减少动态效果时不挂实时预览', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    vi.mocked(listAssets).mockResolvedValue({
      items: [
        {
          ...makeAsset('anim-2', '静止卡'),
          animated: true,
          version: { id: 'v-anim-2', versionNumber: 1, publishedAt: null },
        },
      ],
      nextCursor: null,
    });

    render(<LibraryPage />);

    expect(await screen.findAllByText('静止卡')).not.toHaveLength(0);
    expect(screen.queryByTitle('静止卡 实时预览')).not.toBeInTheDocument();
    expect(vi.mocked(getAssetPreview)).not.toHaveBeenCalled();
  });

  it('整卡点击区仍然能打开详情', async () => {
    vi.mocked(listAssets).mockResolvedValue({
      items: [makeAsset('a0', 'Asset 0')],
      nextCursor: null,
    });
    vi.mocked(getAsset).mockResolvedValue({
      ...makeAsset('a0', 'Asset 0'),
      whenToUse: null,
      manifest: null,
      content: null,
      files: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    vi.mocked(listAssetVersions).mockResolvedValue({ items: [] });
    vi.mocked(getAssetPreview).mockResolvedValue({
      html: '<!doctype html><html></html>',
      css: '',
      js: '',
      classes: [],
      contentHash: 'hash',
      cssBytes: 0,
      jsBytes: 0,
    });
    vi.mocked(getAssetExport).mockResolvedValue({ format: 'react', files: [] });

    render(<LibraryPage />);
    await screen.findAllByText('Asset 0');

    await userEvent.click(screen.getByRole('button', { name: '查看 Asset 0 详情' }));

    await waitFor(() => expect(vi.mocked(getAsset)).toHaveBeenCalledWith('a0'));
    expect(await screen.findByText('生成封面')).toBeInTheDocument();
  });
});
