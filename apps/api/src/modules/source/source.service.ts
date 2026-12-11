import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Source } from '@prisma/client';
import { SourceRepository } from './repositories/source.repository';
import { CreateSourceDto } from './dto/create-source.dto';
import { UpdateSourceDto } from './dto/update-source.dto';
import { QuerySourcesDto } from './dto/query-sources.dto';
import { AcquisitionMode, SourceType } from '../../common/constants/enums';
import { DEFAULT_SOURCE_MAX_CONCURRENCY } from '../../common/constants/download';
import { parseGithubRepo, resolveGithubPageLimit } from '../ingestion/connectors/github.connector';

/** 合法的 allowedModes 值集合 */
const VALID_MODES = new Set(Object.values(AcquisitionMode));

/**
 * 来源配置应用服务
 * 职责：来源 CRUD、allowedModes 校验、slug 唯一性
 */
@Injectable()
export class SourceService {
  constructor(private readonly sourceRepo: SourceRepository) {}

  /** 分页查询来源列表 */
  async listSources(query: QuerySourcesDto) {
    const result = await this.sourceRepo.findMany({
      enabled: query.enabled,
      sourceType: query.sourceType,
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 20,
    });
    return { ...result, totalPages: Math.ceil(result.total / result.pageSize) };
  }

  /** 获取单个来源 */
  async getSource(id: string) {
    const source = await this.sourceRepo.findById(id);
    if (!source) throw new NotFoundException(`Source ${id} not found`);
    return source;
  }

