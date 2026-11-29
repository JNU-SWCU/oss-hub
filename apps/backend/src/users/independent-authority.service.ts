import { DomainException } from '../platform/error-code.error';
import { Inject, Injectable } from '@nestjs/common';
import { AccountStatus } from '@prisma/client';
import { UserHistoryRepository } from './user-history.repository';
import type {
  UserHistoryRecordInput,
  IndependentAuthorityAuditAction,
} from '../platform/history-metadata.config';
import type {
  IndependentAuthorityAuditMetadata,
  AuditPersonSnapshot,
  IndependentAuthorityAuditState,
} from '../platform/history-metadata.config';
import { ROLES_ERROR_CODES, RolesErrorCode } from './roles-error-code.error';
import {
  IndependentAuthorityRepository,
  type IndependentAuthorityRepositoryPort,
  type IndependentAuthorityTransactionStore,
  type IndependentAuthorityUserRecord,
  IndependentAuthorityState,
  AuthorityTarget,
  IndependentAuthorityTransition,
  type StaffAccessMutationCommand,
  type AdminAuthorityMutationCommand,
  type IndependentAuthorityMutationResult,
} from './independent-authority.repository';
import {
  AUTHORITY_TARGETS,
  STAFF_ACCESS_COMMANDS,
  ADMIN_ACCESS_COMMANDS,
} from './admin-access-query.config';
import { type AdminAccessActor } from './admin-access-read.repository';
import { AdminAccessMutationService } from './admin-access-mutation.service';
import { HistoryMetadataService } from '../platform/history-metadata.service';
import { UserProfileService } from './user-profile.service';

export type IndependentAuthorityCommand =
  StaffAccessMutationCommand | AdminAuthorityMutationCommand;

export type IndependentAuthorityAuditRecordInput = Omit<
  UserHistoryRecordInput,
  'action' | 'metadata'
> & {
  readonly action: IndependentAuthorityAuditAction;
  readonly metadata: IndependentAuthorityAuditMetadata;
};

function personSnapshot(person: {
  readonly name: string | null;
  readonly githubLogin: string;
}): AuditPersonSnapshot {
  return {
    displayName: person.name,
    githubLogin: person.githubLogin,
  };
}

function authorityState(
  authority: Pick<
    IndependentAuthorityUserRecord,
    'memberKind' | 'hasStaffAccess' | 'hasAdminAccess' | 'role'
  >,
  accountStatus: IndependentAuthorityUserRecord['accountStatus'],
): IndependentAuthorityAuditState {
  return {
    memberKind: authority.memberKind,
    hasStaffAccess: authority.hasStaffAccess,
    hasAdminAccess: authority.hasAdminAccess,
    role: authority.role,
    accountStatus,
  };
}

@Injectable()
export class IndependentAuthorityService {
  constructor(
    @Inject(IndependentAuthorityRepository)
    private readonly repository: IndependentAuthorityRepositoryPort,
    @Inject(UserHistoryRepository)
    private readonly userHistory: Pick<UserHistoryRepository, 'record'>,
    private readonly historyMetadataService: HistoryMetadataService,
    private readonly adminAccessMutationService: AdminAccessMutationService,
    private readonly userProfileService: UserProfileService,
  ) {}

  adminCommandFromRequest(request: {
    readonly command: string;
  }): AdminAuthorityMutationCommand {
    switch (request.command) {
      case ADMIN_ACCESS_COMMANDS.GRANT:
      case ADMIN_ACCESS_COMMANDS.REVOKE:
        return { command: request.command };
      default:
        throw new DomainException(
          ROLES_ERROR_CODES[RolesErrorCode.INVALID_ACCESS_REQUEST_DECISION],
        );
    }
  }

  patchStaffAccess(
    actorGithubId: bigint,
    userId: string,
    command: StaffAccessMutationCommand,
  ): Promise<IndependentAuthorityMutationResult> {
    return this.mutate(
      actorGithubId,
      userId,
      AUTHORITY_TARGETS.STAFF,
      command.command === STAFF_ACCESS_COMMANDS.GRANT,
      command,
    );
  }

  patchAdminAccessFromRequest(
    actorGithubId: bigint,
    userId: string,
    request: { readonly command: string },
  ): Promise<IndependentAuthorityMutationResult> {
    this.adminAccessMutationService.requireValidUserId(userId);
    return this.patchAdminAccess(
      actorGithubId,
      userId,
      this.adminCommandFromRequest(request),
    );
  }

  patchAdminAccess(
    actorGithubId: bigint,
    userId: string,
    command: AdminAuthorityMutationCommand,
  ): Promise<IndependentAuthorityMutationResult> {
    return this.mutate(
      actorGithubId,
      userId,
      AUTHORITY_TARGETS.ADMIN,
      command.command === ADMIN_ACCESS_COMMANDS.GRANT,
      command,
    );
  }

