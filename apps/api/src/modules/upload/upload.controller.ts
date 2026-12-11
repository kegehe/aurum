import {
  BadRequestException,
  Controller,
  Get,
  Logger,
  Post,
  Req,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { utimes } from 'node:fs/promises';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Request } from 'express';
import { UploadService } from './upload.service';
import { UploadResourceDto } from './dto/upload-resource.dto';
import {
  registerActiveTempSession,
  unregisterActiveTempSession,
} from '../../common/utils/temp-upload-sessions';

/**
 * 修复 Multer/busboy 对非 ASCII 文件名的 latin1 误解码
 *
 * 问题：busboy 解析 multipart Content-Disposition 头时，对 filename 参数（非 filename*）
 * 使用 latin1 编码读取原始字节。当浏览器以 UTF-8 发送中文文件名时，UTF-8 字节被当作
 * latin1 逐字节解码，导致乱码（如 "中文.png" → "ä¸­æ–‡.png"）。
 *
 * 修复策略（三重验证，防止误判合法 Latin1 文件名）：
 * 1. 正则检测：originalname 中是否存在 UTF-8 起始字节 + 续字节的 Latin1 表现
 * 2. Round-trip 验证：修复结果用 UTF-8 编码再用 Latin1 解码，应能还原原始字符串
 * 3. Code point 验证：修复后必须包含至少一个 code point >= 0x800 的字符
 *    （即需要 UTF-8 3+ 字节编码的字符，如 CJK/假名/谚文/emoji）
 *    这排除了 2 字节 UTF-8 区块（Latin Extended/Greek/Cyrillic/Arabic/Hebrew 等）
 *    与合法 Latin1 字符组合的误判（如 "Ä§" 会被错误解码为 "Ħ"）
 *
 * 局限：西里尔/阿拉伯/希腊等 2 字节 UTF-8 语言的文件名乱码无法可靠修复，
 * 因为 2 字节 UTF-8 序列与合法 Latin1 字符组合在数学上不可区分。
 *
 * 参考：https://github.com/expressjs/multer/issues/1104
 */
function fixLatin1Filename(originalname: string): string {
  // 快速路径：纯 ASCII 无需修复
  if ([...originalname].every((c) => c.charCodeAt(0) < 0x80)) {
    return originalname;
  }

  // 检测是否包含 latin1 误解码的痕迹：连续高位字节
  // 0xC0-0xFF 是 UTF-8 起始字节在 latin1 中的表现，0x80-0xBF 是 UTF-8 续字节
  const hasLatin1Mojibake = /[\xC0-\xFF][\x80-\xBF]/.test(originalname);
  if (!hasLatin1Mojibake) {
    return originalname;
  }

  try {
    // 将 latin1 字符串转回原始字节，再以 UTF-8 解码
    const buf = Buffer.from(originalname, 'latin1');
    const fixed = buf.toString('utf8');

    // 修复结果与原值相同或包含无效字符（U+FFFD），不修复
    if (fixed === originalname || fixed.includes('�')) {
      return originalname;
    }

    // Round-trip 验证：修复结果用 UTF-8 编码再用 latin1 解码，应能还原原始字符串
    // 这确保 originalname 确实是 UTF-8 字节的 latin1 误解码
    const roundTrip = Buffer.from(fixed, 'utf8').toString('latin1');
    if (roundTrip !== originalname) {
      return originalname;
    }

    // Code point 验证：修复后必须包含至少一个 code point >= 0x800 的字符
    // （UTF-8 3+ 字节编码：CJK/假名/谚文/emoji 等）
    // 排除 2 字节 UTF-8 区块与合法 Latin1 字符组合的误判
    const hasHighCodePoint = [...fixed].some((c) => (c.codePointAt(0) ?? 0) >= 0x800);
    if (!hasHighCodePoint) {
      return originalname;
    }

    return fixed;
  } catch {
    // 解码失败，保持原值
  }

  return originalname;
}

/**
 * 读取存储根目录（multer 装饰器在类定义时求值，无法访问注入的 ConfigService，
 * 直接读环境变量；ConfigModule 启动时也会校验这些变量）
 */
function getStorageRoot(): string {
  return process.env.STORAGE_ROOT || './storage';
}

function getMaxFileSize(): number {
  const mb = parseInt(process.env.MAX_UPLOAD_SIZE_MB || '1024', 10);
  return mb * 1024 * 1024;
}

/**
 * 批量接口单批总大小上限（字节）。
 *
 * UploadService.handleBatchUpload 按这个值拒绝整批，但那时文件已经全部写进临时目录；
 * 前端拿到它才能在上传前拦截超限的批次。默认值与 configuration.ts / env.validation.ts 一致。
 */
function getMaxTotalSize(): number {
  const mb = parseInt(process.env.MAX_UPLOAD_TOTAL_SIZE_MB || '5120', 10);
  return mb * 1024 * 1024;
}

/**
 * 活跃会话心跳间隔：取 TTL 的 1/3，限制在 1s ~ 30s。
 *
 * 目录 mtime 不随文件写入更新，API 进程必须主动 touch 会话目录，分进程部署时
 * 清理 Worker 才能看到上传仍在进行。间隔要明显小于 TTL，避免恰好跨过清理时刻；
 * 上限 30s 保证即使清理进程配置了更小（最小 60s）的 TTL 也不会误判过期。
 */
