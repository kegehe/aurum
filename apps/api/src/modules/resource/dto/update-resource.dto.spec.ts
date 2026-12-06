import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { UpdateResourceDto } from './update-resource.dto';

/** 与 main.ts 里 ValidationPipe 的 transformOptions 一致 */
const transformOptions = { enableImplicitConversion: true };

function toDto(plain: object) {
  return plainToInstance(UpdateResourceDto, plain, transformOptions);
}

describe('UpdateResourceDto title', () => {
  it('接受空标题，并把纯空白收成空字符串', async () => {
    const dto = toDto({ title: '   ' });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.title).toBe('');
  });

  it('保存前去掉标题两端空白', async () => {
    const dto = toDto({ title: '  新标题  ' });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.title).toBe('新标题');
  });

  it('两端空白不计入 255 字上限', async () => {
    const dto = toDto({ title: `  ${'a'.repeat(255)}  ` });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.title).toHaveLength(255);
  });

  it('省略标题时不填默认值', async () => {
    const dto = toDto({ description: '说明' });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.title).toBeUndefined();
  });

  it('拒绝用 null 清空标题', async () => {
    const dto = toDto({ title: null });

    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('title');
  });

  it('拒绝超过 255 字的标题', async () => {
    const dto = toDto({ title: 'a'.repeat(256) });

    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toContain('title');
  });
});
