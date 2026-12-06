/**
 * 格式化文件大小（bytes → 可读字符串）
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  // 用整数阈值逐级比较，不用 Math.log：后者在 1024 的整数幂附近有浮点误差，
  // 会把 1024^5 - 1 算成 PB 档，显示 "1.0 PB"（实际应显示 "1024 TB"）。
  let i = 0;
  let divisor = 1;
  while (i < units.length - 1 && bytes >= divisor * 1024) {
    divisor *= 1024;
    i++;
  }
  const value = bytes / divisor;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[i]}`;
}

/**
 * 格式化后端 BigInt 字符串形式的字节数，避免大文件库统计丢精度。
 * 取整规则与 formatBytes 一致：换算值 < 10 保留 1 位小数，≥ 10 四舍五入到整数。
 * 例外：1–9 字节直接输出整数（formatBytes 走 toFixed(1) 输出 "1.0 B"）。
 */
export function formatByteString(bytesStr: string): string {
  let bytes: bigint;
  try {
    bytes = BigInt(bytesStr);
  } catch {
    return '0 B';
  }
  if (bytes <= BigInt(0)) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const base = BigInt(1024);
  let unitIndex = 0;
  let divisor = BigInt(1);
  while (unitIndex < units.length - 1 && bytes >= divisor * base) {
    divisor *= base;
    unitIndex++;
  }

  if (unitIndex === 0) return `${bytes.toString()} B`;

  const whole = bytes / divisor;
  const remainder = bytes % divisor;

  if (whole < BigInt(10)) {
    // 保留 1 位小数，四舍五入：remainder * 10 / divisor，余数过半进位（+ divisor/2 后整除）
    let tenths = (remainder * BigInt(10) + divisor / BigInt(2)) / divisor;
    let integer = whole;
    // tenths 可能是 10（进位），如 1.95 → 2.0
    if (tenths >= BigInt(10)) {
      integer += BigInt(1);
      tenths -= BigInt(10);
    }
    return `${integer.toString()}.${tenths.toString()} ${units[unitIndex]}`;
  }

  // 整数部分 ≥ 10 时四舍五入到整数（与 formatBytes 的 Math.round 一致），
  // 不能先舍入到 1 位小数再取整，否则会二次舍入出错。
  const rounded = whole + (remainder * BigInt(2) >= divisor ? BigInt(1) : BigInt(0));
  return `${rounded.toString()} ${units[unitIndex]}`;
}

/**
 * 安全解析日期字符串，失败时返回原始值
 */
function safeDate(dateStr: string): Date | null {
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d;
}

// Intl 格式化器的构造远贵于 format()：列表里每张卡片每次渲染都新建一个，
// 一页 50 条就要多花 ~7ms。格式化器本身与数据无关，模块级复用即可。
const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const dateTimeCompactFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const numberFormatter = new Intl.NumberFormat('zh-CN');
const compactNumberFormatter = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/**
 * 格式化日期（ISO 字符串 → 中文短格式）
 */
export function formatDate(dateStr: string): string {
  const d = safeDate(dateStr);
  if (!d) return dateStr;
  return dateFormatter.format(d);
}

/**
 * 格式化日期时间
 */
export function formatDateTime(dateStr: string): string {
  const d = safeDate(dateStr);
  if (!d) return dateStr;
  return dateTimeFormatter.format(d);
}

/**
 * 紧凑数字（999 → 999，12345 → 1.2万，1234567 → 123.5万）
 * 用于指标卡等空间有限的位置；明细表仍用 formatNumber 展示精确值。
 */
export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) < 1000) return String(Math.round(value));
  return compactNumberFormatter.format(value);
}

/** 精确整数（千分位） */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return numberFormatter.format(value);
}

/** 毫秒 → 可读耗时（<1s 显示毫秒，否则保留一位小数的秒） */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 ms';
  // 先取整再判断单位，避免 999.6ms 显示成 "1000 ms" 而不是 "1.0 s"
  const rounded = Math.round(ms);
  if (rounded < 1000) return `${rounded} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** 短日期时间（MM-DD HH:mm），用于紧凑列表 */
export function formatDateTimeCompact(dateStr: string): string {
  const d = safeDate(dateStr);
  if (!d) return dateStr;
  return dateTimeCompactFormatter.format(d);
}