function getHeartbeatIntervalMs(): number {
  const ttlSeconds = Number.parseInt(process.env.TEMP_FILE_TTL_SECONDS || '3600', 10);
  const ttlMs = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds * 1000 : 3_600_000;
  return Math.max(1000, Math.min(30_000, Math.floor(ttlMs / 3)));
}

/**
 * 响应关闭后继续保护会话的兜底时长。
 *
 * 正常情况下 handler 结束时（finally）会立即注销；这里覆盖请求没有走到 handler
 * 就关闭的情况（如 body 传输中客户端断开、Multer 报错），给一点余量后释放。
 */
const SESSION_RELEASE_GRACE_MS = 5 * 60_000;

/**
 * 会话保护硬上限。
 *
 * 若客户端一直不关闭连接、handler 又卡死（存储/DB 挂起），res close 永不触发，
 * 登记与心跳会让该目录被永久跳过。超过该上限强制释放，交还给 TTL 清理。
 */
const MAX_SESSION_LIFETIME_MS = 24 * 60 * 60_000;

const sessionLogger = new Logger('UploadTempSession');

interface RequestUploadSessions {
  dirs: Set<string>;
  heartbeat: NodeJS.Timeout;
  /** handler 开始执行时调用：取消"没走到 handler"的兜底释放 */
  beginHandler: () => void;
  release: () => void;
}

/**
 * 每个请求已登记的会话目录。
 *
 * 批量上传一个请求最多 20 个文件、各自一个会话目录；若每个目录都往 res 上挂
 * close 监听，会超过 EventEmitter 默认的 10 个监听上限并触发内存泄漏告警。
 * 因此每个请求只挂一个监听，响应关闭 + 宽限期结束后统一注销。
 */
const requestSessions = new WeakMap<Request, RequestUploadSessions>();

/** 主动刷新会话目录 mtime：目录 mtime 不会因内部文件写入而更新 */
function touchSessionDirs(
  dirs: Set<string>,
  onFailure: (dir: string, error: unknown) => void,
): void {
  const now = new Date();
  for (const dir of dirs) {
    // 目录可能已被删除；失败交给调用方（每请求最多告警一次）
    void utimes(dir, now, now).catch((error: unknown) => onFailure(dir, error));
  }
}

/**
 * 会话目录保持登记到 handler 结束，清理任务据此跳过进行中的上传。
 *
 * 正常路径由 handler 的 finally 调 finishUploadRequest 立即注销；res close + 宽限期
 * 只兜底请求没走到 handler 的情况（body 传输中断、Multer 报错）。handler 一旦开始，
 * 无论响应何时关闭都等它结束后再释放。用 res 的 close 而不是 req 的 close：Node 的
 * req 在请求体读完后就会触发 close，那时可能还在处理文件。
 */
function trackRequestTempSession(req: Request, sessionDir: string): void {
  const response = req.res;
  // 拿不到响应对象就无法判断请求何时结束；不登记，避免条目永久泄漏。
  // 不能用 req 的 close 代替（见上）。
  if (!response) return;

  const existing = requestSessions.get(req);
  if (existing) {
    registerActiveTempSession(sessionDir);
    existing.dirs.add(sessionDir);
    return;
  }

  // 客户端可能在 destination 回调之前就断开，此时 close 已错过；登记会永久泄漏
  if (response.destroyed) return;

  registerActiveTempSession(sessionDir);
  const dirs = new Set([sessionDir]);

  let warnedTouchFailure = false;
  const heartbeat = setInterval(
    () =>
      touchSessionDirs(dirs, (dir, error) => {
        // 心跳失败会让分进程部署退化为只按 mtime 判断，必须能看见；每请求只报一次
        if (warnedTouchFailure) return;
        warnedTouchFailure = true;
        const msg = error instanceof Error ? error.message : String(error);
        sessionLogger.warn(`Failed to refresh temp session mtime for ${dir}: ${msg}`);
      }),
    getHeartbeatIntervalMs(),
  );
  heartbeat.unref();

  let released = false;
  let handlerStarted = false;
  let graceTimer: NodeJS.Timeout | undefined;
  const release = () => {
    if (released) return;
    released = true;
    if (graceTimer) clearTimeout(graceTimer);
    clearInterval(heartbeat);
    clearTimeout(hardStop);
    for (const dir of dirs) unregisterActiveTempSession(dir);
    requestSessions.delete(req);
  };
  const beginHandler = () => {
    handlerStarted = true;
    // handler 会负责在结束时释放；取消"没走到 handler"的兜底定时器
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = undefined;
    }
  };
  // 响应永不关闭且 handler 卡死时，不能永久占住目录
  const hardStop = setTimeout(release, MAX_SESSION_LIFETIME_MS);
  hardStop.unref();

  requestSessions.set(req, { dirs, heartbeat, beginHandler, release });
  response.once('close', () => {
    // handler 已开始：由它的 finally 释放，处理再久也不能按宽限期截断；
    // handler 已结束（released）时也无需再调度
    if (released || handlerStarted) return;
    graceTimer = setTimeout(release, SESSION_RELEASE_GRACE_MS);
    graceTimer.unref();
  });
}

