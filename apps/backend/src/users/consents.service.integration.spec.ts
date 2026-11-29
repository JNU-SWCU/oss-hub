import { RequiredConsentService } from './required-consent.service';
import { TEST_READ_LIMIT } from '../../test/test-read-limit.config';
import { UserPolicyRepository } from './user-policy.repository';
import { assertIsolatedIntegrationDatabase } from '../../test/integration-database.guard';
import { canonicalUserCreate } from './canonical-user-fixture';
import { PrismaService } from '../platform/prisma.service';
import { ConsentsService, CURRENT_CONSENT_POLICY } from './consents.service';
assertIsolatedIntegrationDatabase({
  databaseUrl: process.env.DATABASE_URL,
  runnerSentinel: process.env.OSS_HUB_INTEGRATION_RUNNER,
});
const DATABASE_CONNECTION_TIMEOUT_MS = 60000;
const PAST_POLICY_VERSION = '2025-12';
const allRequiredKeys = CURRENT_CONSENT_POLICY.requiredItems.map(
  (item) => item.key,
);
describe('ConsentsService integration', () => {
  const prisma = new PrismaService();
  const service = new ConsentsService(
    new UserPolicyRepository(prisma),
    new RequiredConsentService(),
  );
  let sequence = 0;
  let consentRequiredUserId: string;
  let consentRequiredGithubId: bigint;
  beforeAll(async () => {
    await prisma.$connect();
  }, DATABASE_CONNECTION_TIMEOUT_MS);
  beforeEach(async () => {
    sequence += 1;
    consentRequiredUserId = `test:consent:${sequence}`;
    consentRequiredGithubId = 9099000000n + BigInt(sequence);
    await prisma.user.create({
      data: canonicalUserCreate({
        id: consentRequiredUserId,
        githubId: consentRequiredGithubId,
        nickname: `synthetic-consent-${sequence}`,
      }),
    });
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  it('consent-required 사용자는 현행 정책에 미동의 상태로 조회된다', async () => {
    const status = await service.getCurrent(consentRequiredGithubId);
    expect(status.consented).toBe(false);
    expect(status.policy.policyVersion).toBe(
      CURRENT_CONSENT_POLICY.policyVersion,
    );
  });
  it('동의 후 현행 policyVersion 레코드가 정확히 한 건 생성된다', async () => {
    const grant = await service.accept(consentRequiredGithubId, {
      policyVersion: CURRENT_CONSENT_POLICY.policyVersion,
      acceptedItems: allRequiredKeys,
    });
    const rows = await prisma.userPolicy.findMany({
      take: TEST_READ_LIMIT,
      where: { userId: consentRequiredUserId },
    });
    expect(grant.policyVersion).toBe(CURRENT_CONSENT_POLICY.policyVersion);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.policyVersion).toBe(CURRENT_CONSENT_POLICY.policyVersion);
    const status = await service.getCurrent(consentRequiredGithubId);
    expect(status.consented).toBe(true);
  });
  it('같은 요청을 반복해도 중복 레코드 없이 같은 동의로 수렴한다', async () => {
    const first = await service.accept(consentRequiredGithubId, {
      policyVersion: CURRENT_CONSENT_POLICY.policyVersion,
      acceptedItems: allRequiredKeys,
    });
    const second = await service.accept(consentRequiredGithubId, {
      policyVersion: CURRENT_CONSENT_POLICY.policyVersion,
      acceptedItems: allRequiredKeys,
    });
    const count = await prisma.userPolicy.count({
      where: { userId: consentRequiredUserId },
    });
    expect(count).toBe(1);
    expect(second.consentedAt).toEqual(first.consentedAt);
  });
  it('issue-99 concurrent consent convergence', async () => {
    await prisma.userPolicy.create({
      data: {
        userId: consentRequiredUserId,
        policyVersion: PAST_POLICY_VERSION,
      },
    });
    const startResolvers: Array<() => void> = [];
    const accepts = Array.from({ length: 12 }, () =>
      new Promise<void>((resolve) => {
        startResolvers.push(resolve);
      }).then(() =>
        service.accept(consentRequiredGithubId, {
          policyVersion: CURRENT_CONSENT_POLICY.policyVersion,
          acceptedItems: allRequiredKeys,
        }),
      ),
    );
    expect(startResolvers).toHaveLength(12);
    for (const release of startResolvers) {
      release();
    }
    const grants = await Promise.all(accepts);
    const rows = await prisma.userPolicy.findMany({
      take: TEST_READ_LIMIT,
      where: { userId: consentRequiredUserId },
      orderBy: { policyVersion: 'asc' },
    });
    const currentRows = rows.filter(
      (row) => row.policyVersion === CURRENT_CONSENT_POLICY.policyVersion,
    );
    expect(grants).toHaveLength(12);
    expect(currentRows).toHaveLength(1);
    expect(
      new Set(grants.map((grant) => grant.consentedAt.getTime())).size,
    ).toBe(1);
    expect(grants[0]?.consentedAt).toEqual(currentRows[0]?.consentedAt);
    expect(rows.map((row) => row.policyVersion)).toEqual([
      PAST_POLICY_VERSION,
      CURRENT_CONSENT_POLICY.policyVersion,
    ]);
  });
  it('현행 버전에 이미 동의한 가입 사용자는 consented=true다', async () => {
    await prisma.userPolicy.create({
      data: {
        userId: consentRequiredUserId,
        policyVersion: CURRENT_CONSENT_POLICY.policyVersion,
      },
    });
    const status = await service.getCurrent(consentRequiredGithubId);
    expect(status.consented).toBe(true);
  });
  it('과거 버전만 동의한 사용자는 미동의로 보이고, 새 버전 동의가 과거 행을 지우지 않는다', async () => {
    await prisma.userPolicy.create({
      data: {
        userId: consentRequiredUserId,
        policyVersion: PAST_POLICY_VERSION,
      },
    });
    const before = await service.getCurrent(consentRequiredGithubId);
    expect(before.consented).toBe(false);
    await service.accept(consentRequiredGithubId, {
      policyVersion: CURRENT_CONSENT_POLICY.policyVersion,
      acceptedItems: allRequiredKeys,
    });
    const versions = await prisma.userPolicy.findMany({
      take: TEST_READ_LIMIT,
      where: { userId: consentRequiredUserId },
      select: { policyVersion: true },
      orderBy: { policyVersion: 'asc' },
    });
    expect(versions.map((row) => row.policyVersion)).toEqual([
      PAST_POLICY_VERSION,
      CURRENT_CONSENT_POLICY.policyVersion,
    ]);
  });
  it.each(['2026-08-11', '2026-10-19'])(
    '%s 동의자는 재동의 없이 계속 이용하고 기존 행은 보존된다',
    async (previousVersion) => {
      const existingConsent = await prisma.userPolicy.create({
        data: {
          userId: consentRequiredUserId,
          policyVersion: previousVersion,
          consentedAt: new Date('2026-08-12T00:00:00.000Z'),
        },
      });
      const status = await service.getCurrent(consentRequiredGithubId);
      expect(status.consented).toBe(true);
      expect(status.acceptedPolicyVersion).toBe(previousVersion);
      await expect(
        service.requireCurrent(consentRequiredGithubId),
      ).resolves.toBeUndefined();
      const rows = await prisma.userPolicy.findMany({
        take: TEST_READ_LIMIT,
        where: { userId: consentRequiredUserId },
      });
      expect(rows).toEqual([existingConsent]);
    },
  );
});
