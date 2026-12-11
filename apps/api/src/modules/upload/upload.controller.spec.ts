import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { StorageEngine } from 'multer';
import type { Request } from 'express';
import { clearActiveTempSessions, isActiveTempSession } from '../../common/utils/temp-upload-sessions';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  clearActiveTempSessions();
});

describe('UploadController limits', () => {
  it('reports the configured per-file and per-batch upload limits', async () => {
    vi.stubEnv('MAX_UPLOAD_SIZE_MB', '1');
    vi.stubEnv('MAX_UPLOAD_TOTAL_SIZE_MB', '2');
    const { UploadController } = await import('./upload.controller');
    const controller = new UploadController({} as never);

    expect(controller.getUploadLimits()).toEqual({
      maxFileSizeBytes: 1024 * 1024,
      maxTotalSizeBytes: 2 * 1024 * 1024,
    });
  }, 15_000);

  it('falls back to the documented default batch total when the env var is unset', async () => {
    vi.stubEnv('MAX_UPLOAD_TOTAL_SIZE_MB', '');
    const { UploadController } = await import('./upload.controller');
    const controller = new UploadController({} as never);

    expect(controller.getUploadLimits().maxTotalSizeBytes).toBe(5120 * 1024 * 1024);
  }, 15_000);
});

