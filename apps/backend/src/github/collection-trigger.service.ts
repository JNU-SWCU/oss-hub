import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { CollectionSweepRunnerService } from './collection-sweep-runner.service';
import {
  CollectionSyncService,
  type CollectionRunKind,
} from './collection-sync.service';
import { CollectionUserActivityService } from './collection-user-activity.service';
export const COLLECTION_CRON_JOB_NAME = 'collection-reconciliation';
export const COLLECTION_CRON_EXPRESSION = '0 0 * * * *';
export const COLLECTION_WEEKLY_CRON_JOB_NAME = 'collection-weekly-full-scan';
export const COLLECTION_WEEKLY_CRON_EXPRESSION = '0 0 3 * * 0';

const isWeeklyFullScanHour = (at: Date): boolean => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  return (
    parts.find((part) => part.type === 'weekday')?.value === 'Sun' &&
    parts.find((part) => part.type === 'hour')?.value === '03'
  );
};

@Injectable()
export class CollectionTriggerService
  implements OnModuleDestroy, BeforeApplicationShutdown
{
  private readonly logger = new Logger('CollectionSchedulerService');
  private readonly ownerId = `scheduler:${randomUUID()}`;
  private readonly sweeps: CollectionSweepRunnerService;
  private readonly inFlight = new Map<CollectionRunKind, Promise<void>>();
  private shuttingDown = false;

  constructor(
    private readonly sync: CollectionSyncService,
    userActivity: CollectionUserActivityService,
  ) {
    this.sweeps = new CollectionSweepRunnerService(
      sync,
      userActivity,
      this.logger,
      'collection.scheduler',
    );
  }

  @Cron(COLLECTION_CRON_EXPRESSION, {
    name: COLLECTION_CRON_JOB_NAME,
    timeZone: 'Asia/Seoul',
    waitForCompletion: true,
  })
  handleCron(): Promise<void> {
    if (isWeeklyFullScanHour(new Date())) return Promise.resolve();
    return this.runScheduled('hourly');
  }

  @Cron(COLLECTION_WEEKLY_CRON_EXPRESSION, {
    name: COLLECTION_WEEKLY_CRON_JOB_NAME,
    timeZone: 'Asia/Seoul',
    waitForCompletion: true,
  })
  handleWeeklyCron(): Promise<void> {
    return this.runScheduled('weekly');
  }

  async runScheduled(kind: CollectionRunKind): Promise<void> {
    if (this.shuttingDown || this.inFlight.has(kind)) return;
    const running = this.runSweeps(randomUUID(), kind);
    this.inFlight.set(kind, running);
    try {
      await running;
    } finally {
      this.inFlight.delete(kind);
    }
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.onModuleDestroy();
    await Promise.all(this.inFlight.values());
  }

  private async runSweeps(
    runId: string,
    kind: CollectionRunKind,
  ): Promise<void> {
    try {
      await this.sweeps.start(this.ownerId, runId, kind);
    } catch (error) {
      this.logger.error({
        event: 'collection.scheduler.failed',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  trigger(
    kind: CollectionRunKind,
  ): Promise<{ runId: string; status: 'PENDING' }> {
    const runId = randomUUID();
    void this.runSweeps(runId, kind);
    return Promise.resolve({ runId, status: 'PENDING' });
  }

  collectRepository(githubRepositoryId: bigint): void {
    const runId = randomUUID();
    const startedAt = Date.now();
    this.sweeps.observeRepository(
      runId,
      startedAt,
      this.sync.runRepository(this.ownerId, githubRepositoryId, runId),
    );
  }
}