/**
 * handler 开始时调用，取消"请求没走到 handler"的兜底释放。
 */
function beginUploadRequest(req: Request): void {
  requestSessions.get(req)?.beginHandler();
}

/**
 * handler 结束（成功或失败）后立即注销该请求的会话目录。
 *
 * UploadService 返回时哈希与搬移都已完成，临时文件不再被需要；这比等 res close
 * 更准确——客户端提前断开时 close 早就发生了，而处理可能还在继续。
 */
function finishUploadRequest(req: Request): void {
  requestSessions.get(req)?.release();
}

/**
 * Multer 临时存储：每次上传建独立会话目录，登记为活跃会话并周期性 touch。
 *
 * 注意：目录 mtime 不会随文件写入更新。单进程内由登记表保护；分进程部署时清理
 * Worker 看不到登记表，因此还需要 touch 目录，让「最后活动时间」如实反映上传中。
 * 否则慢速大文件上传超过 TEMP_FILE_TTL_SECONDS 后会被 TempCleanupCron 当成过期删除。
 *
 * 导出以便测试验证会话登记/注销接线（Nest 装饰器配置在类定义时求值，测试无法从
 * 控制器实例取到它）。
 */
export function createTempDiskStorage() {
  return diskStorage({
    destination: (req, _file, cb) => {
      const sessionDir = join(getStorageRoot(), 'temp', randomUUID());
      mkdirSync(sessionDir, { recursive: true });
      trackRequestTempSession(req, sessionDir);
      cb(null, sessionDir);
    },
    filename: (_req, file, cb) => {
      const ext = extname(file.originalname);
      cb(null, `${randomUUID()}.tmp${ext}`);
    },
  });
}

/**
 * 从 multipart 请求的 req.body 提取并校验 UploadResourceDto
 *
 * 注意：multipart/form-data 请求下，@Body() 装饰器拿不到 multer 解析的文本字段
 * （NestJS 在 multer 填充 req.body 前读取 @Body()）。因此通过 @Req().body 读取，
 * 再用 class-transformer + class-validator 手动校验。
 */
async function extractUploadDto(req: Request): Promise<UploadResourceDto> {
  const dto = plainToInstance(UploadResourceDto, req.body ?? {}, {
    enableImplicitConversion: true,
  });
  const errors = await validate(dto as Record<string, unknown>);
  if (errors.length > 0) {
    const messages = errors.flatMap((e) => Object.values(e.constraints ?? {})).join(', ');
    throw new BadRequestException(`Invalid upload metadata: ${messages}`);
  }
  return dto;
}

/**
 * 上传控制器
 *
 * Multer 使用 diskStorage 将上传文件先存到 storage/temp/{sessionId}/{randomId}.tmp，
 * 之后由 UploadService 计算 hash、移动到正式目录，避免大文件全部读入内存。
 */
@Controller('upload')
export class UploadController {
  constructor(private readonly uploadService: UploadService) {}

  @Get('limits')
  getUploadLimits() {
    return { maxFileSizeBytes: getMaxFileSize(), maxTotalSizeBytes: getMaxTotalSize() };
  }

  /** 单文件上传 */
  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      // 在 fileFilter 中修复 originalname，确保后续所有环节（filename 回调、UploadService）都拿到正确值
      fileFilter: (_req, file, cb) => {
        file.originalname = fixLatin1Filename(file.originalname);
        cb(null, true);
      },
      storage: createTempDiskStorage(),
      limits: { fileSize: getMaxFileSize() },
    }),
  )
  async uploadFile(@UploadedFile() file: Express.Multer.File | undefined, @Req() req: Request) {
    beginUploadRequest(req);
    try {
      if (!file) {
        throw new BadRequestException('No file uploaded (field name must be "file")');
      }
      const body = await extractUploadDto(req);
      return await this.uploadService.handleUpload(file, body);
    } finally {
      // 处理结束即注销会话；close + 宽限期只兜底没走到 handler 的请求
      finishUploadRequest(req);
    }
  }

  /** 批量上传 */
  @Post('batch')
  @UseInterceptors(
    FilesInterceptor('files', 20, {
      // 在 fileFilter 中修复 originalname，确保后续所有环节（filename 回调、UploadService）都拿到正确值
      fileFilter: (_req, file, cb) => {
        file.originalname = fixLatin1Filename(file.originalname);
        cb(null, true);
      },
      storage: createTempDiskStorage(),
      limits: { fileSize: getMaxFileSize() },
    }),
  )
  async uploadBatch(
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Req() req: Request,
  ) {
    beginUploadRequest(req);
    try {
      if (!files || files.length === 0) {
        throw new BadRequestException('No files uploaded (field name must be "files")');
      }
      const body = await extractUploadDto(req);
      return await this.uploadService.handleBatchUpload(files, body);
    } finally {
      finishUploadRequest(req);
    }
  }
}
