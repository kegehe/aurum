import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceRepository } from './resource.repository';

function createRepository() {
  const prisma = {
    resource: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
    },
    resourceFile: {
      findMany: vi.fn(),
    },
  };
  const repository = new ResourceRepository(prisma as never);
  return { repository, prisma };
}

describe('ResourceRepository findNeighbor', () => {
  const key = new Date('2026-01-02');

  it('asc + next: compares field/id with gt, ordered by field asc then id asc', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findFirst.mockResolvedValue({ id: 'r3' });

    await expect(
      repository.findNeighbor({
        where: { deletedAt: null },
        field: 'createdAt',
        key,
        id: 'r2',
        direction: 'next',
        order: 'asc',
      }),
    ).resolves.toEqual({ id: 'r3' });

    expect(prisma.resource.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [
          { deletedAt: null },
          {
            OR: [{ createdAt: { gt: key } }, { AND: [{ createdAt: key }, { id: { gt: 'r2' } }] }],
          },
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
  });

  it('desc + next: compares field with lt but keeps the id-asc tiebreak', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findFirst.mockResolvedValue(null);

    await repository.findNeighbor({
      field: 'createdAt',
      key,
      id: 'r2',
      direction: 'next',
      order: 'desc',
    });

    expect(prisma.resource.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [
          {},
          {
            OR: [{ createdAt: { lt: key } }, { AND: [{ createdAt: key }, { id: { gt: 'r2' } }] }],
          },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: { id: true },
    });
  });

  it('desc + previous: walks the opposite side with gt and must order by the reverse total order', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findFirst.mockResolvedValue({ id: 'r1' });

    await repository.findNeighbor({
      field: 'sizeBytes',
      key: 1024n,
      id: 'r2',
      direction: 'previous',
      order: 'desc',
    });

    expect(prisma.resource.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [
          {},
          {
            OR: [
              { sizeBytes: { gt: 1024n } },
              { AND: [{ sizeBytes: 1024n }, { id: { lt: 'r2' } }] },
            ],
          },
        ],
      },
      // 全序是 sizeBytes desc, id asc；previous 必须反过来排，才能拿到最近的一条
      orderBy: [{ sizeBytes: 'asc' }, { id: 'desc' }],
      select: { id: true },
    });
  });

  it('asc + previous: keeps the comparison but reverses the ordering', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findFirst.mockResolvedValue({ id: 'r1' });

    await repository.findNeighbor({
      field: 'createdAt',
      key,
      id: 'r2',
      direction: 'previous',
      order: 'asc',
    });

    expect(prisma.resource.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [
          {},
          {
            OR: [{ createdAt: { lt: key } }, { AND: [{ createdAt: key }, { id: { lt: 'r2' } }] }],
          },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
  });

  it('countBefore reuses the previous-side comparison', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.count.mockResolvedValue(7);

    await expect(
      repository.countBefore({
        where: { deletedAt: null },
        field: 'title',
        key: 'beta',
        id: 'r2',
        order: 'asc',
      }),
    ).resolves.toBe(7);

    expect(prisma.resource.count).toHaveBeenCalledWith({
      where: {
        AND: [
          { deletedAt: null },
          {
            OR: [{ title: { lt: 'beta' } }, { AND: [{ title: 'beta' }, { id: { lt: 'r2' } }] }],
          },
        ],
      },
    });
  });
});

describe('ResourceRepository deleteDeletedBefore', () => {
  it('rechecks the cutoff as part of the permanent-delete query', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.deleteMany.mockResolvedValue({ count: 1 });
    const cutoff = new Date('2026-01-01T00:00:00.000Z');

    await expect(repository.deleteDeletedBefore('resource-1', cutoff)).resolves.toBe(1);

    expect(prisma.resource.deleteMany).toHaveBeenCalledWith({
      where: { id: 'resource-1', deletedAt: { not: null, lte: cutoff } },
    });
  });
});

describe('ResourceRepository findDeletedWithFilesBefore', () => {
  it('queries only deleted resources at or before the retention cutoff', async () => {
    const { repository, prisma } = createRepository();
    const cutoff = new Date('2026-01-01T00:00:00.000Z');
    prisma.resource.findMany.mockResolvedValue([]);

    await repository.findDeletedWithFilesBefore(cutoff);

    expect(prisma.resource.findMany).toHaveBeenCalledWith({
      where: { deletedAt: { not: null, lte: cutoff } },
      include: { files: { select: { storagePath: true } } },
      orderBy: { deletedAt: 'asc' },
    });
  });
});

