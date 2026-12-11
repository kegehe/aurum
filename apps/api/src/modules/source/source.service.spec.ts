import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { SourceType } from '../../common/constants/enums';
import { SourceService } from './source.service';

function createService(repoOverrides: Record<string, unknown> = {}) {
  const sourceRepo = {
    findById: vi.fn(),
    findBySlug: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    ...repoOverrides,
  };
  const service = new SourceService(sourceRepo as never);
  return { service, sourceRepo };
}

describe('SourceService', () => {
  describe('createSource', () => {
    it('rejects a duplicate slug', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue({ id: 'existing' });

      await expect(
        service.createSource({
          name: 'Test',
          slug: 'test-source',
          sourceType: SourceType.link_metadata,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects invalid allowedModes values', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue(null);

      await expect(
        service.createSource({
          name: 'Test',
          slug: 'test-source',
          sourceType: SourceType.link_metadata,
          allowedModes: 'link_only,invalid_mode',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a download folder that does not exist', async () => {
      const { service, sourceRepo } = createService({
        findCategoryById: vi.fn().mockResolvedValue(null),
      });
      sourceRepo.findBySlug.mockResolvedValue(null);

      await expect(
        service.createSource({
          name: 'Test',
          slug: 'test-source',
          sourceType: SourceType.link_metadata,
          downloadCategoryId: 'missing-folder',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(sourceRepo.create).not.toHaveBeenCalled();
    });

    it('stores the configured download folder id', async () => {
      const { service, sourceRepo } = createService({
        findCategoryById: vi.fn().mockResolvedValue({ id: 'folder-1' }),
      });
      sourceRepo.findBySlug.mockResolvedValue(null);
      sourceRepo.create.mockResolvedValue({ id: 'new-source' });

      await service.createSource({
        name: 'Test',
        slug: 'test-source',
        sourceType: SourceType.civitai,
        downloadCategoryId: 'folder-1',
      });

      expect(sourceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ downloadCategoryId: 'folder-1' }),
      );
    });

    it('creates a source with default values', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue(null);
      sourceRepo.create.mockResolvedValue({ id: 'new-source' });

      await service.createSource({
        name: 'Test',
        slug: 'test-source',
        sourceType: SourceType.link_metadata,
      });

      expect(sourceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Test',
          slug: 'test-source',
          sourceType: SourceType.link_metadata,
          enabled: true,
          allowedModes: 'link_only,mirror_file',
          rateLimitPerMinute: 30,
          maxConcurrency: 4,
          requiresReview: false,
        }),
      );
    });

    it('passes an explicit maxConcurrency of 1 through to the repository', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue(null);
      sourceRepo.create.mockResolvedValue({ id: 'new-source' });

      await service.createSource({
        name: 'Test',
        slug: 'test-source',
        sourceType: SourceType.link_metadata,
        maxConcurrency: 1,
      });

      expect(sourceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ maxConcurrency: 1 }),
      );
    });

    it('passes autoSyncIntervalHours to the repository', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue(null);
      sourceRepo.create.mockResolvedValue({ id: 'new-source' });

      await service.createSource({
        name: 'Test',
        slug: 'test-source',
        sourceType: SourceType.link_metadata,
        autoSyncIntervalHours: 24,
      });

      expect(sourceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ autoSyncIntervalHours: 24 }),
      );
    });

    it('handles P2002 unique constraint violation as slug conflict', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue(null);
      sourceRepo.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '5.22.0',
        }),
      );

      await expect(
        service.createSource({
          name: 'Test',
          slug: 'test-source',
          sourceType: SourceType.link_metadata,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('updateSource', () => {
    it.each([
      ['{"repo":"owner/repo","limit":60,"cursor":"2"}', '{"repo":"owner/repo","limit":60}'],
      ['{"repo":"owner/other","limit":30,"cursor":"2"}', '{"repo":"owner/other","limit":30}'],
      [
        '{"repo":"owner/repo","limit":30,"maxPages":4,"cursor":"2"}',
        '{"repo":"owner/repo","limit":30,"maxPages":4,"cursor":"2"}',
      ],
    ])('applies GitHub cursor rules to a full config update (%s)', async (config, expected) => {
      const { service, sourceRepo } = createService();
      const source = {
        sourceType: SourceType.github,
        baseUrl: null,
        config: '{"repo":"owner/repo","limit":30,"cursor":"2"}',
      };
      sourceRepo.findById.mockResolvedValue(source);

      await service.updateSource('source-1', { config });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ config: expected }),
        source,
      );
    });
    it('clears the old RSS cursor when the effective feed URL changes', async () => {
      const { service, sourceRepo } = createService();
      const source = {
        sourceType: SourceType.rss,
        baseUrl: 'https://example.com/old.xml',
        config: '{"limit":10,"cursor":"offset:50"}',
      };
      sourceRepo.findById.mockResolvedValue(source);

      await service.updateSource('source-1', { baseUrl: 'https://example.com/new.xml' });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({
          baseUrl: 'https://example.com/new.xml',
          config: '{"limit":10}',
        }),
        source,
      );
    });

    it('preserves the RSS cursor when its configured feed override remains unchanged', async () => {
      const { service, sourceRepo } = createService();
      const source = {
        sourceType: SourceType.rss,
        baseUrl: 'https://example.com/old.xml',
        config: '{"filters":{"feedUrl":"https://example.com/custom.xml"},"cursor":"offset:50"}',
      };
      sourceRepo.findById.mockResolvedValue(source);

      await service.updateSource('source-1', { baseUrl: 'https://example.com/new.xml' });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ config: undefined }),
        source,
      );
    });

    it.each([
      [
        '{"sort":"Newest","period":"AllTime","nsfw":false,"cursor":"abc"}',
        '{"sort":"MostFavorited","period":"AllTime","nsfw":false,"cursor":"abc"}',
        '{"sort":"MostFavorited","period":"AllTime","nsfw":false}',
      ],
      [
        '{"filters":{"sort":"Newest","period":"AllTime","nsfw":false},"cursor":"abc"}',
        '{"filters":{"sort":"Newest","period":"Day","nsfw":false},"cursor":"abc"}',
        '{"filters":{"sort":"Newest","period":"Day","nsfw":false}}',
      ],
    ])('clears the Civitai cursor when sync filters change', async (before, config, expected) => {
      const { service, sourceRepo } = createService();
      const source = {
        sourceType: SourceType.civitai,
        baseUrl: null,
        config: before,
      };
      sourceRepo.findById.mockResolvedValue(source);

      await service.updateSource('source-1', { config });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ config: expected }),
        source,
      );
    });

    it('reapplies a page-count change on top of the latest cursor', async () => {
      const { service, sourceRepo } = createService();
      const before = {
        sourceType: SourceType.github,
        baseUrl: null,
        config: '{"repo":"owner/repo","cursor":"2"}',
      };
      const after = { ...before, config: '{"repo":"owner/repo","cursor":"3"}' };
      sourceRepo.findById.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
      sourceRepo.update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Config changed', {
          code: 'P2025',
          clientVersion: '5.22.0',
        }),
      );

      await service.updateSource('source-1', { syncMaxPages: 5 });

      expect(sourceRepo.update).toHaveBeenNthCalledWith(
        2,
        'source-1',
        expect.objectContaining({
          config: '{"repo":"owner/repo","cursor":"3","maxPages":5}',
        }),
        after,
      );
    });

    it.each([SourceType.github, SourceType.rss])(
      'updates page size with the correct cursor semantics for %s',
      async (sourceType) => {
        const { service, sourceRepo } = createService();
        const source = { sourceType, baseUrl: null, config: '{"limit":30,"cursor":"2"}' };
        sourceRepo.findById.mockResolvedValue(source);

        await service.updateSource('source-1', { syncLimit: 50 });

        expect(sourceRepo.update).toHaveBeenCalledWith(
          'source-1',
          expect.objectContaining({
            config: sourceType === SourceType.github ? '{"limit":50}' : '{"limit":50,"cursor":"2"}',
          }),
          source,
        );
      },
    );
    it('clamps API page-size updates to the GitHub connector limit', async () => {
      const { service, sourceRepo } = createService();
      const source = {
        sourceType: SourceType.github,
        baseUrl: null,
        config: '{"repo":"owner/repo","limit":30,"cursor":"2"}',
      };
      sourceRepo.findById.mockResolvedValue(source);

      await service.updateSource('source-1', { syncLimit: 150 });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ config: '{"repo":"owner/repo","limit":100}' }),
        source,
      );
    });

    it('reapplies legacy policy fields after a concurrent config update', async () => {
      const { service, sourceRepo } = createService();
      const initial = {
        sourceType: SourceType.github,
        baseUrl: null,
        config: '{"repo":"owner/repo","cursor":"2"}',
        allowedModes: 'link_only,metadata_only',
        requiresReview: false,
      };
      const latest = {
        ...initial,
        config: '{"repo":"owner/repo","cursor":"3"}',
        allowedModes: 'link_only,metadata_only,archive_snapshot',
      };
      sourceRepo.findById.mockResolvedValueOnce(initial).mockResolvedValueOnce(latest);
      sourceRepo.update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Config changed', {
          code: 'P2025',
          clientVersion: '5.22.0',
        }),
      );

      await service.updateSource('source-1', {
        config: '{"repo":"owner/other","cursor":"stale"}',
        allowedModes: 'link_only,mirror_file',
        requiresReview: false,
      });

      expect(sourceRepo.update).toHaveBeenNthCalledWith(
        2,
        'source-1',
        expect.objectContaining({
          config: '{"repo":"owner/other"}',
          allowedModes: 'link_only,mirror_file',
          requiresReview: false,
        }),
        latest,
      );
    });
    it('reapplies a snapshot-only change on top of concurrent download revocation', async () => {
      const { service, sourceRepo } = createService();
      const original = { allowedModes: 'link_only,mirror_file', requiresReview: false };
      const revoked = { allowedModes: 'link_only,metadata_only', requiresReview: false };
      sourceRepo.findById.mockResolvedValueOnce(original).mockResolvedValueOnce(revoked);
      sourceRepo.update
        .mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('Policy changed', {
            code: 'P2025',
            clientVersion: '5.22.0',
          }),
        )
        .mockResolvedValueOnce({ allowedModes: 'link_only,metadata_only,archive_snapshot' });

      await expect(
        service.updateSource('source-1', { allowSnapshot: true }),
      ).resolves.toMatchObject({
        allowedModes: 'link_only,metadata_only,archive_snapshot',
      });
      expect(sourceRepo.update).toHaveBeenNthCalledWith(
        1,
        'source-1',
        expect.objectContaining({
          allowedModes: 'link_only,mirror_file,archive_snapshot',
        }),
        original,
      );
      expect(sourceRepo.update).toHaveBeenNthCalledWith(
        2,
        'source-1',
        expect.objectContaining({
          allowedModes: 'link_only,metadata_only,archive_snapshot',
          requiresReview: undefined,
        }),
        revoked,
      );
    });

    it('removes snapshot-only permission without enabling legacy reviewed mirror', async () => {
      const { service, sourceRepo } = createService();
      const original = { allowedModes: 'archive_snapshot', requiresReview: true };
      sourceRepo.findById.mockResolvedValue(original);

      await service.updateSource('source-1', { allowSnapshot: false });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({
          allowedModes: 'metadata_only',
          requiresReview: false,
        }),
        original,
      );
    });
    it('rejects updating a non-existent source', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findById.mockResolvedValue(null);

      await expect(service.updateSource('missing', { name: 'Updated' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('rejects updating slug to an already-taken value', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findById.mockResolvedValue({ id: 'source-1', slug: 'old-slug' });
      sourceRepo.findBySlug.mockResolvedValue({ id: 'source-2', slug: 'taken-slug' });

      await expect(service.updateSource('source-1', { slug: 'taken-slug' })).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('allows updating slug to its own current value', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findById.mockResolvedValue({ id: 'source-1', slug: 'same-slug' });
      sourceRepo.update.mockResolvedValue({ id: 'source-1', slug: 'same-slug' });

      const _result = await service.updateSource('source-1', { slug: 'same-slug' });
      expect(sourceRepo.update).toHaveBeenCalled();
    });

    it('clears autoSyncIntervalHours when null is passed', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findById.mockResolvedValue({ id: 'source-1', slug: 'same-slug' });
      sourceRepo.update.mockResolvedValue({ id: 'source-1' });

      await service.updateSource('source-1', { autoSyncIntervalHours: null });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ autoSyncIntervalHours: null }),
      );
    });

    it('updates autoSyncIntervalHours to the given value', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findById.mockResolvedValue({ id: 'source-1', slug: 'same-slug' });
      sourceRepo.update.mockResolvedValue({ id: 'source-1' });

      await service.updateSource('source-1', { autoSyncIntervalHours: 6 });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ autoSyncIntervalHours: 6 }),
      );
    });

    it('clears downloadCategoryId when null is passed', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findById.mockResolvedValue({ id: 'source-1', slug: 'same-slug' });
      sourceRepo.update.mockResolvedValue({ id: 'source-1' });

      await service.updateSource('source-1', { downloadCategoryId: null });

      expect(sourceRepo.update).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ downloadCategoryId: null }),
      );
    });

    it('rejects updating to a non-existent download folder', async () => {
      const { service, sourceRepo } = createService({
        findCategoryById: vi.fn().mockResolvedValue(null),
      });
      sourceRepo.findById.mockResolvedValue({ id: 'source-1', slug: 'same-slug' });

      await expect(
        service.updateSource('source-1', { downloadCategoryId: 'missing-folder' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(sourceRepo.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteSource', () => {
    it('deletes a source even when it has associated resources', async () => {
      const { service, sourceRepo } = createService();
      // 方案 B：有关联资源的来源也可删除，repo 直接返回 deleted: true
      sourceRepo.delete.mockResolvedValue({ deleted: true });

      await expect(service.deleteSource('source-1')).resolves.toEqual({
        id: 'source-1',
        deleted: true,
      });
    });

    it('rejects deleting a non-existent source', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.delete.mockResolvedValue({ deleted: false, reason: 'not_found' });

      await expect(service.deleteSource('missing')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('deletes a source with no associations', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.delete.mockResolvedValue({ deleted: true });

      const result = await service.deleteSource('source-1');
      expect(result).toEqual({ id: 'source-1', deleted: true });
    });
  });

  describe('getSource', () => {
    it('throws NotFoundException for missing source', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findById.mockResolvedValue(null);

      await expect(service.getSource('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('allowedModes validation', () => {
    it('accepts valid comma-separated modes', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue(null);
      sourceRepo.create.mockResolvedValue({ id: 'new' });

      await service.createSource({
        name: 'Test',
        slug: 'test',
        sourceType: SourceType.link_metadata,
        allowedModes: 'link_only,metadata_only',
      });

      expect(sourceRepo.create).toHaveBeenCalled();
    });

    it('rejects modes that are not valid AcquisitionMode values', async () => {
      const { service, sourceRepo } = createService();
      sourceRepo.findBySlug.mockResolvedValue(null);

      await expect(
        service.createSource({
          name: 'Test',
          slug: 'test',
          sourceType: SourceType.link_metadata,
          allowedModes: 'link_only,invalid_mode',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
