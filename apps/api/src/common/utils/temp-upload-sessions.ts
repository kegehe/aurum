import * as path from 'node:path';

/**
 * 活跃上传会话登记表
 *
 * 为什么要登记：Multer 在每个上传开始时创建 `storage/temp/{sessionId}/` 并写入文件，
 * 但向已有文件追加内容**不会更新父目录的 mtime**（POSIX/NTFS 都只在条目增删改名时更新）。
 * TempCleanupCron 若只看目录 mtime，慢速大文件上传超过 TEMP_FILE_TTL_SECONDS 后，
 * 正在接收文件的会话目录会被当成过期垃圾递归删除。
 *
 * 因此上传开始即登记会话目录，handler 结束时（或请求未走到 handler、响应关闭后的
 * 宽限期结束）再注销；清理任务跳过登记中的目录。
 *
 * 注意：这是**进程内**状态。API 与独立 Worker 分进程部署时，Worker 看不到 API 的
 * 登记表，此时由上传侧周期性 touch 会话目录，清理任务按「目录最新 mtime」判断
 * 活跃（见 upload.controller / temp-cleanup-cron）。
 *
 * 放在模块级而非 Nest Provider：Multer 的拦截器配置在类定义时求值，拿不到注入的
 * 实例（upload.controller.ts 同样因此直接读环境变量）。
 */

const activeSessions = new Set<string>();

function normalize(dir: string): string {
  return path.resolve(dir);
}

/** 上传开始：标记会话目录正在接收文件 */
export function registerActiveTempSession(dir: string): void {
  activeSessions.add(normalize(dir));
}

/** 请求结束：会话目录不再有活跃写入 */
export function unregisterActiveTempSession(dir: string): void {
  activeSessions.delete(normalize(dir));
}

/** 清理任务用：该会话目录是否有上传正在进行 */
export function isActiveTempSession(dir: string): boolean {
  return activeSessions.has(normalize(dir));
}

/** 仅测试用：清空登记表，避免用例之间相互影响 */
export function clearActiveTempSessions(): void {
  activeSessions.clear();
}
