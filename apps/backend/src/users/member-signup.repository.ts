import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../platform/prisma.service';
import type { SignupContext } from '../platform/signup-token.types';
import type { SignupProfile } from './member-signup.types';
import { UserPolicyRepository } from './user-policy.repository';
import { UserTransitionRepository } from './user-transition.repository';

@Injectable()
export class MemberSignupRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: UserPolicyRepository,
    private readonly transitions: UserTransitionRepository,
  ) {}

  async register(
    context: SignupContext,
    profile: SignupProfile,
    policyVersion: string,
  ) {
    const githubId = BigInt(context.githubId);
    const reentry = context.mode === 'REENTRY';
    const { memberKind, ...fields } = profile;
    const approvalStatus = memberKind === 'STAFF' ? 'PENDING' : 'NOT_REQUIRED';
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const data = {
          ...fields,
          type: memberKind,
          approvalStatus,
          accountStatus: 'ACTIVE',
          nickname: context.login,
          avatarUrl: context.avatarUrl,
          profileCreatedAt: now,
          profileUpdatedAt: now,
        } as const;
        const select = { id: true, sessionVersion: true } as const;
        let user: { id: string; sessionVersion: number };
        if (reentry) {
          const [current] = await tx.$queryRaw<
            {
              notificationEmail: string | null;
              accountStatus: string;
              type: string | null;
              sessionVersion: number;
            }[]
          >`
            SELECT "notificationEmail", "accountStatus", type, "sessionVersion"
            FROM "User" WHERE id = ${context.uid} AND "githubId" = ${githubId} LIMIT 1 FOR UPDATE
          `;
          if (current?.accountStatus === 'ACTIVE')
            return { kind: 'ALREADY_MEMBER' } as const;
          if (
            current?.accountStatus !== 'DEACTIVATED' ||
            current.type !== null ||
            current.sessionVersion !== context.sv
          ) {
            return { kind: 'SIGNUP_CONTEXT_CHANGED' } as const;
          }
          user = await tx.user.update({
            where: { id: context.uid },
            select,
            data: {
              ...data,
              sessionVersion: { increment: 1 },
              notificationEmail: current.notificationEmail ?? context.email,
            },
          });
        } else {
          user = await tx.user.create({
            data: { ...data, githubId, notificationEmail: context.email },
            select,
          });
        }
        await this.policies.createConsent(user.id, policyVersion, tx);
        await tx.userHistory.create({
          data: {
            id: 'user:' + randomUUID(),
            userId: user.id,
            actorId: user.id,
            event: 'SIGNED_UP',
            source: 'APPLICATION',
            occurredAt: now,
            data: {
              schemaVersion: 1,
              recordKind: 'SIGNUP',
              policyVersion,
              reentry,
            },
          },
        });
        if (memberKind === 'STAFF')
          await this.transitions.requestStaffAccess(tx, user.id);
        return {
          kind: 'registered',
          userId: user.id,
          githubId,
          sessionVersion: user.sessionVersion,
          memberKind,
          approvalStatus,
        } as const;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const meta = error.meta as
          | {
              driverAdapterError?: {
                cause?: { constraint?: { index?: string } };
              };
            }
          | undefined;
        switch (meta?.driverAdapterError?.cause?.constraint?.index) {
          case 'User_githubId_key':
            return { kind: 'ALREADY_MEMBER' } as const;
          case 'User_studentId_key':
            return { kind: 'STUDENT_ID_TAKEN' } as const;
        }
      }
      throw error;
    }
  }
}
