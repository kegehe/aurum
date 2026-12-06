import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatByteString,
  formatCompactNumber,
  formatDate,
  formatDateTime,
  formatDurationMs,
} from './format';

describe('formatBytes', () => {
  it('0 与负数都归零', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-1)).toBe('0 B');
  });

  it('非法数值归零', () => {
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  });

  it('按 1024 进制换算', () => {
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(1024 ** 3)).toBe('1.0 GB');
  });

  it('小于 10 保留一位小数，否则取整', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(15 * 1024)).toBe('15 KB');
  });

  it('超出单位表时停在最大单位，不出现 undefined', () => {
    const result = formatBytes(1024 ** 7);
    expect(result).toContain('PB');
    expect(result).not.toContain('undefined');
  });

  it('单位边界不受 Math.log 浮点误差影响', () => {
    // 旧实现用 Math.log 选单位，1024^5 - 1 会跳到 PB 档显示 "1.0 PB"
    expect(formatBytes(1024 ** 5 - 1)).toBe('1024 TB');
    expect(formatBytes(1024 ** 5)).toBe('1.0 PB');
    expect(formatBytes(1024 ** 4 - 1)).toBe('1024 GB');
  });
});

describe('formatByteString', () => {
  it('解析后端 BigInt 字符串', () => {
    expect(formatByteString('1024')).toBe('1.0 KB');
    expect(formatByteString('0')).toBe('0 B');
    expect(formatByteString('-5')).toBe('0 B');
  });

  it('非法输入归零而不抛异常', () => {
    expect(formatByteString('abc')).toBe('0 B');
    expect(formatByteString('')).toBe('0 B');
  });

  it('字节级返回整数，不带小数', () => {
    expect(formatByteString('512')).toBe('512 B');
  });

  it('进位正确：小数四舍五入后保留一位小数', () => {
    // 1997 / 1024 = 1.950... → 四舍五入为 2.0，与 formatBytes 的 toFixed(1) 一致
    expect(formatByteString('1997')).toBe('2.0 KB');
    expect(formatBytes(1997)).toBe('2.0 KB');
  });

  it('整数部分 ≥ 10 时小数四舍五入而不是截断', () => {
    // 16252928 B = 15.5 MB：旧实现直接丢掉小数显示 "15 MB"，与上传页的 "16 MB" 不一致
    expect(formatByteString('16252928')).toBe('16 MB');
    expect(formatBytes(16252928)).toBe('16 MB');
    // 10.5 MB = 11010048 B，恰好 .5，同样进位
    expect(formatByteString('11010048')).toBe('11 MB');
    expect(formatBytes(11010048)).toBe('11 MB');
    // 10.4 MB 向下舍入
    expect(formatByteString('10905190')).toBe('10 MB');
    expect(formatBytes(10905190)).toBe('10 MB');
  });

  it('大数不丢精度（这是引入 BigInt 的原因）', () => {
    // 9 PB = 9 * 1024^5 = 10133099161583616，已超过 Number.MAX_SAFE_INTEGER，
    // 用 Number 换算会失真，BigInt 路径必须仍然准确。
    const ninePb = (BigInt(1024) ** BigInt(5) * BigInt(9)).toString();
    expect(Number(ninePb) > Number.MAX_SAFE_INTEGER).toBe(true);
    expect(formatByteString(ninePb)).toBe('9.0 PB');

    // 注意：9 * 2^50 恰好能被 double 精确表示，上面的断言无法区分 Number 实现。
    // 下面两个值在 Number 路径会因舍入给出不同结果，才真正守住 BigInt 路径：
    // 10 PB - 1 B = 10 * 2^50 - 1，Number 会舍入成 10 * 2^50 → Number 实现得到 "10 PB"
    expect(formatByteString('11258999068426239')).toBe('10.0 PB');
    expect(formatBytes(Number('11258999068426239'))).toBe('10 PB');
    // 10.5 PB - 1 B，Number 会舍入成恰好 10.5 PB → Number 实现进位成 "11 PB"
    expect(formatByteString('11821949021847551')).toBe('10 PB');
    expect(formatBytes(Number('11821949021847551'))).toBe('11 PB');
  });

  it('单位表最大到 PB，超出后以更大的 PB 数值表示', () => {
    // 与 formatBytes 同样是 6 个单位（B..PB），EB 及以上不单独成单位。
    const oneEb = (BigInt(1024) ** BigInt(6)).toString();
    expect(formatByteString(oneEb)).toBe('1024 PB');
  });

  it('与 formatBytes 在 1 KB 以上结论一致', () => {
    for (const bytes of [
      0,
      1023,
      1024,
      1536,
      1997,
      10 * 1024,
      16252928, // 15.5 MB，覆盖 ≥10 且小数需进位的分支
      11010048, // 10.5 MB，恰好 .5 的进位
      1024 ** 3,
      1024 ** 4 - 1, // 单位边界下方 1 字节
      1024 ** 5 - 1,
      1024 ** 5,
      5 * 1024 ** 4,
    ]) {
      expect(formatByteString(String(bytes))).toBe(formatBytes(bytes));
    }
  });

  // 记录一处真实的（纯外观的）差异：format ByteString 对个位数字节输出 "1 B"，
  // 而 formatBytes 走 toFixed(1) 输出 "1.0 B"。format.ts 的注释称"取整规则一致"，
  // 实际仅在 1–9 字节这个区间不成立。这里锁住现状，避免无意中改变展示。
  it('个位数字节与 formatBytes 的已知差异', () => {
    expect(formatByteString('1')).toBe('1 B');
    expect(formatBytes(1)).toBe('1.0 B');
    expect(formatByteString('9')).toBe('9 B');
    expect(formatBytes(9)).toBe('9.0 B');
  });
});

describe('formatDate / formatDateTime', () => {
  it('无法解析时原样返回，不抛异常也不显示 Invalid Date', () => {
    expect(formatDate('not-a-date')).toBe('not-a-date');
    expect(formatDateTime('not-a-date')).toBe('not-a-date');
  });

  it('合法 ISO 字符串输出中文格式', () => {
    const result = formatDate('2026-09-29T10:30:00.000Z');
    expect(result).toMatch(/^\d{4}\/\d{2}\/\d{2}$/);
  });

  it('formatDateTime 含时分', () => {
    const result = formatDateTime('2026-09-29T10:30:00.000Z');
    expect(result).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe('formatCompactNumber', () => {
  it('小于一千返回整数', () => {
    expect(formatCompactNumber(0)).toBe('0');
    expect(formatCompactNumber(999)).toBe('999');
  });

  it('万级使用紧凑单位', () => {
    expect(formatCompactNumber(12345)).toBe('1.2万');
  });

  it('非法值归零', () => {
    expect(formatCompactNumber(Number.NaN)).toBe('0');
  });
});

describe('formatDurationMs', () => {
  it('小于一秒显示毫秒', () => {
    expect(formatDurationMs(0)).toBe('0 ms');
    expect(formatDurationMs(500)).toBe('500 ms');
  });

  it('超过一秒保留一位小数', () => {
    expect(formatDurationMs(1500)).toBe('1.5 s');
  });
});
