import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { TempCleanupCron } from './temp-cleanup-cron';
import {
  clearActiveTempSessions,
  registerActiveTempSession,
  unregisterActiveTempSession,
} from '../../common/utils/temp-upload-sessions';

const TTL_SECONDS = 60;

let root: string;

function createCron(processingEnabled = true): TempCleanupCron {
  const config = {
    get: (key: string) => {
      if (key === 'execution.processingEnabled') return processingEnabled;
      if (key === 'storage.root') return root;
      if (key === 'upload.tempTtlSeconds') return TTL_SECONDS;
      return undefined;
    },
  };
  return new TempCleanupCron(config as never);
}

/** 建一个会话目录，并把目录 mtime 推到 TTL 之前（模拟目录时间戳不随写入更新） */
async function makeStaleSessionDir(name: string): Promise<string> {
  const dir = path.join(root, 'temp', name);
  await fs.mkdir(dir, { recursive: true });
  const old = new Date(Date.now() - (TTL_SECONDS + 60) * 1000);
  await fs.utimes(dir, old, old);
  return dir;
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurum-temp-cleanup-'));
});

afterEach(async () => {
  clearActiveTempSessions();
  await fs.rm(root, { recursive: true, force: true });
});

describe('TempCleanupCron', () => {
  it('deletes an expired session directory', async () => {
    const dir = await makeStaleSessionDir('expired');

    await createCron().handleCleanup();

    expect(await exists(dir)).toBe(false);
  });

  it('keeps a directory whose child file was written recently, even if the directory mtime is old', async () => {
    // 复现慢速上传：目录在开始时创建（mtime 停在创建时刻），文件仍在持续写入
    const dir = await makeStaleSessionDir('uploading');
    const file = path.join(dir, 'payload.tmp');
    await fs.writeFile(file, Buffer.alloc(1024));
    const old = new Date(Date.now() - (TTL_SECONDS + 60) * 1000);
    await fs.utimes(dir, old, old);

    await createCron().handleCleanup();

    expect(await exists(dir)).toBe(true);
    expect(await exists(file)).toBe(true);
  });

  it('keeps an active upload session even when every timestamp looks expired', async () => {
    // 分进程部署或写入尚未落盘时，文件 mtime 兜底可能失效，登记表是最后一道保护
    const dir = await makeStaleSessionDir('active');
    const file = path.join(dir, 'payload.tmp');
    await fs.writeFile(file, Buffer.alloc(1024));
    const old = new Date(Date.now() - (TTL_SECONDS + 60) * 1000);
    await fs.utimes(file, old, old);
    await fs.utimes(dir, old, old);
    registerActiveTempSession(dir);

    await createCron().handleCleanup();

    expect(await exists(dir)).toBe(true);

    // 请求结束后注销，下一次清理即可正常回收
    unregisterActiveTempSession(dir);
    await createCron().handleCleanup();
    expect(await exists(dir)).toBe(false);
  });

  it('keeps a freshly created session directory', async () => {
    const dir = path.join(root, 'temp', 'fresh');
    await fs.mkdir(dir, { recursive: true });

    await createCron().handleCleanup();

    expect(await exists(dir)).toBe(true);
  });

  it('does nothing when processing is disabled', async () => {
    const dir = await makeStaleSessionDir('expired');

    await createCron(false).handleCleanup();

    expect(await exists(dir)).toBe(true);
  });
});
