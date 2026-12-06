import { ArgumentsHost, Logger, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpExceptionFilter } from './http-exception.filter';

describe('HttpExceptionFilter', () => {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({ method: 'POST', url: '/api/resources/batch/favorite' }),
    }),
  } as unknown as ArgumentsHost;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  it('body-parser 的请求体超限错误映射为 413 而不是 500', () => {
    const error = Object.assign(new Error('request entity too large'), {
      status: 413,
      type: 'entity.too.large',
    });

    new HttpExceptionFilter().catch(error, host);

    expect(status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 413, error: 'PayloadTooLarge' }),
    );
  });

  it('只有 status=413 的错误也能识别', () => {
    const error = Object.assign(new Error('too large'), { status: 413 });

    new HttpExceptionFilter().catch(error, host);

    expect(status).toHaveBeenCalledWith(413);
  });

  it('HttpException 的 413 优先保留原始消息', () => {
    new HttpExceptionFilter().catch(new PayloadTooLargeException('自定义超限'), host);

    expect(status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 413, message: '自定义超限' }),
    );
  });

  it('HttpException 保持原状态码与消息', () => {
    new HttpExceptionFilter().catch(new NotFoundException('资源不存在'), host);

    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404, message: '资源不存在' }),
    );
  });

  it('未知异常仍返回 500 且不泄露细节', () => {
    new HttpExceptionFilter().catch(new Error('SQLITE_BUSY'), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 500, message: 'Internal server error' }),
    );
  });
});
