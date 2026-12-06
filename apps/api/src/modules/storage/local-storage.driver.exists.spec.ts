import { describe, expect, it, vi } from 'vitest';
import { LocalStorageDriver } from './local-storage.driver';

const { access } = vi.hoisted(() => ({ access: vi.fn() }));

// 只替换 access：exists 的语义取决于 access 的失败原因，其余 fs 行为保持真实
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  access,
}));

/**
 * `exists` 的失败语义。
 *
 * 渲染器的失败回滚用它判断“文件是不是本次新建的”：只有确认不存在才可以删。
 * 旧实现把任何 access 错误都当成 false，遇到权限/IO 错误时会把仍被引用的
 * 文件误判为新文件。
 */
describe('LocalStorageDriver.exists', () => {
  const driver = new LocalStorageDriver({ get: () => process.cwd() } as never);

  it('accessible 时返回 true', async () => {
    access.mockResolvedValueOnce(undefined);

    await expect(driver.exists('a/b.png')).resolves.toBe(true);
  });

  it('只有 ENOENT 才返回 false', async () => {
    access.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }));

    await expect(driver.exists('a/b.png')).resolves.toBe(false);
  });

  it('权限/IO 错误必须抛出，不能伪装成不存在', async () => {
    access.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));

    await expect(driver.exists('a/b.png')).rejects.toMatchObject({ code: 'EACCES' });
  });
});
