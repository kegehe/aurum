import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class ConsistencyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listResourceFilePaths(): Promise<string[]> {
    const files = await this.prisma.resourceFile.findMany({
      select: { storagePath: true },
      orderBy: { storagePath: 'asc' },
    });
    return files.map((file) => file.storagePath);
  }

  /**
   * 设计运营台渲染产物在数据库里的引用路径。
   *
   * 这些 PNG 不落在 resourceFile 表：归属记录在 PreviewSnapshot、
   * PreviewSnapshotJob 和渲染任务 result 的 JSON 里。缺少这份引用集，
   * 一致性检查就只能整体豁免 design-previews/、design-diffs/ 目录，
   * 于是真正没人认领的文件永远报不出来。
   */
  async listDesignArtifactPaths(): Promise<string[]> {
    const [snapshots, jobs, tasks] = await Promise.all([
      this.prisma.previewSnapshot.findMany({
        where: { storagePath: { not: null } },
        select: { storagePath: true },
      }),
      this.prisma.previewSnapshotJob.findMany({
        where: { storagePath: { not: null } },
        select: { storagePath: true },
      }),
      this.prisma.designTask.findMany({
        // 只有渲染任务的 result 带产物 key；AI 任务的结果里是完整候选内容，
        // 没必要为了找路径把它们全量读出来。
        where: { taskType: 'render_validate', result: { not: null } },
        select: { result: true },
      }),
    ]);

    const paths = new Set<string>();
    for (const snapshot of snapshots) {
      if (snapshot.storagePath) paths.add(snapshot.storagePath);
    }
    for (const job of jobs) {
      if (job.storagePath) paths.add(job.storagePath);
    }
    for (const task of tasks) {
      for (const path of parseTaskArtifactPaths(task.result)) paths.add(path);
    }
    return [...paths];
  }
}

/** 渲染任务 result 里的产物 key；损坏的 JSON 直接忽略（一致性检查不该因此失败） */
function parseTaskArtifactPaths(result: string | null): string[] {
  if (!result) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const previews = (parsed as { previews?: unknown }).previews;
  if (!Array.isArray(previews)) return [];
  const paths: string[] = [];
  for (const preview of previews) {
    if (typeof preview !== 'object' || preview === null) continue;
    const { snapshotKey, diffKey } = preview as { snapshotKey?: unknown; diffKey?: unknown };
    if (typeof snapshotKey === 'string') paths.push(snapshotKey);
    if (typeof diffKey === 'string') paths.push(diffKey);
  }
  return paths;
}