describe('ResourceRepository getTrashReclaimableStats', () => {
  let dir: string;
  let prisma: PrismaClient;
  let repository: ResourceRepository;

  // 去重与「仍有活动引用」的判断都在 SQL 里，mock $queryRaw 的测试覆盖不到，
  // SQL 写错时会静默返回错误数字，所以用临时 SQLite 库跑真实 SQL。
  beforeEach(async () => {
    dir = path.join(tmpdir(), `aurum-trash-stats-${randomUUID()}`);
    await mkdir(dir, { recursive: true });
    prisma = new PrismaClient({
      datasourceUrl: `file:${path.join(dir, 'trash.db').split(path.sep).join('/')}`,
    });
    repository = new ResourceRepository(prisma as never);
    await prisma.$executeRawUnsafe(
      'CREATE TABLE "resources" ("id" TEXT PRIMARY KEY, "deletedAt" DATETIME)',
    );
    await prisma.$executeRawUnsafe(
      'CREATE TABLE "resource_files" ("id" TEXT PRIMARY KEY, "resourceId" TEXT NOT NULL, "storagePath" TEXT NOT NULL, "sizeBytes" BIGINT NOT NULL)',
    );
  });

  afterEach(async () => {
    await prisma.$disconnect();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  async function addResource(id: string, deleted: boolean) {
    const deletedAt = deleted ? new Date().toISOString() : null;
    await prisma.$executeRaw`INSERT INTO "resources" ("id", "deletedAt") VALUES (${id}, ${deletedAt})`;
  }

  async function addFile(id: string, resourceId: string, storagePath: string, sizeBytes: bigint) {
    await prisma.$executeRaw`INSERT INTO "resource_files" ("id", "resourceId", "storagePath", "sizeBytes") VALUES (${id}, ${resourceId}, ${storagePath}, ${sizeBytes})`;
  }

  it('deduplicates by storagePath and excludes files still referenced by active resources', async () => {
    await addResource('r1', false);
    await addResource('r2', true);
    await addResource('r3', true);
    await addResource('r4', true); // 回收站里没有文件行的资源也要计入 resourceCount

    await addFile('f1', 'r1', 'originals/a.png', 100n);
    await addFile('f2', 'r2', 'originals/a.png', 100n); // 仍被正常资源 r1 引用 → 不可回收
    await addFile('f3', 'r2', 'originals/b.png', 200n);
    await addFile('f4', 'r3', 'originals/b.png', 200n); // 两个回收站资源共用 → 只计一次
    await addFile('f5', 'r1', 'originals/c.png', 300n); // 只被正常资源引用 → 不在回收站统计里
    await addFile('f6', 'r3', 'originals/d.png', 400n);
    await addFile('f7', 'r2', 'originals/d.png', 450n); // 脏数据大小不一致时取最大值

    await expect(repository.getTrashReclaimableStats()).resolves.toEqual({
      resourceCount: 3,
      fileCount: 2,
      totalSizeBytes: 650n, // b 200 + d 450
    });
  });

  it('keeps large byte totals exact instead of losing precision through number', async () => {
    await addResource('r1', true);
    // 超过 Number.MAX_SAFE_INTEGER：必须走字符串/BigInt，不能被驱动转成 number
    await addFile('f1', 'r1', 'originals/huge.bin', 9_007_199_254_740_993n);

    await expect(repository.getTrashReclaimableStats()).resolves.toEqual({
      resourceCount: 1,
      fileCount: 1,
      totalSizeBytes: 9_007_199_254_740_993n,
    });
  });

  it('returns zeros for an empty trash', async () => {
    await addResource('r1', false);
    await addFile('f1', 'r1', 'originals/a.png', 100n);

    await expect(repository.getTrashReclaimableStats()).resolves.toEqual({
      resourceCount: 0,
      fileCount: 0,
      totalSizeBytes: 0n,
    });
  });
});

describe('ResourceRepository batchRestore', () => {
  it('restores only trash resources and reports the rest as failed', async () => {
    const { repository, prisma } = createRepository();
    // r1 在回收站中 → 恢复；r2 未删除（deletedAt 为空）→ 失败；r3 不存在 → 失败
    prisma.resource.findMany
      .mockResolvedValueOnce([
        { id: 'r1', deletedAt: new Date('2026-01-01') },
        { id: 'r2', deletedAt: null },
      ])
      .mockResolvedValueOnce([{ id: 'r1' }]);
    prisma.resource.updateMany.mockResolvedValue({ count: 1 });

    const result = await repository.batchRestore(['r1', 'r2', 'r3']);

    expect(result).toEqual({ restored: 1, failedIds: ['r2', 'r3'] });
    expect(prisma.resource.findMany).toHaveBeenNthCalledWith(1, {
      where: { id: { in: ['r1', 'r2', 'r3'] } },
      select: { id: true, deletedAt: true },
    });
    expect(prisma.resource.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['r1'] }, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    // 结束后按最终状态复核：并发恢复/删除不能让 restored + failed 漏计数
    expect(prisma.resource.findMany).toHaveBeenNthCalledWith(2, {
      where: { id: { in: ['r1', 'r2', 'r3'] }, deletedAt: null },
      select: { id: true },
    });
  });

  it('counts a concurrently restored resource as restored and a deleted one as failed', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findMany
      .mockResolvedValueOnce([
        { id: 'r1', deletedAt: new Date('2026-01-01') },
        { id: 'r2', deletedAt: new Date('2026-01-02') },
      ])
      // updateMany 期间 r1 被另一个请求恢复、r2 被彻底删除
      .mockResolvedValueOnce([{ id: 'r1' }]);
    prisma.resource.updateMany.mockResolvedValue({ count: 0 });

    await expect(repository.batchRestore(['r1', 'r2'])).resolves.toEqual({
      restored: 1,
      failedIds: ['r2'],
    });
  });

  it('returns all ids as failed without issuing an update when nothing is in the trash', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findMany.mockResolvedValue([{ id: 'r1', deletedAt: null }]);

    const result = await repository.batchRestore(['r1']);

    expect(result).toEqual({ restored: 0, failedIds: ['r1'] });
    expect(prisma.resource.updateMany).not.toHaveBeenCalled();
  });
});

