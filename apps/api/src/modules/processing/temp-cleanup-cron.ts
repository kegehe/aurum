import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isActiveTempSession } from '../../common/utils/temp-upload-sessions';

/**
 * 目录及其直接子项的最晚 mtime。
 *
 * 目录 mtime 只在条目增删/改名时变化，向已有文件写入不会更新它；文件 mtime 会随
 * 写入推进（本机 Windows/NTFS 实测：句柄未关闭时也会更新）。子项可能刚被上传完成
 * 流程删除，stat 失败直接忽略。
 */
async function getLastActivityMs(dirPath: string, dirMtimeMs: number): Promise<number> {
  let latest = dirMtimeMs;
  let names: string[];
  try {
    names = await fs.readdir(dirPath);
  } catch {
    return latest; // 目录刚被删除或不可读
  }
  for (const name of names) {
    try {
      const stat = await fs.stat(path.join(dirPath, name));
      if (stat.mtimeMs > latest) latest = stat.mtimeMs;
    } catch {
      // 条目可能刚被删除，忽略
    }
  }
  return latest;
}

/**
 * 临时文件定时清理
 *
 * 每小时检查 storage/temp/ 目录，删除超过 TEMP_FILE_TTL_SECONDS 的临时文件。
 * 使用 @nestjs/schedule 的 Cron 装饰器，无需额外轮询逻辑。
 *
 * 过期判断不能只看目录 mtime：上传是往会话目录里已创建的文件持续写入，
 * 条目增删才会更新父目录 mtime，慢速大文件上传超过 TTL 时目录会一直显示为
 * "创建时刻"，从而被误删。因此：
 * 1. 跳过本进程登记为活跃上传的会话目录（upload.controller 在请求开始时登记）；
 * 2. 上传侧会周期性 touch 会话目录，使分进程部署时 Worker 也能按目录 mtime
 *    判断上传仍在进行；
 * 3. 其余目录再取目录及其直接子项的最晚 mtime 作为最后活动时间，作为兜底
 *    （覆盖停止 touch 后、文件仍在被处理/读取的短暂阶段）。
 */
@Injectable()
export class TempCleanupCron {
  private readonly logger = new Logger(TempCleanupCron.name);

  constructor(private readonly config: ConfigService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async handleCleanup(): Promise<void> {
    // 临时目录由执行任务的进程负责清理；API 让位给独立 Worker 时避免两进程同时删
    if (!(this.config.get<boolean>('execution.processingEnabled') ?? true)) return;
    const root = this.config.get<string>('storage.root')!;
    const tempDir = path.resolve(root, 'temp');
    const ttl = this.config.get<number>('upload.tempTtlSeconds')! * 1000;
    const now = Date.now();

    try {
      const entries = await fs.readdir(tempDir, { withFileTypes: true });
      let cleaned = 0;

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dirPath = path.join(tempDir, entry.name);

        // 正在接收文件的上传会话：文件写入不更新目录 mtime，不能按 mtime 判定过期
        if (isActiveTempSession(dirPath)) continue;

        let stat;
        try {
          stat = await fs.stat(dirPath);
        } catch {
          continue; // 文件/目录可能已被删除
        }
        const lastActivity = await getLastActivityMs(dirPath, stat.mtimeMs);
        if (now - lastActivity > ttl) {
          try {
            await fs.rm(dirPath, { recursive: true, force: true });
            cleaned++;
          } catch (e) {
            // 单个目录删除失败（被杀软/备份短暂占用等）不应中断整轮清理
            const msg = e instanceof Error ? e.message : String(e);
            this.logger.warn(`Failed to remove temp directory ${dirPath}: ${msg}`);
          }
        }
      }

      if (cleaned > 0) {
        this.logger.log(`Cleaned up ${cleaned} temp directories`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // temp 目录可能不存在（首次启动），不视为错误
      if (!msg.includes('ENOENT')) {
        this.logger.warn(`Temp cleanup failed: ${msg}`);
      }
    }
  }
}
