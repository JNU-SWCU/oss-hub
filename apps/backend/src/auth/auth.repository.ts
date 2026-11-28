import type { ApprovalStatus } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import {
  type LoginHistory as PrismaLoginHistory,
  type Prisma,
} from '@prisma/client';
import { PrismaService } from '../platform/prisma.service';
import { USER_AUTHORITY_SELECT } from '../platform/user-profile-read.config';
import { LOGIN_HISTORY_PROVIDER } from '../platform/auth.config';
import type {
  LoginHistory,
  LoginHistoryEvent,
  LoginHistoryPage,
  AuthUser,
  GithubProfile,
} from './http-auth.types';

@Injectable()
export class LoginHistoryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, event: LoginHistoryEvent): Promise<void> {
    await this.prisma.loginHistory.create({
      data: {
        userId,
        event,
        provider: LOGIN_HISTORY_PROVIDER,
        success: true,
      },
    });
  }

  async findPage(
    userId: string,
    page: number,
    size: number,
  ): Promise<LoginHistoryPage> {
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.loginHistory.findMany({
        where: { userId },
        orderBy: { loginAt: 'desc' },
        skip: (page - 1) * size,
        take: size,
      }),
      this.prisma.loginHistory.count({ where: { userId } }),
    ]);
    return {
      items: rows.map((row) => this.toDomain(row)),
      page,
      size,
      total,
    };
  }

  private toDomain(row: PrismaLoginHistory): LoginHistory {
    return {
      id: row.id,
      event: row.event,
      provider: LOGIN_HISTORY_PROVIDER,
      success: row.success,
      loginAt: row.loginAt,
    };
  }
}

const AUTH_USER_SELECT = {
  id: true,
  githubId: true,
  nickname: true,
  avatarUrl: true,
  accountStatus: true,
  sessionVersion: true,
  ...USER_AUTHORITY_SELECT,
} as const satisfies Prisma.UserSelect;
type AuthUserRow = Prisma.UserGetPayload<{ select: typeof AUTH_USER_SELECT }>;

@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByGithubId(githubId: bigint): Promise<AuthUserRecord | null> {
    const user = await this.prisma.user.findUnique({
      where: { githubId },
      select: AUTH_USER_SELECT,
    });
    return user ? toDomain(user) : null;
  }

  async incrementSessionVersion(githubId: bigint): Promise<void> {
    await this.prisma.user.update({
      where: { githubId },
      data: { sessionVersion: { increment: 1 } },
      select: { id: true },
    });
  }

  async refreshIdentity(
    profile: GithubProfile,
    sessionVersion: number,
  ): Promise<AuthUserRecord | null> {
    const where = {
      githubId: profile.githubId,
      accountStatus: 'ACTIVE',
      sessionVersion,
    } as const;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where,
        data: { nickname: profile.login, avatarUrl: profile.avatarUrl },
      });
      if (updated.count === 0) return null;
      if (profile.email !== null) {
        await tx.user.updateMany({
          where: { ...where, notificationEmail: null },
          data: { notificationEmail: profile.email },
        });
      }
      const user = await tx.user.findUniqueOrThrow({
        where: { githubId: profile.githubId },
        select: AUTH_USER_SELECT,
      });
      return toDomain(user);
    });
  }
}

export type AuthUserRecord = Omit<
  AuthUser,
  'isProfileComplete' | 'hasStaffAccess'
> & {
  readonly studentId: string | null;
  readonly department: string | null;
  readonly profileCreatedAt: Date | null;
  readonly approvalStatus: ApprovalStatus;
};
function toDomain(user: AuthUserRow): AuthUserRecord {
  return {
    id: user.id,
    githubId: user.githubId,
    nickname: user.nickname,
    name: user.name,
    avatarUrl: user.avatarUrl,
    accountStatus: user.accountStatus,
    sessionVersion: user.sessionVersion,
    memberKind: user.type,
    approvalStatus: user.approvalStatus,
    hasAdminAccess: user.admin !== null,
    studentId: user.studentId,
    department: user.department,
    profileCreatedAt: user.profileCreatedAt,
  };
}
