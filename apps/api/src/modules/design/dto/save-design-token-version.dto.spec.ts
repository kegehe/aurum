import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { SaveDesignTokenVersionDto } from './save-design-token-version.dto';

/** 与 main.ts 里 ValidationPipe 的 transformOptions 一致 */
const transformOptions = { enableImplicitConversion: true };

/** 与 main.ts 的全局 ValidationPipe 同配置：whitelist 会剥掉 DTO 没声明的字段 */
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  transformOptions,
});

const content = { tokenSchemaVersion: 'aurum.tokens.v1', tokens: {} };

function toDto(plain: object) {
  return plainToInstance(SaveDesignTokenVersionDto, plain, transformOptions);
}

function throughPipe(plain: object) {
  return pipe.transform(plain, { type: 'body', metatype: SaveDesignTokenVersionDto });
}

describe('SaveDesignTokenVersionDto baseVersionId', () => {
  it('接受版本 id', async () => {
    const dto = toDto({ content, baseVersionId: 'v1' });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.baseVersionId).toBe('v1');
  });

  it('省略基准版本时不校验', async () => {
    const dto = toDto({ content });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.baseVersionId).toBeUndefined();
  });

  it('拒绝空字符串：服务层会把空串当成没有基准，并发校验会被跳过', async () => {
    const dto = toDto({ content, baseVersionId: '' });

    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('baseVersionId');
  });

  it('经过全局 ValidationPipe 后基准版本仍在，不会被 whitelist 剥掉', async () => {
    await expect(throughPipe({ content, baseVersionId: 'v1' })).resolves.toMatchObject({
      content,
      baseVersionId: 'v1',
    });
  });

  it('空字符串基准经过全局 ValidationPipe 时被拒', async () => {
    await expect(throughPipe({ content, baseVersionId: '' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
