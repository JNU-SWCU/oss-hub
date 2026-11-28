import {
  requestHistory,
  writeApprovalFixture,
} from './user-history.integration-fixture';
import { flatProfileFixture } from './canonical-user-fixture';
import { UserTransitionRepository } from './user-transition.repository';
import {
  DepartmentType,
  MemberKind,
  StaffAccessRequestStatus,
} from './user-contract.config';
import { assertIsolatedIntegrationDatabase } from '../../test/integration-database.guard';
import type { ConsentsService } from './consents.service';
import { PrismaService } from '../platform/prisma.service';
import { StaffAccessRequestRepository } from './staff-access-request.repository';
import { StaffAccessRequestService } from './staff-access-request.service';
assertIsolatedIntegrationDatabase({
  databaseUrl: process.env.DATABASE_URL,
  runnerSentinel: process.env.OSS_HUB_INTEGRATION_RUNNER,
});
const DATABASE_CONNECTION_TIMEOUT_MS = 60000;
const TEST_PREFIX = 'test:169:';
const STAFF_PROFILE = {
  name: '합성 교직원',
  studentId: null,
  department: '인공지능학부',
  memberKind: MemberKind.STAFF,
  departmentType: DepartmentType.PROGRAM_OFFICE,
} as const;
describe('StaffAccessRequestRepository integration', () => {
  const prisma = new PrismaService();
  const repository = new StaffAccessRequestRepository(
    prisma,
    new UserTransitionRepository(),
  );
  const consentsService: Pick<ConsentsService, 'requireCurrent'> = {
    requireCurrent: jest.fn().mockResolvedValue(undefined),
  };
  const service = new StaffAccessRequestService(repository, consentsService);
  beforeAll(async () => {
    await prisma.$connect();
  }, DATABASE_CONNECTION_TIMEOUT_MS);
  afterAll(async () => {
    await prisma.$disconnect();
  });
  describe('회수된 사용자의 재요청 (#184)', () => {
    const REVOKED_AT = new Date('2026-02-02T00:00:00.000Z');
    const APPROVED_AT = new Date('2026-02-01T00:00:00.000Z');
    async function createRevokedStaff(key: string, githubId: bigint) {
      const user = await prisma.user.create({
        data: {
          id: `${TEST_PREFIX}${key}`,
          githubId,
          nickname: `synthetic-184-${key}`,
          ...flatProfileFixture(STAFF_PROFILE),
          type: MemberKind.STAFF,
          approvalStatus: 'PENDING',
        },
      });
      await writeApprovalFixture(prisma, {
        userId: user.id,
        status: StaffAccessRequestStatus.APPROVED,
        createdAt: APPROVED_AT,
        decidedAt: APPROVED_AT,
      });
      await writeApprovalFixture(prisma, {
        userId: user.id,
        status: StaffAccessRequestStatus.REVOKED,
        createdAt: REVOKED_AT,
        decidedAt: REVOKED_AT,
      });
      return user;
    }
    it('교직원을 재요청하면 새 PENDING 행이 생기고 승인 이력은 남는다', async () => {
      const user = await createRevokedStaff('revoked-retry', 9184000003n);
      const result = await service.retryStaffRequest(user.githubId);
      const [stored, requests] = await Promise.all([
        prisma.user.findUniqueOrThrow({
          include: { admin: true },
          where: { id: user.id },
        }),
        requestHistory(prisma, user.id),
      ]);
      expect(result.status).toBe(StaffAccessRequestStatus.PENDING);
      expect(result.status).not.toMatch(/APPROVED|REVOKED/);
      expect(requests).toHaveLength(3);
      expect(requests[0]?.status).toBe(StaffAccessRequestStatus.APPROVED);
      expect(requests[1]?.status).toBe(StaffAccessRequestStatus.REVOKED);
      expect(requests[2]?.status).toBe(StaffAccessRequestStatus.PENDING);
      expect(
        stored.type === 'STAFF' &&
          stored.approvalStatus === 'APPROVED' &&
          stored.profileCreatedAt !== null,
      ).toBe(false);
      expect(stored.admin !== null).toBe(false);
      expect(stored.type).toBe('STAFF');
    });
    it('동시 재요청 2건은 한 PENDING으로 수렴한다', async () => {
      const user = await createRevokedStaff('revoked-race', 9184000004n);
      const results = await Promise.allSettled([
        service.retryStaffRequest(user.githubId),
        service.retryStaffRequest(user.githubId),
      ]);
      const pendingCount = await requestHistory(prisma, user.id)
        .then((rows) =>
          rows.filter((row) => row.status === StaffAccessRequestStatus.PENDING),
        )
        .then((rows) => rows.length);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(pendingCount).toBe(1);
    });
  });
});
