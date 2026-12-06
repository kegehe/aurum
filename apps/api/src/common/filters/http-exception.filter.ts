import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

/**
 * body-parser / raw-body 的请求体超限错误基于 http-errors，不是 HttpException，
 * 但带有 status=413 与 type='entity.too.large'。不特判会被当成未知异常返回 500。
 */
function isPayloadTooLargeError(exception: unknown): boolean {
  if (typeof exception !== 'object' || exception === null) return false;
  const { status, type } = exception as { status?: unknown; type?: unknown };
  return type === 'entity.too.large' || status === HttpStatus.PAYLOAD_TOO_LARGE;
}

/**
 * 全局异常过滤器：统一错误响应格式
 *
 * 响应体格式：
 * {
 *   statusCode: number,
 *   message: string | string[],
 *   error: string,
 *   timestamp: string,
 *   path: string
 * }
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let statusCode: number;
    let message: string | string[];
    let error: string;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
        error = exception.name;
      } else if (typeof res === 'object' && res !== null) {
        const r = res as Record<string, unknown>;
        message = (r.message as string | string[]) ?? exception.message;
        error = (r.error as string) ?? exception.name;
      } else {
        message = exception.message;
        error = exception.name;
      }
    } else if (isPayloadTooLargeError(exception)) {
      statusCode = HttpStatus.PAYLOAD_TOO_LARGE;
      message = '请求体过大，请减少一次提交的数量后重试';
      error = 'PayloadTooLarge';
      this.logger.warn(`Payload too large: ${request.method} ${request.url}`);
    } else {
      // 未知异常，统一返回 500，不泄露内部细节
      statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
      message = 'Internal server error';
      error = 'InternalServerError';
      const detail = exception instanceof Error ? exception.stack : String(exception);
      // 生产环境不输出完整 stack trace，避免泄露代码路径
      if (process.env.NODE_ENV === 'production') {
        this.logger.error(
          `Unhandled exception: ${exception instanceof Error ? exception.message : String(exception)}`,
        );
      } else {
        this.logger.error(`Unhandled exception: ${detail}`);
      }
    }

    const responseBody = {
      statusCode,
      message,
      error,
      timestamp: new Date().toISOString(),
      path: request.url,
    };

    response.status(statusCode).json(responseBody);
  }
}
