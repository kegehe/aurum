import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { QuerySourcesDto } from './query-sources.dto';

describe('QuerySourcesDto', () => {
  it('在隐式转换开启时正确解析 enabled 查询参数', async () => {
    for (const [value, expected] of [['true', true], ['false', false]] as const) {
      const dto = plainToInstance(
        QuerySourcesDto,
        { enabled: value },
        { enableImplicitConversion: true },
      );

      await expect(validate(dto, { whitelist: true })).resolves.toHaveLength(0);
      expect(dto.enabled).toBe(expected);
    }
  });
});
