import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { DesignService } from './design.service';

/**
 * 设计任务轮询（AI 生成、AI 编排、Playwright 渲染校验）。
 *
 * 与处理任务、快照 Worker 共用 `execution.processingEnabled`：
 * API 设 `EXECUTION_ENABLED=false` 时本进程只入队，认领与渲染留给独立 Worker。
 * 过期参考快照的清理也只在执行进程跑，避免两个进程同时删。
 */
@Injectable()
export class DesignTaskProcessor implements OnModuleInit {
  private readonly logger = new Logger(DesignTaskProcessor.name);
  private readonly processingEnabled: boolean;
  private running = false;

  constructor(
    private readonly designService: DesignService,
    config: ConfigService,
  ) {
    this.processingEnabled = config.get<boolean>('execution.processingEnabled') ?? true;
  }

  onModuleInit() {
    if (!this.processingEnabled) {
      this.logger.log('设计任务执行已关闭（EXECUTION_ENABLED=false），本进程只入队');
      return;
    }
    this.logger.log(`设计任务执行已开启（pid=${process.pid}）`);
  }

  @Interval(1_000)
  async process() {
    if (!this.processingEnabled || this.running) return;
    this.running = true;
    try {
      await this.designService.processNextTask();
    } catch (error) {
      this.logger.error(
        `Design task processing failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  @Interval(60 * 60 * 1000)
  async cleanupExpiredReferences() {
    if (!this.processingEnabled) return;
    try {
      await this.designService.cleanupExpiredReferenceSnapshots();
    } catch (error) {
      this.logger.error(
        `Design reference cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
