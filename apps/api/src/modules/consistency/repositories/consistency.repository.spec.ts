import { describe, expect, it, vi } from 'vitest';
import { ConsistencyRepository } from './consistency.repository';

function build() {
  const prisma = {
    resourceFile: { findMany: vi.fn().mockResolvedValue([]) },
    previewSnapshot: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { storagePath: 'design-previews/snapshot.png' },
          { storagePath: null },
        ]),
    },
    previewSnapshotJob: {
      findMany: vi.fn().mockResolvedValue([{ storagePath: 'design-previews/job.png' }]),
    },
    designTask: {
      findMany: vi.fn().mockResolvedValue([
        {
          result: JSON.stringify({
            previews: [
              {
                snapshotKey: 'design-previews/candidate.png',
                diffKey: 'design-diffs/candidate.png',
              },
            ],
          }),
        },
        // 损坏的 result 不应让一致性检查整体失败
        { result: 'not-json' },
      ]),
    },
  };
  return { repo: new ConsistencyRepository(prisma as never), prisma };
}

describe('ConsistencyRepository.listDesignArtifactPaths', () => {
  it('从快照、快照任务和渲染任务 result 里收集产物路径', async () => {
    const { repo } = build();

    await expect(repo.listDesignArtifactPaths()).resolves.toEqual(
      expect.arrayContaining([
        'design-previews/snapshot.png',
        'design-previews/job.png',
        'design-previews/candidate.png',
        'design-diffs/candidate.png',
      ]),
    );
  });
});
