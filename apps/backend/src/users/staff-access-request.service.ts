import { MemberKind, StaffAccessRequestStatus } from './user-contract.config';
import { Inject, Injectable } from '@nestjs/common';
import { AccountStatus } from '@prisma/client';
import { AUTH_ERROR_CODES, AuthErrorCode } from '../auth/auth-error-code.error';
import { DomainException } from '../platform/error-code.error';
import { ConsentsService } from './consents.service';
import {
  StaffAccessRequestRepository,
  type StaffAccessRequestTransactionStore,
  type MemberUser,
  type StaffAccessRequestRecord,
} from './staff-access-request.repository';
import { ROLES_ERROR_CODES, RolesErrorCode } from './roles-error-code.error';

@Injectable()
export class StaffAccessRequestService {
  constructor(
    private readonly repository: StaffAccessRequestRepository,
    @Inject(ConsentsService)
    private readonly consentsService: Pick<ConsentsService, 'requireCurrent'>,
  ) {}

  async getMyRequest(
    githubId: bigint,
  ): Promise<StaffAccessRequestRecord | null> {
    const user = await this.repository.findUserByGithubId(githubId);
    if (!user || user.accountStatus !== AccountStatus.ACTIVE) {
      throw new DomainException(
        AUTH_ERROR_CODES[AuthErrorCode.UNAUTHENTICATED],
      );
    }
    return this.repository.findLatestRequest(user.id);
  }

  async retryStaffRequest(githubId: bigint): Promise<StaffAccessRequestRecord> {
    await this.consentsService.requireCurrent(githubId);

    return this.repository.withTransaction(async (store) => {
      const user = await this.requireUser(store, githubId);
      if (
        user.approvalStatus === 'APPROVED' ||
        user.memberKind !== MemberKind.STAFF
      ) {
        throw new DomainException(
          ROLES_ERROR_CODES[RolesErrorCode.ROLE_ALREADY_CONFIRMED],
        );
      }
      const latest = await store.findLatestRequest(user.id);
      if (!latest) {
        throw new DomainException(
          ROLES_ERROR_CODES[RolesErrorCode.INVALID_ROLE_SELECTION],
        );
      }
      switch (latest.status) {
        case StaffAccessRequestStatus.REJECTED:
        case StaffAccessRequestStatus.REVOKED:
          return store.createPendingRequest(user.id);
        case StaffAccessRequestStatus.PENDING:
          throw new DomainException(
            ROLES_ERROR_CODES[RolesErrorCode.ACTIVE_REQUEST_EXISTS],
          );
        case StaffAccessRequestStatus.APPROVED:
          throw new DomainException(
            ROLES_ERROR_CODES[RolesErrorCode.ROLE_ALREADY_CONFIRMED],
          );
      }
    });
  }

  private async requireUser(
    store: StaffAccessRequestTransactionStore,
    githubId: bigint,
  ): Promise<MemberUser> {
    const user = await store.findUserByGithubId(githubId);
    if (!user || user.accountStatus !== AccountStatus.ACTIVE) {
      throw new DomainException(
        AUTH_ERROR_CODES[AuthErrorCode.UNAUTHENTICATED],
      );
    }
    return user;
  }
}
