import { randomUUID } from 'node:crypto';
import { SequentialRepository } from '../platform/sequential.repository';
import {
  BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { RepositoryProvisionWorkerService } from './repository-provision-worker.service';
import { RepositoriesRepository } from './repositories.repository';
import { REPOSITORY_PROVISION_EVENT_TYPE } from './repository-provision-event.config';
import { InvalidRepositoryProvisionEventError } from './repositories.error';
import { REPOSITORY_ACCESS_SYNC_EVENT_TYPE } from '../platform/repository-access-sync.config';
import { RepositoryProvisionEventService } from './repository-provision-event.service';

const DEFAULT_OUTBOX_LEASE_MS = 5 * 60_000;
const PROVISION_POLL_INTERVAL_MS = 5_000;
const PROVISION_BATCH_SIZE = 10;

export type RepositoryOutboxConsumeResult =
  | { readonly kind: 'EMPTY' }
  | {
      readonly kind: 'CONSUMED';
      readonly eventId: string;
      readonly jobId: string;
    }
  | { readonly kind: 'FAILED'; readonly eventId: string };

@Injectable()
export class RepositoryOutboxConsumerService
  implements OnModuleDestroy, BeforeApplicationShutdown
{
  private readonly sequential = new SequentialRepository();

  private readonly logger = new Logger(RepositoryOutboxConsumerService.name);
  private readonly schedulerLogger = new Logger('RepositoryProvisionScheduler');
  private readonly workerId = `repository-${randomUUID()}`;
  private inFlight?: Promise<void>;
  private shuttingDown = false;

  constructor(
    private readonly repository: RepositoriesRepository,
    @Inject(RepositoryProvisionWorkerService)
    private readonly worker: Pick<RepositoryProvisionWorkerService, 'runNext'>,
    private readonly repositoryProvisionEventService: RepositoryProvisionEventService,
    @Optional()
    private readonly now: () => Date = () => new Date(),
  ) {}

  @Interval('repository-provision', PROVISION_POLL_INTERVAL_MS)
  async poll(): Promise<void> {
    if (this.shuttingDown || this.inFlight) return;
    this.inFlight = this.pollBatch();
    try {
      await this.inFlight;
    } finally {
      this.inFlight = undefined;
    }
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.onModuleDestroy();
    await this.inFlight;
  }

  private async pollBatch(): Promise<void> {
    try {
      await this.runBatch();
    } catch (error) {
      this.schedulerLogger.error({
        event: 'repositories.provision.poll.failed',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  async runBatch(): Promise<void> {
    const drain = async (next: () => Promise<{ readonly kind: string }>) => {
      for await (const run of this.sequential.items(
        Array.from({ length: PROVISION_BATCH_SIZE }, () => next),
      )) {
        if ((await run()).kind === 'EMPTY') break;
      }
    };
    await drain(() => this.consumeNext(this.workerId, this.now()));
    await drain(() => this.worker.runNext(this.workerId));
  }

  async consumeNext(
    workerId: string,
    now = new Date(),
  ): Promise<RepositoryOutboxConsumeResult> {
    return this.repository.withTransaction(async (store) => {
      const event = await store.claimProvisionEvent({
        workerId,
        now,
        leaseMs: DEFAULT_OUTBOX_LEASE_MS,
      });
      if (event === null) {
        return { kind: 'EMPTY' };
      }

      try {
        if (event.type === REPOSITORY_PROVISION_EVENT_TYPE) {
          const payload =
            this.repositoryProvisionEventService.parseRepositoryProvisionEvent(
              event.payload,
            );
          if (payload.teamId !== event.aggregateId) {
            throw new InvalidRepositoryProvisionEventError();
          }
          const job = await store.findProvisionJob(payload.teamId);
          if (job === null) {
            throw new InvalidRepositoryProvisionEventError();
          }
          if (job.currentEventId !== event.id) {
            await store.confirmSupersededProvisionEvent(
              event.id,
              payload.teamId,
              now,
              (stored) =>
                this.repositoryProvisionEventService.parseRepositoryProvisionEvent(
                  stored,
                ),
            );
          }

          await store.completeProvisionEvent(event.id, workerId, now);
          return { kind: 'CONSUMED', eventId: event.id, jobId: job.id };
        }

        const payload = this.parseEventPayload(event.type, event.payload);
        if (payload.teamId !== event.aggregateId) {
          throw new InvalidRepositoryProvisionEventError();
        }
        const job = await store.upsertProvisionJob(payload.teamId, now);
        await store.completeProvisionEvent(event.id, workerId, now);
        return { kind: 'CONSUMED', eventId: event.id, jobId: job.id };
      } catch (error) {
        if (!(error instanceof InvalidRepositoryProvisionEventError)) {
          throw error;
        }
        await store.failProvisionEvent(event.id, workerId);
        this.logger.warn({
          event: 'repositories.outbox.failed',
          eventId: event.id,
          errorCode: 'INVALID_REPOSITORY_PROVISION_EVENT',
        });
        return { kind: 'FAILED', eventId: event.id };
      }
    });
  }

  private parseEventPayload(
    type: string,
    payload: unknown,
  ): { readonly teamId: string } {
    if (type === REPOSITORY_ACCESS_SYNC_EVENT_TYPE) {
      return this.repositoryProvisionEventService.parseRepositoryAccessSyncEvent(
        payload,
      );
    }
    throw new InvalidRepositoryProvisionEventError();
  }
}
