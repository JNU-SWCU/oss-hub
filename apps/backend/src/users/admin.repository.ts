import { READ_CAP } from '../platform/bounded-read.config';
import { BoundedReadRepository } from '../platform/bounded-read.repository';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../platform/prisma.service';
import { AdminBootstrapSignupRequiredError } from './admin-bootstrap-signup-required.error';
import { DomainException } from '../platform/error-code.error';
import { ROLES_ERROR_CODES, RolesErrorCode } from './roles-error-code.error';

const boundedReads = new BoundedReadRepository();

@Injectable()
export class AdminRepository {
  constructor(private readonly prisma: PrismaService) {}

  async lockActiveRows(transaction: Prisma.TransactionClient): Promise<number> {
    await boundedReads.readCapped(READ_CAP.admins, 'Admin lock', (take) =>
      transaction.$queryRaw<{ readonly id: string }[]>(Prisma.sql`
      SELECT u."id" FROM "User" u
      INNER JOIN "Admin" a ON a."userId" = u."id"
      ORDER BY u."id" LIMIT ${take} FOR UPDATE OF u, a
    `),
    );
    return transaction.admin.count({
      where: { user: { accountStatus: 'ACTIVE' } },
    });
  }

  async setAuthority(
    transaction: Prisma.TransactionClient,
    input: {
      readonly userId: string;
      readonly actorId: string;
      readonly enabled: boolean;
    },
  ): Promise<void> {
    if (input.enabled) {
      const user = await transaction.user.findUniqueOrThrow({
        where: { id: input.userId },
        select: { type: true },
      });
      if (user.type === null) {
        throw new DomainException(
          ROLES_ERROR_CODES[RolesErrorCode.ACCESS_STATE_MISMATCH],
        );
      }
      await transaction.admin.create({
        data: {
          userId: input.userId,
          grantedById: input.actorId,
          origin: 'ADMIN',
        },
      });
    } else {
      await transaction.admin.delete({ where: { userId: input.userId } });
    }
  }

  bootstrap(input: {
    readonly githubId: bigint;
    readonly operatorReceipt: string;
  }) {
    return this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw(
        Prisma.sql`LOCK TABLE "Admin" IN SHARE ROW EXCLUSIVE MODE`,
      );
      await transaction.$executeRaw(
        Prisma.sql`LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE`,
      );
      const [admins, history] = await Promise.all([
        transaction.admin.count(),
        transaction.adminHistory.count(),
      ]);
      if (admins !== 0 || history !== 0) {
        throw new Error(
          'Bootstrap requires no administrator or administrator history; use an authorized recovery procedure.',
        );
      }
      const user = await transaction.user.findUnique({
        where: { githubId: input.githubId },
        select: {
          id: true,
          accountStatus: true,
          type: true,
          profileCreatedAt: true,
        },
      });
      if (!user || user.type === null) {
        throw new AdminBootstrapSignupRequiredError();
      }
      if (user.accountStatus !== 'ACTIVE')
        throw new Error('Bootstrap requires an active account.');
      if (user.profileCreatedAt === null) {
        throw new AdminBootstrapSignupRequiredError();
      }
      const now = new Date();
      await transaction.admin.create({
        data: { userId: user.id, origin: 'BOOTSTRAP', grantedAt: now },
      });
      const historyId = `admin:${randomUUID()}`;
      await transaction.adminHistory.create({
        data: {
          id: historyId,
          userId: user.id,
          event: 'GRANTED',
          source: 'BOOTSTRAP',
          occurredAt: now,
          data: {
            schemaVersion: 1,
            recordKind: 'BOOTSTRAP',
            operatorReceipt: input.operatorReceipt,
          },
        },
      });
      return { userId: user.id, historyId, grantedAt: now.toISOString() };
    });
  }
}
