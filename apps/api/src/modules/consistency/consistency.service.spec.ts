import { describe, expect, it, vi } from 'vitest';
import { ConsistencyService } from './consistency.service';

function build(resourcePaths: string[], designPaths: string[], keys: string[]) {
  const repo = {
    listResourceFilePaths: vi.fn().mockResolvedValue(resourcePaths),
    listDesignArtifactPaths: vi.fn().mockResolvedValue(designPaths),
  };
  const config = { get: vi.fn().mockReturnValue(3600) };
  const storage = {
    listObjects: vi
      .fn()
      .mockResolvedValue(keys.map((key) => ({ key, modifiedAt: new Date(), sizeBytes: 1 }))),
  };
  return new ConsistencyService(repo as never, config as never, storage as never);
}

/**
 * 设计产物不再整体豁免。
 *
 * 以前的豁免让渲染器写盘后写库失败留下的 PNG 永远看不见。现在它们的引用来自
 * PreviewSnapshot / PreviewSnapshotJob / 渲染任务 result：有引用就不报，没引用
 * 就必须出现在孤儿列表里。
 */
describe('ConsistencyService 的设计渲染产物', () => {
  it('只上报没有任何记录引用的渲染产物', async () => {
    const service = build(
      ['large/a.png'],
      ['design-previews/used.png', 'design-diffs/used.png'],
      [
        'large/a.png',
        'design-previews/used.png',
        'design-diffs/used.png',
        'design-previews/leaked.png',
        'temp/upload.bin',
        'orphan.bin',
      ],
    );

    const report = await service.check();

    // temp/ 仍由 temp-cleanup-cron 负责，不进孤儿报告
    expect(report.orphanStorageFiles).toEqual(['design-previews/leaked.png', 'orphan.bin']);
    expect(report.missingStorageFiles).toEqual([]);
    expect(report.databaseFileCount).toBe(3);
    expect(report.storageFileCount).toBe(6);
  });

  it('数据库引用了但存储里没有的文件会出现在缺失列表', async () => {
    const service = build([], ['design-previews/missing.png'], []);

    const report = await service.check();

    expect(report.missingStorageFiles).toEqual(['design-previews/missing.png']);
    expect(report.orphanStorageFiles).toEqual([]);
  });

  it('重复路径只统计一次', async () => {
    const service = build(
      ['large/a.png', 'large/a.png'],
      ['design-previews/used.png', 'design-previews/used.png'],
      ['large/a.png'],
    );

    const report = await service.check();

    expect(report.databaseFileCount).toBe(2);
    expect(report.missingStorageFiles).toEqual(['design-previews/used.png']);
  });
});
