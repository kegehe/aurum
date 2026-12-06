import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getAssetPreview, type AssetPreview } from '@/lib/api/assets';
import { AssetLivePreview } from './asset-live-preview';

vi.mock('@/lib/api/assets', () => ({
  getAssetPreview: vi.fn(),
  assetPreviewSignal: () => new AbortController().signal,
}));

function preview(): AssetPreview {
  return {
    html: '<!doctype html><html><body>live</body></html>',
    css: '',
    js: '',
    classes: [],
    contentHash: 'hash',
    cssBytes: 0,
    jsBytes: 0,
  };
}

function deferred() {
  let resolve!: (value: AssetPreview) => void;
  const promise = new Promise<AssetPreview>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 可手动触发的假 IntersectionObserver，记录每次切换后的 rootMargin 和断开次数 */
function stubIntersectionObserver() {
  const instances: Array<{
    margin: string;
    callback: (entries: Array<{ isIntersecting: boolean }>) => void;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  vi.stubGlobal(
    'IntersectionObserver',
    class {
      disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        instances.push({
          margin: options?.rootMargin ?? '',
          callback: (entries) =>
            callback(
              entries as IntersectionObserverEntry[],
              this as unknown as IntersectionObserver,
            ),
          disconnect: this.disconnect,
        });
      }
      observe() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    },
  );

  return {
    margins: () => instances.map((instance) => instance.margin),
    disconnectCount: () =>
      instances.reduce((total, instance) => total + instance.disconnect.mock.calls.length, 0),
    notify: (isIntersecting: boolean) => {
      instances[instances.length - 1]?.callback([{ isIntersecting }]);
    },
  };
}

describe('AssetLivePreview', () => {
  beforeEach(() => {
    vi.mocked(getAssetPreview).mockResolvedValue(preview());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('进入视口才请求，离开后卸载；重新进入直接用缓存', async () => {
    const observer = stubIntersectionObserver();
    render(<AssetLivePreview assetId="asset-1" versionId="v1" label="卡片一" />);

    expect(vi.mocked(getAssetPreview)).not.toHaveBeenCalled();
    expect(screen.queryByTitle('卡片一 实时预览')).not.toBeInTheDocument();

    observer.notify(true);
    await waitFor(() => expect(vi.mocked(getAssetPreview).mock.calls[0]?.[0]).toBe('asset-1'));
    // 请求必须带上超时信号，避免代理层卡死时永久占住并发名额
    expect(vi.mocked(getAssetPreview).mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(await screen.findByTitle('卡片一 实时预览')).toBeInTheDocument();
    // 进入后切到更宽的卸载阈值，避免贴边慢滚反复挂载
    expect(observer.margins()).toEqual(['120px 0px', '480px 0px']);
    // 旧 observer 必须被断开，否则它在 120px 处就会把卡片判成离屏
    expect(observer.disconnectCount()).toBeGreaterThan(0);

    observer.notify(false);
    await waitFor(() => expect(screen.queryByTitle('卡片一 实时预览')).not.toBeInTheDocument());

    observer.notify(true);
    expect(await screen.findByTitle('卡片一 实时预览')).toBeInTheDocument();
    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1);
  });

  it('预览加载期间显示加载提示', async () => {
    const pending = deferred();
    vi.mocked(getAssetPreview).mockImplementationOnce(() => pending.promise);
    const observer = stubIntersectionObserver();
    render(<AssetLivePreview assetId="asset-loading" versionId="v-loading" label="加载卡" />);

    observer.notify(true);
    expect(await screen.findByText('动效加载中…')).toBeInTheDocument();

    await act(async () => pending.resolve(preview()));
    await waitFor(() => expect(screen.queryByText('动效加载中…')).not.toBeInTheDocument());
    expect(await screen.findByTitle('加载卡 实时预览')).toBeInTheDocument();
  });

  it('重播会重新挂载 iframe，但不重新请求预览', async () => {
    const observer = stubIntersectionObserver();
    render(<AssetLivePreview assetId="asset-2" versionId="v2" label="卡片二" />);

    observer.notify(true);
    const first = await screen.findByTitle('卡片二 实时预览');

    await userEvent.click(screen.getByRole('button', { name: '重播 卡片二 动效' }));

    await waitFor(() => {
      expect(screen.getByTitle('卡片二 实时预览')).not.toBe(first);
    });
    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1);
  });

  it('系统减少动态效果时不请求也不挂 iframe', async () => {
    const matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    const observer = stubIntersectionObserver();
    render(<AssetLivePreview assetId="asset-3" versionId="v3" label="卡片三" />);

    observer.notify(true);
    // 断言媒体查询真的被读到，避免用例在 effect 还没跑时就“通过”
    await waitFor(() =>
      expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)'),
    );
    expect(vi.mocked(getAssetPreview)).not.toHaveBeenCalled();
    expect(screen.queryByTitle('卡片三 实时预览')).not.toBeInTheDocument();
    // 请求不会发，就不能留一个永远转圈的加载提示
    expect(screen.queryByText('动效加载中…')).not.toBeInTheDocument();
  });

  it('预览请求失败时静默回退，且不会在重新进入视口时反复重试', async () => {
    vi.mocked(getAssetPreview).mockRejectedValueOnce(new Error('boom'));
    const observer = stubIntersectionObserver();
    render(<AssetLivePreview assetId="asset-4" versionId="v4" label="卡片四" />);

    observer.notify(true);
    await waitFor(() => expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTitle('卡片四 实时预览')).not.toBeInTheDocument());

    // 有真实失败的卡片应该已进入 failed 态；离屏再回来不再发请求
    observer.notify(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    observer.notify(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1);
  });

  it('超时/中止不是永久失败，重新进入视口会重试', async () => {
    const timeout = new Error('timeout');
    timeout.name = 'TimeoutError';
    vi.mocked(getAssetPreview).mockRejectedValueOnce(timeout).mockResolvedValueOnce(preview());
    const observer = stubIntersectionObserver();
    render(<AssetLivePreview assetId="asset-5" versionId="v5" label="卡片五" />);

    observer.notify(true);
    await waitFor(() => expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTitle('卡片五 实时预览')).not.toBeInTheDocument());
    // 超时后先收起加载提示，不能让「动效加载中…」永远转
    await waitFor(() => expect(screen.queryByText('动效加载中…')).not.toBeInTheDocument());

    observer.notify(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    observer.notify(true);
    await waitFor(() => expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(2));
    expect(await screen.findByTitle('卡片五 实时预览')).toBeInTheDocument();
  });

  it('enabled 关开不会在 observer 重新回调前挂出离屏 iframe', async () => {
    const observer = stubIntersectionObserver();
    const { rerender } = render(
      <AssetLivePreview assetId="asset-enable" versionId="v-enable" label="开关卡" />,
    );
    observer.notify(true);
    await screen.findByTitle('开关卡 实时预览');

    rerender(
      <AssetLivePreview
        assetId="asset-enable"
        versionId="v-enable"
        label="开关卡"
        enabled={false}
      />,
    );
    await waitFor(() => expect(screen.queryByTitle('开关卡 实时预览')).not.toBeInTheDocument());

    rerender(
      <AssetLivePreview assetId="asset-enable" versionId="v-enable" label="开关卡" enabled />,
    );
    // 新 observer 还没报告进入视口，此时必须是空的
    expect(screen.queryByTitle('开关卡 实时预览')).not.toBeInTheDocument();

    observer.notify(true);
    expect(await screen.findByTitle('开关卡 实时预览')).toBeInTheDocument();
  });

  it('StrictMode 双调用 effect/ref 也只请求一次、只挂一个 iframe', async () => {
    const observer = stubIntersectionObserver();
    render(
      <StrictMode>
        <AssetLivePreview assetId="asset-strict" versionId="v-strict" label="严格卡" />
      </StrictMode>,
    );

    observer.notify(true);
    await waitFor(() => expect(vi.mocked(getAssetPreview).mock.calls[0]?.[0]).toBe('asset-strict'));
    expect(await screen.findByTitle('严格卡 实时预览')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTitle('严格卡 实时预览')).toHaveLength(1);
  });

  it('排队中的请求在卡片离屏后取消，不占用编译名额', async () => {
    const pending = [deferred(), deferred(), deferred()];
    vi.mocked(getAssetPreview).mockImplementation((id) => {
      const index = ['q1', 'q2', 'q3'].indexOf(id);
      return index >= 0 ? pending[index].promise : Promise.resolve(preview());
    });
    const observer = stubIntersectionObserver();

    // 三张卡占满并发名额，它们的请求一直不完成
    const cards: Array<ReturnType<typeof render>> = [];
    for (const [index, id] of ['q1', 'q2', 'q3'].entries()) {
      cards.push(
        render(<AssetLivePreview assetId={id} versionId={`v-${id}`} label={`卡${index}`} />),
      );
      await act(async () => observer.notify(true));
    }
    await waitFor(() => expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(3));

    // 第四张卡只能排队
    const queued = render(<AssetLivePreview assetId="q4" versionId="v-q4" label="排队卡" />);
    await act(async () => observer.notify(true));
    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(3);

    // 排队期间滚走；释放名额后它应直接取消，不编译
    queued.unmount();
    await act(async () => {
      pending.forEach((entry) => entry.resolve(preview()));
    });
    expect(vi.mocked(getAssetPreview)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(getAssetPreview).mock.calls.some((call) => call[0] === 'q4')).toBe(false);

    cards.forEach((card) => card.unmount());
  });
});
