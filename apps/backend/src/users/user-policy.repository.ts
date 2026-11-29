import { Injectable } from '@nestjs/common';
import { Prisma, type AccountStatus, type UserPolicy } from '@prisma/client';
import { PrismaService } from '../platform/prisma.service';
export interface ConsentUser {
  readonly id: string;
  readonly accountStatus: AccountStatus;
}

export interface ConsentRecord {
  readonly policyVersion: string;
  readonly consentedAt: Date;
}

@Injectable()
export class UserPolicyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findUserByGithubId(githubId: bigint): Promise<ConsentUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { githubId },
      select: { id: true, accountStatus: true },
    });
    return user ? { id: user.id, accountStatus: user.accountStatus } : null;
  }

  async findConsent(
    userId: string,
    policyVersion: string,
  ): Promise<ConsentRecord | null> {
    const consent = await this.prisma.userPolicy.findUnique({
      where: { userId_policyVersion: { userId, policyVersion } },
    });
    return consent ? this.toDomain(consent) : null;
  }

  async createConsent(
    userId: string,
    policyVersion: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<ConsentRecord> {
    if (transaction) {
      await transaction.userPolicy.createMany({
        data: { userId, policyVersion },
        skipDuplicates: true,
      });
      return this.toDomain(
        await transaction.userPolicy.findUniqueOrThrow({
          where: { userId_policyVersion: { userId, policyVersion } },
          select: { policyVersion: true, consentedAt: true },
        }),
      );
    }
    try {
      const created = await this.prisma.userPolicy.create({
        data: { userId, policyVersion },
      });
      return this.toDomain(created);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.findConsent(userId, policyVersion);
        if (existing) {
          return existing;
        }
      }
      throw error;
    }
  }

  private toDomain(
    consent: Pick<UserPolicy, 'policyVersion' | 'consentedAt'>,
  ): ConsentRecord {
    return {
      policyVersion: consent.policyVersion,
      consentedAt: consent.consentedAt,
    };
  }
}
