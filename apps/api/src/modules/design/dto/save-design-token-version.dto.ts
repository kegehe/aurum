import { IsNotEmpty, IsObject, IsOptional, IsString } from 'class-validator';

export class SaveDesignTokenVersionDto {
  @IsObject()
  content!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  summary?: string;

  /**
   * 调用方编辑时所基于的版本 id；用于并发保存时拒绝覆盖别人刚保存的版本。
   * 不允许空字符串：服务层把空串当成“没有基准”，并发校验会被悄悄跳过。
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  baseVersionId?: string;
}
