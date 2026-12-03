import { RepositoryProvisionGenerationRepository } from './repository-provision-generation.repository';
import { RepositoryDeletionRepository } from './repository-deletion.repository';
import { PrismaSerializationRetryRepository } from './prisma-serialization-retry.repository';
import { PlatformRepository } from './platform.repository';
import { LockProgramTreeRepository } from './lock-program-tree.repository';
import { Global, Module } from '@nestjs/common';
import { AuditLogReadRepository } from './audit-log-read.repository';
import { AuditLogReadService } from './audit-log-read.service';
import { AccountAuditSourceService } from './account-audit-source.service';
import { TeamAuditSourceService } from './team-audit-source.service';
import { ProgramAuditSourceService } from './program-audit-source.service';
import { SubmissionAuditSourceService } from './submission-audit-source.service';
import { LoginAuditSourceService } from './login-audit-source.service';
import { AuthConfig } from './auth.config';
import { AuthSessionService } from './auth-session.service';
import { HealthController } from './health.controller';
import { HealthRepository } from './health.repository';
import { HealthService } from './health.service';
import { ShutdownDeadlineService } from './shutdown-deadline.service';
import { S3ObjectStorageClient } from './s3-object-storage.client';
import {
  ObjectStorageConfig,
  OBJECT_INVENTORY,
  OBJECT_STORAGE,
} from './object-storage.config';
import { PrismaService } from './prisma.service';
import {
  PROCESS_RUNTIME_CONFIG,
  RUNTIME_CONFIG,
} from './runtime-config-instance.config';
import { S3ObjectInventoryClient } from './s3-object-inventory.client';
import { HistoryMetadataService } from './history-metadata.service';
import { OriginGuard } from './origin.guard';
import { RolesGuard } from './roles.guard';

export const AUDIT_LOG_READ_PROVIDERS = [
  AuditLogReadRepository,
  AccountAuditSourceService,
  TeamAuditSourceService,
  ProgramAuditSourceService,
  SubmissionAuditSourceService,
  LoginAuditSourceService,
  AuditLogReadService,
] as const;

@Global()
@Module({
  controllers: [HealthController],
  providers: [
    RepositoryDeletionRepository,
    RepositoryProvisionGenerationRepository,
    PrismaSerializationRetryRepository,
    PlatformRepository,
    {
      provide: RUNTIME_CONFIG,
      useValue: PROCESS_RUNTIME_CONFIG,
    },
    PrismaService,
    ObjectStorageConfig,
    { provide: OBJECT_STORAGE, useClass: S3ObjectStorageClient },
    { provide: OBJECT_INVENTORY, useClass: S3ObjectInventoryClient },
    HealthRepository,
    LockProgramTreeRepository,
    HealthService,
    ShutdownDeadlineService,
    HistoryMetadataService,
    ...AUDIT_LOG_READ_PROVIDERS,
    RolesGuard,
    AuthConfig,
    AuthSessionService,
    OriginGuard,
  ],
  exports: [
    RepositoryDeletionRepository,
    RUNTIME_CONFIG,
    LockProgramTreeRepository,
    PrismaService,
    OBJECT_STORAGE,
    OBJECT_INVENTORY,
    HistoryMetadataService,
    AuditLogReadService,
    RolesGuard,
    PlatformRepository,
    PrismaSerializationRetryRepository,
    RepositoryProvisionGenerationRepository,
    AuthConfig,
    AuthSessionService,
    OriginGuard,
  ],
})
export class PlatformModule {}