describe('upload temp session tracking', () => {
  /** 只伪造定时器，保留真实 fs / 流事件 */
  function useTimers(): void {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'],
    });
  }

  /** setTimeout 被伪造时，用真实的 setImmediate 轮询等待 fs 回调完成 */
  async function waitFor(condition: () => Promise<boolean>, turns = 200): Promise<void> {
    for (let i = 0; i < turns; i++) {
      if (await condition()) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('condition not met within polling budget');
  }

  /** 模拟 multer 接收完一个文件（写入会话目录） */
  function receiveFile(
    storage: StorageEngine,
    req: Request,
    originalname: string,
  ): Promise<Express.Multer.File> {
    const file = {
      originalname,
      stream: Readable.from([Buffer.alloc(2048)]),
    } as unknown as Express.Multer.File;
    return new Promise((resolve, reject) => {
      storage._handleFile(req, file, (error, info) => {
        if (error || !info) return reject(error ?? new Error('no file info'));
        resolve(info);
      });
    });
  }

  it('keeps the session dir active until the response closes, then through the grace period', async () => {
    useTimers();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = new EventEmitter();
    const req = { res } as unknown as Request;

    try {
      const uploaded = await receiveFile(storage, req, 'payload.bin');
      const sessionDir = path.dirname(uploaded.path);

      expect(sessionDir).toBe(path.join(root, 'temp', path.basename(sessionDir)));
      expect(uploaded.size).toBe(2048);
      // 上传已写完但响应未结束（UploadService 还在哈希/搬移），必须保持登记，
      // 否则清理任务可以在处理中途删掉文件。
      expect(isActiveTempSession(sessionDir)).toBe(true);

      res.emit('close');

      // 客户端可能在处理完成前断开，响应关闭后仍要保护一段时间
      expect(isActiveTempSession(sessionDir)).toBe(true);
      vi.advanceTimersByTime(60 * 60_000);
      expect(isActiveTempSession(sessionDir)).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('shares one response listener across a batch and releases every session', async () => {
    useTimers();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = new EventEmitter();
    const req = { res } as unknown as Request;

    try {
      // 批量上传最多 20 个文件，每个文件一个会话目录，但只能共用响应上的一个监听
      const dirs: string[] = [];
      for (let i = 0; i < 12; i++) {
        dirs.push(path.dirname((await receiveFile(storage, req, `payload-${i}.bin`)).path));
      }

      expect(new Set(dirs).size).toBe(12);
      expect(dirs.every((dir) => isActiveTempSession(dir))).toBe(true);
      expect(res.listenerCount('close')).toBe(1);

      res.emit('close');
      vi.advanceTimersByTime(60 * 60_000);

      expect(dirs.every((dir) => !isActiveTempSession(dir))).toBe(true);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('releases as soon as the controller handler finishes, even with the response still open', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { UploadController, createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = new EventEmitter();
    const req = { res, body: {} } as unknown as Request;
    const uploaded = await receiveFile(storage, req, 'payload.bin');
    const sessionDir = path.dirname(uploaded.path);

    try {
      expect(isActiveTempSession(sessionDir)).toBe(true);
      const handleUpload = vi.fn().mockResolvedValue({ ok: true });
      const controller = new UploadController({
        handleUpload,
        handleBatchUpload: vi.fn(),
      } as never);

      await controller.uploadFile(uploaded, req);

      expect(handleUpload).toHaveBeenCalledOnce();
      // handler 返回时哈希/搬移已完成，无需再等 response close（客户端可能已断开）
      expect(isActiveTempSession(sessionDir)).toBe(false);
    } finally {
      res.emit('close');
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('does not release an in-flight handler just because the response closed', async () => {
    useTimers();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { UploadController, createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = new EventEmitter();
    const req = { res, body: {} } as unknown as Request;
    const uploaded = await receiveFile(storage, req, 'payload.bin');
    const sessionDir = path.dirname(uploaded.path);

    let finishHandler!: (value: unknown) => void;
    const handleUpload = vi.fn(
      () =>
        new Promise((resolve) => {
          finishHandler = resolve;
        }),
    );
    const controller = new UploadController({
      handleUpload,
      handleBatchUpload: vi.fn(),
    } as never);

    try {
      const pending = controller.uploadFile(uploaded, req);
      // 客户端在 handler 处理中途断开：此后即使远超宽限期也不能释放
      res.emit('close');
      vi.advanceTimersByTime(30 * 60_000);
      expect(isActiveTempSession(sessionDir)).toBe(true);

      await waitFor(async () => typeof finishHandler === 'function');
      finishHandler({ ok: true });
      await pending;

      // handler 真正结束后才注销
      expect(isActiveTempSession(sessionDir)).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('cancels the fallback release if the handler starts after the response already closed', async () => {
    useTimers();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { UploadController, createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = new EventEmitter();
    const req = { res, body: {} } as unknown as Request;
    const uploaded = await receiveFile(storage, req, 'payload.bin');
    const sessionDir = path.dirname(uploaded.path);

    let finishHandler!: (value: unknown) => void;
    const handleUpload = vi.fn(
      () =>
        new Promise((resolve) => {
          finishHandler = resolve;
        }),
    );
    const controller = new UploadController({
      handleUpload,
      handleBatchUpload: vi.fn(),
    } as never);

    try {
      // 响应在 handler 开始前就关闭：先挂上 5 分钟兜底
      res.emit('close');
      expect(isActiveTempSession(sessionDir)).toBe(true);

      // handler 随后开始，必须取消兜底；否则 5 分钟后会误释放
      const pending = controller.uploadFile(uploaded, req);
      vi.advanceTimersByTime(10 * 60_000);
      expect(isActiveTempSession(sessionDir)).toBe(true);

      await waitFor(async () => typeof finishHandler === 'function');
      finishHandler({ ok: true });
      await pending;
      expect(isActiveTempSession(sessionDir)).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('force releases a session whose response never closes after the hard limit', async () => {
    useTimers();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = new EventEmitter();
    const req = { res } as unknown as Request;
    const uploaded = await receiveFile(storage, req, 'payload.bin');
    const sessionDir = path.dirname(uploaded.path);

    try {
      expect(isActiveTempSession(sessionDir)).toBe(true);
      // 不触发 close，直接推进到 24 小时硬上限
      vi.advanceTimersByTime(24 * 60 * 60_000);
      expect(isActiveTempSession(sessionDir)).toBe(false);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('touches the session dir while the upload is in progress (cross-process signal)', async () => {
    useTimers();
    vi.stubEnv('TEMP_FILE_TTL_SECONDS', '3'); // 心跳间隔 = 1s
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = new EventEmitter();
    const req = { res } as unknown as Request;

    try {
      const uploaded = await receiveFile(storage, req, 'payload.bin');
      const sessionDir = path.dirname(uploaded.path);

      // 模拟目录 mtime 已经很旧（分进程部署时 Worker 只能看到这个信号）
      const stale = new Date(Date.now() - 60_000);
      await fs.utimes(sessionDir, stale, stale);
      expect(Date.now() - (await fs.stat(sessionDir)).mtimeMs).toBeGreaterThan(30_000);

      vi.advanceTimersByTime(1000);
      // 不按"当前时间倒推 1s"断言（事件循环慢时会误报），只要求 mtime 被心跳推进
      await waitFor(async () => (await fs.stat(sessionDir)).mtimeMs > stale.getTime() + 1000);
      expect((await fs.stat(sessionDir)).mtimeMs).toBeGreaterThan(stale.getTime() + 1000);
    } finally {
      res.emit('close');
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('releases immediately when the response was already destroyed', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-upload-session-'));
    vi.stubEnv('STORAGE_ROOT', root);
    const { createTempDiskStorage } = await import('./upload.controller');
    const storage = createTempDiskStorage();
    const res = Object.assign(new EventEmitter(), { destroyed: true });
    const req = { res } as unknown as Request;

    try {
      // 客户端在 destination 之前就断开：此后挂上的 close 监听永远不会触发，
      // 因此根本不登记，避免会话目录被清理任务永久跳过。
      const uploaded = await receiveFile(storage, req, 'payload.bin');

      expect(isActiveTempSession(path.dirname(uploaded.path))).toBe(false);
      expect(res.listenerCount('close')).toBe(0);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

