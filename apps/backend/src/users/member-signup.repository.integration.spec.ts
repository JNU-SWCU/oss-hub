import { assertIsolatedIntegrationDatabase } from '../../test/integration-database.guard';
import { PrismaService } from '../platform/prisma.service';
import type { SignupContext } from '../platform/signup-token.types';
import { MemberSignupRepository } from './member-signup.repository';
import type { SignupProfile } from './member-signup.types';
import { UserPolicyRepository } from './user-policy.repository';
import { UserTransitionRepository } from './user-transition.repository';
import { CURRENT_CONSENT_POLICY } from './consents.service';

assertIsolatedIntegrationDatabase({
  databaseUrl: process.env.DATABASE_URL,
  runnerSentinel: process.env.OSS_HUB_INTEGRATION_RUNNER,
});
const prisma = new PrismaService();
const policies = new UserPolicyRepository(prisma);
const transitions = new UserTransitionRepository();
const signup = new MemberSignupRepository(prisma, policies, transitions);
const version = CURRENT_CONSENT_POLICY.policyVersion;
const student: SignupProfile = {
  memberKind: 'STUDENT',
  name: '가입 학생',
  department: '가입 학과',
  departmentType: 'DEPARTMENT',
  studentId: '987601',
  staffNumber: null,
  phone: '00012345678',
};
const staff: SignupProfile = {
  memberKind: 'STAFF',
  name: '가입 교직원',
  department: '가입 기관',
  departmentType: 'PROGRAM_OFFICE',
  studentId: null,
  staffNumber: 'SYNTHETIC-STAFF',
};

function context(id: string): Extract<SignupContext, { mode: 'NEW' }> {
  return {
    mode: 'NEW',
    githubId: id,
    fid: 'abcdefghijklmnopqrstuA',
    exp: 600,
    login: `synthetic-${id}`,
    avatarUrl: null,
    email: 'upstream@example.test',
    name: 'GitHub name is not authoritative',
    accessToken: 'synthetic-token',
  };
}

beforeAll(() => prisma.$connect());
afterAll(() => prisma.$disconnect());

it('one concurrent request wins and a distinct GitHub ID colliding on studentId reports the right code', async () => {
  const claims = context('960000006001');
  const results = await Promise.all([
    signup.register(claims, student, version),
    signup.register(claims, student, version),
  ]);
  expect(results.map(({ kind }) => kind).sort()).toEqual([
    'ALREADY_MEMBER',
    'registered',
  ]);
  const user = await prisma.user.findUniqueOrThrow({
    where: { githubId: BigInt(claims.githubId) },
    select: {
      id: true,
      type: true,
      approvalStatus: true,
      name: true,
      notificationEmail: true,
    },
  });
  expect(user).toMatchObject({
    type: 'STUDENT',
    approvalStatus: 'NOT_REQUIRED',
    name: student.name,
    notificationEmail: claims.email,
  });
  await expect(
    prisma.userHistory.findMany({
      where: { userId: user.id },
      select: { event: true, data: true },
      take: 5,
    }),
  ).resolves.toEqual([
    expect.objectContaining({
      event: 'SIGNED_UP',
      data: {
        schemaVersion: 1,
        recordKind: 'SIGNUP',
        policyVersion: version,
        reentry: false,
      },
    }),
  ]);
  await expect(
    prisma.userPolicy.count({
      where: { userId: user.id, policyVersion: version },
    }),
  ).resolves.toBe(1);
  await expect(
    signup.register(context('960000006002'), student, version),
  ).resolves.toEqual({ kind: 'STUDENT_ID_TAKEN' });
  await expect(
    prisma.user.findUnique({
      where: { githubId: 960000006002n },
      select: { id: true },
    }),
  ).resolves.toBeNull();
});

it('reentry requires the observed generation and preserves the previous consent timestamp and email', async () => {
  const claims = context('960000006003');
  const old = await prisma.user.create({
    data: {
      githubId: BigInt(claims.githubId),
      nickname: 'before',
      type: null,
      accountStatus: 'DEACTIVATED',
      sessionVersion: 5,
      notificationEmail: 'existing@example.test',
    },
  });
  const reentry: SignupContext = {
    ...claims,
    mode: 'REENTRY',
    uid: old.id,
    sv: old.sessionVersion,
  };
  const consentedAt = new Date('2026-01-01T00:00:00.000Z');
  await prisma.userPolicy.create({
    data: { userId: old.id, policyVersion: version, consentedAt },
  });
  await expect(
    signup.register({ ...reentry, sv: 4 }, staff, version),
  ).resolves.toEqual({ kind: 'SIGNUP_CONTEXT_CHANGED' });
  const results = await Promise.all([
    signup.register(reentry, staff, version),
    signup.register(reentry, staff, version),
  ]);
  expect(results.map(({ kind }) => kind).sort()).toEqual([
    'ALREADY_MEMBER',
    'registered',
  ]);
  const user = await prisma.user.findUniqueOrThrow({
    where: { githubId: old.githubId },
    select: {
      id: true,
      sessionVersion: true,
      accountStatus: true,
      type: true,
      approvalStatus: true,
      approvalRequestId: true,
      staffNumber: true,
      notificationEmail: true,
    },
  });
  expect(user).toMatchObject({
    id: old.id,
    sessionVersion: 6,
    accountStatus: 'ACTIVE',
    type: 'STAFF',
    approvalStatus: 'PENDING',
    approvalRequestId: expect.any(String) as unknown,
    staffNumber: staff.staffNumber,
    notificationEmail: old.notificationEmail,
  });
  await expect(
    prisma.userPolicy.findUniqueOrThrow({
      where: {
        userId_policyVersion: { userId: old.id, policyVersion: version },
      },
      select: { consentedAt: true },
    }),
  ).resolves.toMatchObject({ consentedAt });
  const history = await prisma.userHistory.findMany({
    where: { userId: old.id },
    select: { event: true, data: true },
    take: 5,
  });
  expect(history).toHaveLength(2);
  expect(history).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ event: 'APPROVAL_REQUESTED' }),
      expect.objectContaining({
        event: 'SIGNED_UP',
        data: {
          schemaVersion: 1,
          recordKind: 'SIGNUP',
          policyVersion: version,
          reentry: true,
        },
      }),
    ]),
  );
});

it('rolls back identity, consent and signup audit when the final staff request fails', async () => {
  const claims = context('960000006004');
  const failure = new Error('staff approval history unavailable');
  const request = jest
    .spyOn(transitions, 'requestStaffAccess')
    .mockRejectedValueOnce(failure);
  try {
    await expect(signup.register(claims, staff, version)).rejects.toBe(failure);
    expect(request).toHaveBeenCalledTimes(1);
    const attempt = request.mock.calls[0];
    if (!attempt) throw new Error('Expected a request after signup history');
    const [, userId] = attempt;
    await expect(
      prisma.user.findUnique({
        where: { githubId: BigInt(claims.githubId) },
        select: { id: true },
      }),
    ).resolves.toBeNull();
    await expect(prisma.userPolicy.count({ where: { userId } })).resolves.toBe(
      0,
    );
    await expect(prisma.userHistory.count({ where: { userId } })).resolves.toBe(
      0,
    );
  } finally {
    request.mockRestore();
  }
});