describe('ResourceRepository findIds', () => {
  it('selects only ids and never paginates or loads relations', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findMany.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }]);

    const where = { deletedAt: null, categoryId: 'c1' };
    await expect(repository.findIds(where)).resolves.toEqual([{ id: 'r1' }, { id: 'r2' }]);

    // 全选只关心选择集合：不带 skip/take、不带 include，否则会被 pageSize 上限切割
    expect(prisma.resource.findMany).toHaveBeenCalledWith({ where, select: { id: true } });
  });
});

describe('ResourceRepository findCatalogBatch', () => {
  it('selects metadata only and does not touch file bytes or storage paths', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findMany.mockResolvedValue([]);
    const where = { deletedAt: null, title: { contains: '春' } };
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'asc' as const }];

    await repository.findCatalogBatch({ where, orderBy, skip: 500, take: 500 });

    const query = prisma.resource.findMany.mock.calls[0][0];
    expect(query.where).toBe(where);
    expect(query.orderBy).toBe(orderBy);
    expect(query.skip).toBe(500);
    expect(query.take).toBe(500);
    expect(query).not.toHaveProperty('include');
    expect(query.select.files).toBeUndefined();
    expect(query.select).toMatchObject({
      title: true,
      originalFilename: true,
      sizeBytes: true,
      category: { select: { name: true } },
      locators: { where: { locatorType: 'download' }, take: 1, select: { lastError: true } },
    });
    expect(JSON.stringify(query.select)).not.toContain('storagePath');
  });
});

describe('ResourceRepository batch chunking', () => {
  it('splits large id lists to stay under the SQLite variable limit', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.updateMany.mockResolvedValue({ count: 1 });
    const ids = Array.from({ length: 501 }, (_, index) => `r${index}`);

    await expect(repository.batchSoftDelete(ids)).resolves.toBe(2);
    expect(prisma.resource.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.resource.updateMany.mock.calls[0][0].where.id.in).toHaveLength(500);
    expect(prisma.resource.updateMany.mock.calls[1][0].where.id.in).toHaveLength(1);
  });
});

describe('ResourceRepository findWithFilesByIds', () => {
  it('dedupes ids and keeps active resources in the result for per-item skip reasons', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findMany.mockResolvedValue([]);

    await repository.findWithFilesByIds(['r1', 'r1', 'r2']);

    expect(prisma.resource.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.resource.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['r1', 'r2'] } },
      select: { id: true, deletedAt: true, files: { select: { storagePath: true } } },
    });
  });

  it('splits large id lists to stay under the SQLite variable limit', async () => {
    const { repository, prisma } = createRepository();
    prisma.resource.findMany.mockResolvedValue([]);
    const ids = Array.from({ length: 501 }, (_, index) => `r${index}`);

    await repository.findWithFilesByIds(ids);

    expect(prisma.resource.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.resource.findMany.mock.calls[0][0].where.id.in).toHaveLength(500);
    expect(prisma.resource.findMany.mock.calls[1][0].where.id.in).toHaveLength(1);
  });
});
