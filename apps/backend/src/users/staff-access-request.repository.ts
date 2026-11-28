import type { ApprovalStatus } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import { Prisma, type AccountStatus } from '@prisma/client';
import type {
  MemberKind,
  StaffAccessRequestStatus,
} from './user-contract.config';
import { PrismaService } from '../platform/prisma.service';
import { USER_APPROVAL_SELECT } from './user-history.config';
import type { RequestSnapshot } from './user-history.types';
import { UserTransitionRepository } from './user-transition.repository';

export type MemberUser = {
  readonly approvalStatus: ApprovalStatus;
  readonly id: string;
  readonly memberKind: MemberKind | null;
  readonly accountStatus: AccountStatus;
};

export type StaffAccessRequestRecord = {
  readonly id: string;
  readonly userId: string;
  readonly status: StaffAccessRequestStatus;
  readonly rejectionReason: string | null;
  readonly decidedAt: Date | null;
  readonly createdAt: Date;
};

export interface StaffAccessRequestTransactionStore {
  findUserByGithubId(githubId: bigint): Promise<MemberUser | null>;
  findLatestRequest(userId: string): Promise<StaffAccessRequestRecord | null>;
  createPendingRequest(userId: string): Promise<StaffAccessRequestRecord>;
}

const MEMBER_USER_SELECT = {
  id: true,
  accountStatus: true,
  type: true,
  approvalStatus: true,
} as const satisfies Prisma.UserSelect;
type MemberUserRow = Prisma.UserGetPayload<{
  select: typeof MEMBER_USER_SELECT;
}>;

@Injectable()
export class StaffAccessRequestRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transitions: UserTransitionRepository,
  ) {}
  withTransaction<T>(
    operation: (store: StaffAccessRequestTransactionStore) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction((transaction) =>
      operation({
        findUserByGithubId: async (githubId) => {
          await transaction.$queryRaw(
            Prisma.sql`SELECT "id" FROM "User" WHERE "githubId" = ${githubId} LIMIT 1 FOR UPDATE`,
          );
          const user = await transaction.user.findUnique({
            where: { githubId },
            select: MEMBER_USER_SELECT,
          });
          return user ? toMemberUser(user) : null;
        },
        findLatestRequest: (userId) =>
          this.findLatestRequestIn(transaction, userId),
        createPendingRequest: async (userId) =>
          toStaffAccessRequest(
            await this.transitions.requestStaffAccess(transaction, userId),
          ),
      }),
    );
  }
  async findUserByGithubId(githubId: bigint): Promise<MemberUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { githubId },
      select: MEMBER_USER_SELECT,
    });
    return user ? toMemberUser(user) : null;
  }
  findLatestRequest(userId: string): Promise<StaffAccessRequestRecord | null> {
    return this.findLatestRequestIn(this.prisma, userId);
  }
  private async findLatestRequestIn(
    transaction: Prisma.TransactionClient,
    userId: string,
  ): Promise<StaffAccessRequestRecord | null> {
    const user = await transaction.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, ...USER_APPROVAL_SELECT },
    });
    const request = this.transitions.requestSnapshot(user);
    return request ? toStaffAccessRequest(request) : null;
  }
}
function toMemberUser(user: MemberUserRow): MemberUser {
  return {
    id: user.id,
    memberKind: user.type,
    approvalStatus: user.approvalStatus,
    accountStatus: user.accountStatus,
  };
}
function toStaffAccessRequest(
  request: RequestSnapshot,
): StaffAccessRequestRecord {
  return {
    ...request,
    createdAt: new Date(request.createdAt),
    decidedAt: request.decidedAt === null ? null : new Date(request.decidedAt),
  };
}
