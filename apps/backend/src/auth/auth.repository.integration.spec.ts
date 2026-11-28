import {
  requestHistory,
  writeApprovalFixture,
} from '../users/user-history.integration-fixture';
import { assertIsolatedIntegrationDatabase } from '../../test/integration-database.guard';
import { PrismaService } from '../platform/prisma.service';
import { canonicalUserCreate } from '../users/canonical-user-fixture';
import { AuthRepository } from './auth.repository';

assertIsolatedIntegrationDatabase({
  databaseUrl: process.env.DATABASE_URL,
  runnerSentinel: process.env.OSS_HUB_INTEGRATION_RUNNER,
});
const prisma = new PrismaService();
const repository = new AuthRepository(prisma);
const githubId = 9600000000009001n;
const pendingStaffGithubId = 9600000000009003n;
const revokedStaffGithubId = 9600000000009004n;
const rejectedStaffGithubId = 9600000000009005n;
const reapprovedStaffGithubId = 9600000000009006n;
const profile = {
  githubId,
  login: 'synthetic-oauth-user',
  name: 'GitHub 합성 이름',
  avatarUrl: null,
  email: null,
};
function login(id: bigint) {
  return repository.refreshIdentity(
    { ...profile, githubId: id, login: `synthetic-oauth-${id}` },
    0,
  );
}
beforeAll(() => prisma.$connect());
afterAll(() => prisma.$disconnect());

it('refreshes GitHub identity without overwriting a profile name or notification email', async () => {
  const user = await prisma.user.create({
    data: {
      ...canonicalUserCreate({
        id: 'test:auth:student',
        githubId,
        nickname: 'synthetic-oauth-user',
        memberKind: 'STUDENT',
      }),
      notificationEmail: 'retained@example.com',
    },
  });
  const returning = await repository.refreshIdentity(
    {
      ...profile,
      login: 'synthetic-oauth-user-renamed',
      email: 'upstream@example.com',
    },
    user.sessionVersion,
  );
  expect(returning).toMatchObject({
    nickname: 'synthetic-oauth-user-renamed',
    name: user.name,
  });
  await expect(
    prisma.user.findUniqueOrThrow({
      where: { githubId },
      select: { notificationEmail: true },
    }),
  ).resolves.toMatchObject({ notificationEmail: 'retained@example.com' });
  await expect(
    repository.refreshIdentity(profile, user.sessionVersion + 1),
  ).resolves.toBeNull();
  await expect(
    prisma.userHistory.count({ where: { userId: user.id } }),
  ).resolves.toBe(0);
});

it.each([
  ['회수', revokedStaffGithubId, 'REVOKED'],
  ['반려', rejectedStaffGithubId, 'REJECTED'],
  ['대기', pendingStaffGithubId, 'PENDING'],
] as const)(
  '%s 계정은 로그인으로 다시 승인되거나 요청이 바뀌지 않는다',
  async (_, id, status) => {
    const user = await prisma.user.create({
      data: canonicalUserCreate({
        id: `test:auth:preserve:${status}`,
        githubId: id,
        nickname: `synthetic-${status}`,
        memberKind: 'STAFF',
      }),
    });
    const request = await writeApprovalFixture(prisma, {
      userId: user.id,
      status,
    });
    const before = await requestHistory(prisma, user.id);
    const result = await login(id);
    expect(result).toMatchObject({
      memberKind: 'STAFF',
      approvalStatus: status,
      hasAdminAccess: false,
    });
    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { approvalStatus: true, approvalRequestId: true },
    });
    expect(stored).toMatchObject({
      approvalStatus: status,
      approvalRequestId: request.id,
    });
    await expect(requestHistory(prisma, user.id)).resolves.toEqual(before);
  },
);

it('회수 뒤 다시 승인된 계정은 로그인해도 확정된 승인과 이전 이력을 보존한다', async () => {
  const user = await prisma.user.create({
    data: canonicalUserCreate({
      id: 'test:auth:reapproved',
      githubId: reapprovedStaffGithubId,
      nickname: 'synthetic-reapproved',
      memberKind: 'STAFF',
      hasStaffAccess: true,
    }),
  });
  await writeApprovalFixture(prisma, {
    userId: user.id,
    status: 'REVOKED',
    createdAt: new Date('2026-02-01T00:00:00Z'),
  });
  const approved = await writeApprovalFixture(prisma, {
    userId: user.id,
    status: 'APPROVED',
    createdAt: new Date('2026-02-02T00:00:00Z'),
  });
  const before = await requestHistory(prisma, user.id);
  const result = await login(reapprovedStaffGithubId);
  expect(result?.approvalStatus).toBe('APPROVED');
  await expect(
    prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { approvalStatus: true, approvalRequestId: true },
    }),
  ).resolves.toMatchObject({
    approvalStatus: 'APPROVED',
    approvalRequestId: approved.id,
  });
  await expect(requestHistory(prisma, user.id)).resolves.toEqual(before);
  expect(before).toHaveLength(2);
});
