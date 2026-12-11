export const RETRYABLE_FETCH_ERROR_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

export function retryableFetchErrorCode(error: unknown): string | undefined {
  if (!(error instanceof TypeError) || error.message !== 'fetch failed') return undefined;
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && RETRYABLE_FETCH_ERROR_CODES.has(code)) return code;
    current = current.cause;
  }
  return undefined;
}

export function sanitizedRetryableFetchError(error: unknown): TypeError | undefined {
  const code = retryableFetchErrorCode(error);
  if (!code) return undefined;

  const cause = Object.assign(new Error('Network request failed'), { code });
  return new TypeError('fetch failed', { cause });
}
