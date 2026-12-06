import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DesignDocumentService } from './design-document.service';
import { DesignMediaService } from './design-media.service';
import {
  assertDependenciesPublished,
  assertDraftCurrent,
  canonicalJson,
  contentHash,
  createDependencies,
  getCandidateContent,
} from './design-content';
import type { DesignKind } from './design.types';

/**
 * 版本生命周期与发布。
 *
 * 单独成服务的理由：这是设计运营台唯一会**改写正式版本指针**的地方。
 * 两条不变量必须在一个事务里同时成立，出错会留下"版本已建但文档未指向它"的状态：
 *   1. 版本号取 `max(versionNumber) + 1`
 *   2. 用条件更新（`where.currentPublishedVersionId = 草稿基准`）认领版本指针，
 *      `count !== 1` 说明有人并发发布过，整笔回滚
 *
 * 发布前的依赖门禁与内容规范化在 `design-content.ts`；这里只负责流程编排。
 */
@Injectable()
export class DesignPublishService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DesignDocumentService,
    private readonly media: DesignMediaService,
  ) {}

  /**
   * 发布单个草稿。
   *
   * 已发布的草稿走幂等分支返回文档（前端重复点发布会拿到当前状态而不是报错），
   * 未发布的返回新建的版本——两种返回形状不同，是历史行为，改动会破坏前端，暂保持不变。
   */
  async publishDraft(draftId: string) {
    const draft = await this.prisma.designDraft.findUnique({
      where: { id: draftId },
      include: {
        document: true,
        baseVersion: true,
        candidates: {
          where: { status: 'selected' },
          include: {
            validationRuns: {
              where: { status: { in: ['succeeded', 'failed'] } },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });
    if (!draft) throw new NotFoundException(`草稿 ${draftId} 不存在`);
    if (draft.status === 'published') return this.documents.getDocument(draft.documentId);
    if (draft.document.status === 'archived') {
      throw new ConflictException('资产已归档，不能发布');
    }
    if (draft.status !== 'ready') throw new BadRequestException('请先选择一个通过校验的候选方案');
    const candidate = draft.candidates[0];
    if (!candidate || candidate.validationRuns[0]?.status !== 'succeeded') {
      throw new BadRequestException('没有可发布的已校验候选方案');
    }
    assertDraftCurrent(draft, draft.document);
    const content = getCandidateContent(candidate.patch, draft.document.kind as DesignKind);
    await assertDependenciesPublished(this.prisma, content, draft.documentId);
    const encoded = canonicalJson(content);
    const nextHash = contentHash(encoded);
    // 创建向导会先写入 v1，再把同一份内容走一遍草稿发布。内容没变就不要再叠一版，
    // 否则版本历史里会出现两条相同哈希。
    if (draft.baseVersion?.contentHash && draft.baseVersion.contentHash === nextHash) {
      return this.adoptCurrentVersion(draft, candidate.id);
    }
    // 素材已被删除时拒绝发布，而不是把「素材不可用」的占位固化成正式版本。
    // 放在幂等分支之后，避免内容未变的重试被误拒。
    await this.media.assertAvailable(content);

    return this.prisma.$transaction(async (tx) => {
      const versionNumber =
        (
          await tx.designVersion.aggregate({
            where: { documentId: draft.documentId },
            _max: { versionNumber: true },
          })
        )._max.versionNumber! + 1;
      const version = await tx.designVersion.create({
        data: {
          documentId: draft.documentId,
          versionNumber,
          baseVersionId: draft.baseVersionId,
          content: encoded,
          contentHash: nextHash,
          summary: candidate.rationale || `采用候选方案 ${candidate.label}`,
          changeKind: 'update',
          publishedAt: new Date(),
        },
      });
      await createDependencies(tx, content, draft.documentId, version.id);
      const updated = await tx.designDocument.updateMany({
        where: {
          id: draft.documentId,
          currentPublishedVersionId: draft.baseVersionId,
          status: { not: 'archived' },
        },
        data: { currentPublishedVersionId: version.id, status: 'published' },
      });
      if (updated.count !== 1)
        throw new ConflictException('正式版本已变化或资产已归档，草稿已过期；请刷新后重试');
      await tx.candidateProposal.update({
        where: { id: candidate.id },
        data: { status: 'published' },
      });
      await tx.designDraft.update({
        where: { id: draft.id },
        data: { status: 'published', lockVersion: { increment: 1 } },
      });
      return version;
    });
  }

  /**
   * 候选内容和当前正式版本一致时，只把草稿和候选标成已发布，不新建版本。
   */
  private async adoptCurrentVersion(
    draft: {
      id: string;
      documentId: string;
      baseVersionId: string;
    },
    candidateId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.designDocument.updateMany({
        where: {
          id: draft.documentId,
          currentPublishedVersionId: draft.baseVersionId,
          status: { not: 'archived' },
        },
        data: { status: 'published' },
      });
      if (updated.count !== 1)
        throw new ConflictException('正式版本已变化或资产已归档，草稿已过期；请刷新后重试');
      await tx.candidateProposal.update({
        where: { id: candidateId },
        data: { status: 'published' },
      });
      await tx.designDraft.update({
        where: { id: draft.id },
        data: { status: 'published', lockVersion: { increment: 1 } },
      });
      return tx.designVersion.findUniqueOrThrow({ where: { id: draft.baseVersionId } });
    });
  }
}