  private mutate(
    actorGithubId: bigint,
    userId: string,
    target: AuthorityTarget,
    enabled: boolean,
    command: IndependentAuthorityCommand,
  ): Promise<IndependentAuthorityMutationResult> {
    return this.repository.withTransaction(async (store) => {
      const activeAdminCount = await store.lockActiveAdmins();
      const actor = this.adminAccessMutationService.requireActiveAdmin(
        await store.findActorByGithubId(actorGithubId),
      );
      const beforeRow = await this.requireTarget(store, userId);
      const before: IndependentAuthorityUserRecord = {
        ...this.adminAccessMutationService.toAdminAccessUserRecord(beforeRow),
        selectedMemberKind: beforeRow.selectedMemberKind,
      };
      const revokesLastActiveAdmin =
        target === AUTHORITY_TARGETS.ADMIN &&
        before.hasAdminAccess &&
        !enabled &&
        before.accountStatus === AccountStatus.ACTIVE &&
        activeAdminCount <= 1;
      if (revokesLastActiveAdmin) {
        throw this.adminAccessMutationService.roleError(
          RolesErrorCode.LAST_ACTIVE_ADMIN_REQUIRED,
        );
      }

      if (
        target === AUTHORITY_TARGETS.ADMIN &&
        !enabled &&
        actor.id === before.id
      ) {
        throw this.adminAccessMutationService.roleError(
          RolesErrorCode.SELF_ADMIN_REVOKE_FORBIDDEN,
        );
      }

      const current =
        target === AUTHORITY_TARGETS.STAFF
          ? before.hasStaffAccess
          : before.hasAdminAccess;
      if (current === enabled || (enabled && before.memberKind === null)) {
        throw this.adminAccessMutationService.staleAccessError(before);
      }
      if (
        target === AUTHORITY_TARGETS.STAFF &&
        enabled &&
        (before.memberKind !== 'STAFF' ||
          !before.isProfileComplete ||
          before.pendingRequest !== null)
      ) {
        throw this.adminAccessMutationService.roleError(
          RolesErrorCode.PENDING_REQUEST_DECISION_REQUIRED,
        );
      }
      const transition = this.resolveIndependentAuthorityTransition(
        before,
        target,
        enabled,
      );
      const approval = await store.updateAuthority(userId, {
        ...transition,
        actorId: actor.id,
      });
      if (revokesStaffAccess(before, transition)) {
        await store.insertRevokedRequest({
          userId: before.id,
          actorId: actor.id,
          decidedAt: new Date(),
        });
      }
      await this.userHistory.record(
        this.createIndependentAuthorityAudit({
          actorGithubId,
          actor,
          before,
          after: transition,
          command,
        }),
        store.userHistoryWriter,
      );
      return {
        id: before.id,
        approvalStatus: revokesStaffAccess(before, transition)
          ? 'REVOKED'
          : approval.approvalStatus,
        approvalRequestId: approval.approvalRequestId,
        role: transition.role,
        memberKind: transition.memberKind,
        hasStaffAccess: transition.hasStaffAccess,
        hasAdminAccess: transition.hasAdminAccess,
      };
    });
  }

  createIndependentAuthorityAudit(input: {
    readonly actorGithubId: bigint;
    readonly actor: AdminAccessActor;
    readonly before: IndependentAuthorityUserRecord;
    readonly after: IndependentAuthorityTransition;
    readonly command: IndependentAuthorityCommand;
  }): IndependentAuthorityAuditRecordInput {
    const { actor, actorGithubId, before: target, after, command } = input;
    const action: IndependentAuthorityAuditAction = command.command;

    return {
      actorGithubId,
      action,
      targetType: 'USER',
      targetId: target.id,
      metadata:
        this.historyMetadataService.createIndependentAuthorityAuditMetadata({
          command: command.command,
          actor: personSnapshot(actor),
          target: personSnapshot(target),
          before: authorityState(target, target.accountStatus),
          after: authorityState(after, target.accountStatus),
        }),
    };
  }

  resolveIndependentAuthorityTransition(
    before: IndependentAuthorityState,
    target: AuthorityTarget,
    enabled: boolean,
  ): IndependentAuthorityTransition {
    const hasStaffAccess =
      target === AUTHORITY_TARGETS.STAFF ? enabled : before.hasStaffAccess;
    const hasAdminAccess =
      target === AUTHORITY_TARGETS.ADMIN ? enabled : before.hasAdminAccess;
    return {
      memberKind: before.memberKind,
      selectedMemberKind: before.memberKind ?? before.selectedMemberKind,
      hasStaffAccess,
      hasAdminAccess,
      role: this.userProfileService.authorityLabel({
        memberKind: before.memberKind,
        hasStaffAccess,
        hasAdminAccess,
      }),
    };
  }

  private async requireTarget(
    store: IndependentAuthorityTransactionStore,
    userId: string,
  ): Promise<
    NonNullable<
      Awaited<
        ReturnType<IndependentAuthorityTransactionStore['findUserForUpdate']>
      >
    >
  > {
    const target = await store.findUserForUpdate(userId);
    if (!target) {
      throw this.adminAccessMutationService.roleError(
        RolesErrorCode.USER_NOT_FOUND,
      );
    }
    return target;
  }
}

function revokesStaffAccess(
  before: IndependentAuthorityUserRecord,
  transition: IndependentAuthorityTransition,
): boolean {
  return before.hasStaffAccess && !transition.hasStaffAccess;
}
