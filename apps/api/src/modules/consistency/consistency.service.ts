import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConsistencyRepository } from './repositories/consistency.repository';
import { IStorageService, STORAGE_SERVICE } from '../storage/interfaces/storage-service.interface';

export interface ConsistencyReport {
  checkedAt: string;
  databaseFileCount: number;
  storageFileCount: number;
  missingStorageFiles: string[];
  orphanStorageFiles: string[];
  expiredTempFiles: string[];
  summary: {
    missingStorageFiles: number;
    orphanStorageFiles: number;
    expiredTempFiles: number;
  };
}

@Injectable()
export class ConsistencyService {
  constructor(
    private readonly consistencyRepo: ConsistencyRepository,
    private readonly config: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storage: IStorageService,
  ) {}

  async check(): Promise<ConsistencyReport> {
    const [resourcePaths, designPaths, storageObjects] = await Promise.all([
      this.consistencyRepo.listResourceFilePaths(),
      this.consistencyRepo.listDesignArtifactPaths(),
      this.storage.listObjects(),
    ]);
    // 去重：resourceFile.storagePath 不唯一，且设计产物引用集与资源文件集可能
    // 出现同一路径。否则 databaseFileCount 会虚高，缺失文件也会重复上报。
    const dbPaths = [...new Set([...resourcePaths, ...designPaths])];
    const storageKeys = storageObjects.map((object) => object.key);

    const dbPathSet = new Set(dbPaths);
    const storageKeySet = new Set(storageKeys);
    const now = Date.now();
    const tempTtlMs = this.config.get<number>('upload.tempTtlSeconds', 3600) * 1000;

    const missingStorageFiles = dbPaths.filter((path) => !storageKeySet.has(path));
    const orphanStorageFiles = storageKeys.filter(
      (key) => !dbPathSet.has(key) && !isExemptFromOrphanReport(key),
    );
    const expiredTempFiles = storageObjects
      .filter(
        (object) => object.key.startsWith('temp/') && now - object.modifiedAt.getTime() > tempTtlMs,
      )
      .map((object) => object.key);

    return {
      checkedAt: new Date(now).toISOString(),
      databaseFileCount: dbPaths.length,
      storageFileCount: storageKeys.length,
      missingStorageFiles,
      orphanStorageFiles,
      expiredTempFiles,
      summary: {
        missingStorageFiles: missingStorageFiles.length,
        orphanStorageFiles: orphanStorageFiles.length,
        expiredTempFiles: expiredTempFiles.length,
      },
    };
  }
}

/**
 * 是否豁免"孤儿文件"上报。
 *
 * 只剩 `temp/`：上传中转，由 temp-cleanup-cron 负责回收。
 *
 * 设计运营台的渲染产物（`design-previews/`、`design-diffs/`）曾经被整体豁免，
 * 因为归属记录不在 resourceFile 表里。但那样一来，渲染器写盘后写库失败留下的
 * PNG 永远不会被看见。现在这些引用由 listDesignArtifactPaths() 提供，无引用的
 * 产物会正常出现在孤儿列表里。
 *
 * 注意本模块**只报告不清理**，所以列入报告不会导致文件被自动删除。
 */
function isExemptFromOrphanReport(key: string): boolean {
  return key.startsWith('temp/');
}
