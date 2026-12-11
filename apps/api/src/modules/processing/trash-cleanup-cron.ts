import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ResourceService } from '../resource/resource.service';

@Injectable()
export class TrashCleanupCron {
  private readonly logger = new Logger(TrashCleanupCron.name);

  constructor(
    private readonly config: ConfigService,
    private readonly resourceService: ResourceService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async handleCleanup(): Promise<void> {
    if (!(this.config.get<boolean>('execution.processingEnabled') ?? true)) return;

    const retentionDays = this.config.get<number>('trash.retentionDays') ?? 0;
    if (retentionDays <= 0) return;

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    try {
      const result = await this.resourceService.emptyTrash({ olderThan: cutoff });
      if (result.deletedResources > 0 || result.deletedFiles > 0) {
        this.logger.log(
          `Trash retention cleanup removed ${result.deletedResources} resources and ${result.deletedFiles} files`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Trash retention cleanup failed: ${message}`);
    }
  }
}
