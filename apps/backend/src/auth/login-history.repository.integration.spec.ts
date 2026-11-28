import { TEST_READ_LIMIT } from '../../test/test-read-limit.config';
import { PrismaService } from '../platform/prisma.service';
import { assertIsolatedIntegrationDatabase } from '../../test/integration-database.guard';
import { LOGIN_HISTORY_EVENTS } from '../platform/auth.config';
import { LoginHistoryRepository } from './auth.repository';
import { canonicalUserCreate } from '../users/canonical-user-fixture';
assertIsolatedIntegrationDatabase({
  databaseUrl: process.env.DATABASE_URL,
  runnerSentinel: process.env.OSS_HUB_INTEGRATION_RUNNER,
});
const DATABASE_CONNECTION_TIMEOUT_MS = 60000;
describe('LoginHistoryRepository integration', () => {
  const prisma = new PrismaService();
  const repository = new LoginHistoryRepository(prisma);
  let firstUserId: string;
  let secondUserId: string;
  let fixture = 0;
  beforeAll(() => prisma.$connect(), DATABASE_CONNECTION_TIMEOUT_MS);
  beforeEach(async () => {
    const index = ++fixture;
    const [firstUser, secondUser] = await Promise.all([
      prisma.user.create({
        data: canonicalUserCreate({
          id: `test:login-history:${index}:first`,
          githubId: 9000000000000150n + 2n * BigInt(index),
          nickname: 'synthetic-history-one',
        }),
        select: { id: true },
      }),
      prisma.user.create({
        data: canonicalUserCreate({
          id: `test:login-history:${index}:second`,
          githubId: 9000000000000151n + 2n * BigInt(index),
          nickname: 'synthetic-history-two',
        }),
        select: { id: true },
      }),
    ]);
    firstUserId = firstUser.id;
    secondUserId = secondUser.id;
  }, DATABASE_CONNECTION_TIMEOUT_MS);
  afterAll(async () => {
    await prisma.$disconnect();
  });
  it('로그인과 로그아웃을 provider 고정값으로 저장한다', async () => {
    await repository.create(firstUserId, LOGIN_HISTORY_EVENTS.LOGIN);
    await repository.create(firstUserId, LOGIN_HISTORY_EVENTS.LOGOUT);
    const rows = await prisma.loginHistory.findMany({
      take: TEST_READ_LIMIT,
      where: { userId: firstUserId },
      select: { event: true, provider: true, success: true },
    });
    expect(rows).toHaveLength(2);
    expect(
      rows.map(({ event, provider, success }) => ({
        event,
        provider,
        success,
      })),
    ).toEqual(
      expect.arrayContaining([
        {
          event: LOGIN_HISTORY_EVENTS.LOGIN,
          provider: 'github',
          success: true,
        },
        {
          event: LOGIN_HISTORY_EVENTS.LOGOUT,
          provider: 'github',
          success: true,
        },
      ]),
    );
  });
  it('요청한 사용자 이력만 최신순으로 페이지 조회한다', async () => {
    await prisma.loginHistory.createMany({
      data: [
        {
          userId: firstUserId,
          event: LOGIN_HISTORY_EVENTS.LOGIN,
          success: true,
          loginAt: new Date('2026-07-21T00:00:00.000Z'),
        },
        {
          userId: firstUserId,
          event: LOGIN_HISTORY_EVENTS.LOGOUT,
          success: true,
          loginAt: new Date('2026-07-21T00:01:00.000Z'),
        },
        {
          userId: secondUserId,
          event: LOGIN_HISTORY_EVENTS.LOGIN,
          success: true,
          loginAt: new Date('2026-07-21T00:02:00.000Z'),
        },
      ],
    });
    const result = await repository.findPage(firstUserId, 2, 1);
    expect(result.total).toBe(2);
    expect(result.page).toBe(2);
    expect(result.size).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.event).toBe(LOGIN_HISTORY_EVENTS.LOGIN);
  });
});