  /** 创建来源配置 */
  async createSource(dto: CreateSourceDto) {
    // 校验 slug 唯一
    const existing = await this.sourceRepo.findBySlug(dto.slug);
    if (existing) {
      throw new ConflictException(`Source slug "${dto.slug}" already exists`);
    }

    // 校验 allowedModes 格式（非空时校验，空字符串也视为无效）
    if (dto.allowedModes !== undefined) {
      this.validateAllowedModes(dto.allowedModes);
    }

    if (dto.downloadCategoryId) {
      await this.assertCategoryExists(dto.downloadCategoryId);
    }

    const requiresReview = dto.requiresReview ?? false;
    const allowedModes =
      dto.allowedModes ??
      (requiresReview ? 'link_only,metadata_only,mirror_file' : 'link_only,mirror_file');

    try {
      return await this.sourceRepo.create({
        name: dto.name,
        slug: dto.slug,
        baseUrl: dto.baseUrl,
        sourceType: dto.sourceType,
        enabled: dto.enabled ?? true,
        allowedModes,
        termsUrl: dto.termsUrl,
        robotsUrl: dto.robotsUrl,
        rateLimitPerMinute: dto.rateLimitPerMinute ?? 30,
        downloadIntervalMs: dto.downloadIntervalMs ?? 1000,
        maxConcurrency: dto.maxConcurrency ?? DEFAULT_SOURCE_MAX_CONCURRENCY,
        requiresReview,
        config: dto.config,
        autoSyncIntervalHours: dto.autoSyncIntervalHours,
        downloadDirectory: dto.downloadDirectory ?? null,
        downloadCategoryId: dto.downloadCategoryId ?? null,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException(`Source slug "${dto.slug}" already exists`);
      }
      throw error;
    }
  }

  /** 更新来源配置 */
  async updateSource(id: string, dto: UpdateSourceDto) {
    let existing = await this.sourceRepo.findById(id);
    if (!existing) throw new NotFoundException(`Source ${id} not found`);

    // 如果更新 slug，校验唯一性
    if (dto.slug && dto.slug !== existing.slug) {
      const conflict = await this.sourceRepo.findBySlug(dto.slug);
      if (conflict) {
        throw new ConflictException(`Source slug "${dto.slug}" already exists`);
      }
    }

    // 如果更新 allowedModes，校验格式（空字符串也视为无效）
    if (dto.allowedModes !== undefined) {
      this.validateAllowedModes(dto.allowedModes);
    }

    if (dto.downloadCategoryId) {
      await this.assertCategoryExists(dto.downloadCategoryId);
    }

    const updatesSyncPolicy =
      dto.syncDownloadMode !== undefined || dto.allowSnapshot !== undefined;
    const updatesFullPolicy =
      dto.allowedModes !== undefined || dto.requiresReview !== undefined;
    const updatesPolicy = updatesSyncPolicy || updatesFullPolicy;
    if (updatesSyncPolicy && updatesFullPolicy) {
      throw new BadRequestException('Send either policy changes or the full download policy');
    }
    const updatesPagination = dto.syncLimit !== undefined || dto.syncMaxPages !== undefined;
    if (updatesPagination && dto.config !== undefined) {
      throw new BadRequestException('Send either pagination changes or the full source config');
    }
    const updatesSyncConfig =
      updatesPagination ||
      dto.baseUrl !== undefined ||
      dto.sourceType !== undefined ||
      dto.config !== undefined;
    const data = {
      name: dto.name,
      slug: dto.slug,
      // nullable 字段：DTO 中 undefined = 不更新，null = 清除，string = 更新
      baseUrl: dto.baseUrl === undefined ? undefined : (dto.baseUrl as string | null),
      sourceType: dto.sourceType,
      enabled: dto.enabled,
      allowedModes: dto.allowedModes,
      termsUrl: dto.termsUrl === undefined ? undefined : (dto.termsUrl as string | null),
      robotsUrl: dto.robotsUrl === undefined ? undefined : (dto.robotsUrl as string | null),
      rateLimitPerMinute: dto.rateLimitPerMinute,
      downloadIntervalMs: dto.downloadIntervalMs,
      maxConcurrency: dto.maxConcurrency,
      requiresReview: dto.requiresReview,
      config: dto.config === undefined ? undefined : (dto.config as string | null),
      autoSyncIntervalHours:
        dto.autoSyncIntervalHours === undefined ? undefined : dto.autoSyncIntervalHours,
      downloadDirectory:
        dto.downloadDirectory === undefined ? undefined : (dto.downloadDirectory as string | null),
      downloadCategoryId:
        dto.downloadCategoryId === undefined
          ? undefined
          : (dto.downloadCategoryId as string | null),
    };
    // Reapply partial changes if the source policy or cursor changed before the write.
    for (let attempt = 1; ; attempt++) {
      try {
        if (!updatesPolicy && !updatesSyncConfig) return await this.sourceRepo.update(id, data);
        const { allowedModes, requiresReview } = existing;
        return await this.sourceRepo.update(
          id,
          {
            ...data,
            ...(updatesSyncPolicy ? this.applyPolicyChanges(allowedModes, dto) : {}),
            ...(updatesSyncConfig ? { config: this.updateSyncConfig(existing, dto) } : {}),
          },
          {
            ...(updatesPolicy ? { allowedModes, requiresReview } : {}),
            ...(updatesSyncConfig
              ? {
                  config: existing.config,
                  baseUrl: existing.baseUrl,
                  sourceType: existing.sourceType,
                }
              : {}),
          },
        );
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
        if (error.code === 'P2002') {
          throw new ConflictException(`Source slug "${dto.slug}" already exists`);
        }
        if (error.code !== 'P2025') throw error;
        existing = await this.sourceRepo.findById(id);
        if (!existing) throw new NotFoundException(`Source ${id} not found`);
        if (attempt >= 3)
          throw new ConflictException('Source configuration changed during save. Try again.');
      }
    }
  }

  private updateSyncConfig(source: Source, dto: UpdateSourceDto): string | null | undefined {
    const rawConfig = dto.config === undefined ? source.config : dto.config;
    const config = this.parseSyncConfig(rawConfig);
    const sourceType = dto.sourceType ?? source.sourceType;
    const baseUrl = dto.baseUrl === undefined ? source.baseUrl : dto.baseUrl;
    const currentConfig = dto.config === undefined ? config : this.parseSyncConfig(source.config);
    const rssUrl = (config: Record<string, unknown>, baseUrl: string | null) =>
      (config.filters as { feedUrl?: unknown } | undefined)?.feedUrl || baseUrl;
    const githubRepo = (config: Record<string, unknown>) => {
      const repo = parseGithubRepo(
        (config.filters as { repo?: unknown } | undefined)?.repo || config.repo,
      );
      return repo ? `${repo.owner}/${repo.repo}`.toLowerCase() : null;
    };
    const civitaiFilters = (config: Record<string, unknown>) => {
      const filters = (config.filters as Record<string, unknown> | undefined) ?? {};
      return {
        sort: filters.sort ?? config.sort ?? 'Newest',
        period: filters.period ?? config.period ?? 'AllTime',
        nsfw: filters.nsfw ?? config.nsfw ?? false,
      };
    };
    const resetCursor =
      sourceType !== source.sourceType ||
      (sourceType === SourceType.rss &&
        rssUrl(config, baseUrl) !== rssUrl(currentConfig, source.baseUrl)) ||
      (sourceType === SourceType.civitai &&
        JSON.stringify(civitaiFilters(config)) !== JSON.stringify(civitaiFilters(currentConfig))) ||
      (sourceType === SourceType.github &&
        (resolveGithubPageLimit(dto.syncLimit ?? config.limit) !==
          resolveGithubPageLimit(currentConfig.limit) ||
          githubRepo(config) !== githubRepo(currentConfig)));
    if (resetCursor && 'cursor' in config) delete config.cursor;
    else if (dto.syncLimit === undefined && dto.syncMaxPages === undefined) return dto.config;

    if (dto.syncLimit !== undefined) {
      config.limit = sourceType === SourceType.github
        ? resolveGithubPageLimit(dto.syncLimit)
        : dto.syncLimit;
    }
    if (dto.syncMaxPages !== undefined) config.maxPages = dto.syncMaxPages;
    return JSON.stringify(config);
  }

  private parseSyncConfig(rawConfig: string | null): Record<string, unknown> {
    try {
      const parsed: unknown = rawConfig ? JSON.parse(rawConfig) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Legacy config may be malformed.
    }

    return {};
  }

  private applyPolicyChanges(allowedModes: string, dto: UpdateSourceDto) {
    const modes = new Set(
      allowedModes
        .split(',')
        .map((mode) => mode.trim())
        .filter(Boolean),
    );
    const downloadMode = dto.syncDownloadMode;
    if (downloadMode !== undefined) {
      if (downloadMode === 'downloads_disabled') modes.delete(AcquisitionMode.mirror_file);
      else modes.add(AcquisitionMode.mirror_file);
      if (downloadMode !== 'auto_download') modes.add(AcquisitionMode.metadata_only);
    }
    if (dto.allowSnapshot === true) modes.add(AcquisitionMode.archive_snapshot);
    if (dto.allowSnapshot === false) modes.delete(AcquisitionMode.archive_snapshot);
    const metadataOnlyFallback = modes.size === 0;
    if (metadataOnlyFallback) modes.add(AcquisitionMode.metadata_only);

    return {
      allowedModes: [...modes].join(','),
      // The legacy manual-review exception applies to metadata_only sources.
      // Falling back from snapshot-only must not enable it.
      requiresReview:
        metadataOnlyFallback || downloadMode !== undefined
          ? downloadMode === 'manual_review'
          : undefined,
    };
  }

  /** 删除来源（方案 B：允许删除有关联资源的来源，关联记录经外键 SetNull/Cascade 自动处理） */
  async deleteSource(id: string) {
    const result = await this.sourceRepo.delete(id);
    if (!result.deleted) {
      if (result.reason === 'not_found') {
        throw new NotFoundException(`Source ${id} not found`);
      }
    }
    return { id, deleted: true };
  }

  /** 校验来源下载文件夹存在，避免把无效 id 写到外键上 */
  private async assertCategoryExists(categoryId: string): Promise<void> {
    const category = await this.sourceRepo.findCategoryById(categoryId);
    if (!category) throw new BadRequestException(`Category ${categoryId} not found`);
  }

  /** 校验 allowedModes 逗号分隔值都是合法的 AcquisitionMode */
  private validateAllowedModes(allowedModes: string): void {
    const modes = allowedModes.split(',').map((m) => m.trim());
    const invalid = modes.filter((m) => !VALID_MODES.has(m as AcquisitionMode));
    if (invalid.length > 0) {
      throw new BadRequestException(
        `Invalid acquisition modes: ${invalid.join(', ')}. Valid modes: ${Object.values(AcquisitionMode).join(', ')}`,
      );
    }
  }
}
