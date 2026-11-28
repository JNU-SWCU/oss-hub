import { ProgramCategory } from '@prisma/client';
import { assertIsolatedIntegrationDatabase } from '../../test/integration-database.guard';
import { PrismaService } from './prisma.service';
import { AuditLogReadRepository } from './audit-log-read.repository';
import { seedRepo } from '../../test/repo-ledger.fixture';
import { createAuditLogReadService } from './audit-log-mapping.fixture';

assertIsolatedIntegrationDatabase({
  databaseUrl: process.env.DATABASE_URL,
  runnerSentinel: process.env.OSS_HUB_INTEGRATION_RUNNER,
});

const DATABASE_CONNECTION_TIMEOUT_MS = 60_000;
const TEST_PREFIX = 'test:audit-history-read:';
const ADMIN_ID = `${TEST_PREFIX}admin`;
const STAFF_ID = `${TEST_PREFIX}staff`;
const PROGRAM_ID = `${TEST_PREFIX}program`;
const TEAM_ID = `${TEST_PREFIX}team`;
const REPOSITORY_GITHUB_ID = 9_233_000_003n;
const PROGRAM_NAME = 'Audit history program';
const TEAM_NAME = 'Audit history team';
const REPOSITORY_NAME = 'audit-history/repository';
const RECORD_KEYS = [
  'action',
  'actor',
  'category',
  'change',
  'id',
  'legacy',
  'metadata',
  'occurredAt',
  'requestId',
  'target',
  'teamMembership',
];

describe('Audit history feed', () => {
  const prisma = new PrismaService();
  const service = createAuditLogReadService(new AuditLogReadRepository(prisma));

  function seedUserHistory(row: {
    readonly id: string;
    readonly actorId?: string | null;
    readonly action: string;
    readonly targetId?: string;
    readonly occurredAt: string;
    readonly table?: 'UserHistory' | 'AdminHistory';
  }) {
    const data = JSON.stringify({
      schemaVersion: 1,
      recordKind: 'DOMAIN_EVENT',
      action: row.action,
      targetType: 'ROLE_REQUEST',
      targetId: row.targetId ?? row.id,
      metadata: {},
      request: null,
    });
    const history =
      row.table === 'AdminHistory'
        ? prisma.$executeRaw`
            INSERT INTO "AdminHistory" ("id", "userId", "actorId", "event", "occurredAt", "recordedAt", "source", "data")
            VALUES (${row.id}, ${STAFF_ID}, ${row.actorId ?? ADMIN_ID}, 'GRANTED', ${new Date(row.occurredAt)}, now(), 'APPLICATION', ${data}::jsonb)`
        : prisma.$executeRaw`
            INSERT INTO "UserHistory" ("id", "userId", "actorId", "event", "occurredAt", "recordedAt", "source", "data")
            VALUES (${row.id}, ${STAFF_ID}, ${row.actorId === undefined ? ADMIN_ID : row.actorId}, 'APPROVAL_REQUESTED', ${new Date(row.occurredAt)}, now(), 'APPLICATION', ${data}::jsonb)`;
    return history;
  }

  function seedTeamHistory(row: {
    readonly id: string;
    readonly actorId?: string | null;
    readonly event: Parameters<
      PrismaService['teamHistory']['create']
    >[0]['data']['event'];
    readonly occurredAt: string;
    readonly data: Record<string, unknown>;
    readonly teamId?: string;
    readonly programId?: string;
  }) {
    return prisma.teamHistory.create({
      data: {
        id: row.id,
        teamId: row.teamId ?? TEAM_ID,
        programId: row.programId ?? PROGRAM_ID,
        actorId: row.actorId === undefined ? ADMIN_ID : row.actorId,
        event: row.event,
        occurredAt: new Date(row.occurredAt),
        source: 'APPLICATION',
        data: { schemaVersion: 1, ...row.data },
      },
    });
  }

  beforeAll(async () => {
    await prisma.$connect();
    await prisma.user.createMany({
      data: [
        {
          id: ADMIN_ID,
          githubId: 9_233_000_001n,
          nickname: 'synthetic-233-Admin',
          type: 'STUDENT',
        },
        {
          id: STAFF_ID,
          githubId: 9_233_000_002n,
          nickname: 'synthetic-233-staff',
          type: 'STUDENT',
        },
      ],
    });
    await prisma.program.create({
      data: {
        id: PROGRAM_ID,
        name: PROGRAM_NAME,
        startAt: new Date('2026-12-31T00:00:00.000Z'),
        endAt: new Date('2027-12-31T00:00:00.000Z'),
        organizers: ['synthetic'],
        trackType: 'EXTRACURRICULAR',
        category: ProgramCategory.BASIC,
        applicationTemplateKey: 'synthetic',
        applicationTemplateVersion: 1,
        applicationStartAt: new Date('2026-01-01T00:00:00.000Z'),
        applicationEndAt: new Date('2026-12-31T00:00:00.000Z'),
        description: 'synthetic',
      },
    });
    await prisma.team.create({
      data: {
        id: TEAM_ID,
        programId: PROGRAM_ID,
        name: TEAM_NAME,
        leaderId: ADMIN_ID,
        applicantId: ADMIN_ID,
        answers: {},
        applicationTemplateVersion: 1,
      },
    });
    await seedRepo(prisma, {
      githubRepositoryId: REPOSITORY_GITHUB_ID,
      nameWithOwner: REPOSITORY_NAME,
      source: 'EXTERNAL_PUBLIC',
    });
  }, DATABASE_CONNECTION_TIMEOUT_MS);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('네 이력 테이블의 행을 시간순으로 합치고 응답 필드 계약을 지킨다', async () => {
    await seedUserHistory({
      id: `${TEST_PREFIX}union-user`,
      action: 'UNION_FEED',
      occurredAt: '2080-01-01T01:00:00.000Z',
    });
    await seedUserHistory({
      id: `${TEST_PREFIX}union-admin`,
      action: 'UNION_FEED',
      occurredAt: '2080-01-01T04:00:00.000Z',
      table: 'AdminHistory',
    });
    await seedTeamHistory({
      id: `${TEST_PREFIX}union-team`,
      event: 'JOINED',
      occurredAt: '2080-01-01T02:00:00.000Z',
      data: {
        action: 'UNION_FEED',
        targetType: 'TEAM',
        targetId: TEAM_ID,
        metadata: { schemaVersion: 1, programName: 'Original', teamName: 'T' },
      },
    });
    await prisma.programHistory.create({
      data: {
        id: `${TEST_PREFIX}union-program`,
        programId: PROGRAM_ID,
        actorId: ADMIN_ID,
        event: 'CREATED',
        occurredAt: new Date('2080-01-01T03:00:00.000Z'),
        source: 'APPLICATION',
        data: {
          schemaVersion: 1,
          metadata: { schemaVersion: 1, programName: 'Original program' },
        },
      },
    });

    const result = await service.list({
      from: '2080-01-01',
      to: '2080-01-01',
      page: 1,
      limit: 20,
    });

    expect(result.items.map((record) => record.id)).toEqual([
      `${TEST_PREFIX}union-admin`,
      `${TEST_PREFIX}union-program`,
      `${TEST_PREFIX}union-team`,
      `${TEST_PREFIX}union-user`,
    ]);
    expect(result.items[1]).toMatchObject({
      action: 'PROGRAM_CREATED',
      category: 'OPERATION',
      target: { type: 'PROGRAM', id: PROGRAM_ID, name: 'Original program' },
      legacy: false,
    });
    expect(result.items[2]).toMatchObject({
      category: 'OPERATION',
      target: { type: 'TEAM', name: 'T', programName: 'Original' },
      legacy: false,
    });
    for (const record of result.items) {
      expect(Object.keys(record).sort()).toEqual(RECORD_KEYS);
      expect(record.legacy).toBe(record.metadata === null);
    }
  });

  it('검색어는 행위자 로그인 일부를 대소문자 없이 찾고 행위자 없는 행은 검색어가 없을 때만 남긴다', async () => {
    await seedUserHistory({
      id: `${TEST_PREFIX}actor-admin`,
      action: 'ACTOR_FILTER',
      occurredAt: '2080-02-01T02:00:00.000Z',
    });
    await seedUserHistory({
      id: `${TEST_PREFIX}actor-staff`,
      actorId: STAFF_ID,
      action: 'ACTOR_FILTER',
      occurredAt: '2080-02-01T01:00:00.000Z',
    });
    await seedUserHistory({
      id: `${TEST_PREFIX}actor-none`,
      actorId: null,
      action: 'ACTOR_FILTER',
      occurredAt: '2080-02-01T00:00:00.000Z',
    });

    const unfiltered = await service.list({
      action: 'ACTOR_FILTER',
      page: 1,
      limit: 20,
    });
    const filtered = await service.list({
      q: '233-ADMIN',
      action: 'ACTOR_FILTER',
      page: 1,
      limit: 20,
    });

    expect(
      unfiltered.items.map((record) => record.actor?.login ?? null),
    ).toEqual(['synthetic-233-Admin', 'synthetic-233-staff', null]);
    expect(unfiltered.items.map((record) => record.category)).toEqual([
      'ACCOUNT',
      'ACCOUNT',
      'SYSTEM',
    ]);
    expect(filtered.items.map((record) => record.id)).toEqual([
      `${TEST_PREFIX}actor-admin`,
    ]);
    expect(filtered.total).toBe(1);
  });

  it('ADMIN 필터 조회는 조건을 모두 적용하고 최신순으로 정렬한다', async () => {
    await seedUserHistory({
      id: `${TEST_PREFIX}older`,
      action: 'STAFF_ROLE_REQUEST_APPROVED',
      occurredAt: '2080-07-24T01:00:00.000Z',
    });
    await seedUserHistory({
      id: `${TEST_PREFIX}newer`,
      action: 'STAFF_ROLE_REQUEST_APPROVED',
      occurredAt: '2080-07-24T02:00:00.000Z',
    });
    await seedUserHistory({
      id: `${TEST_PREFIX}excluded`,
      action: 'STAFF_ROLE_REQUEST_REJECTED',
      occurredAt: '2080-07-24T03:00:00.000Z',
    });

    const result = await service.list({
      q: '233-admin',
      action: 'STAFF_ROLE_REQUEST_APPROVED',
      from: '2080-07-24',
      to: '2080-07-24',
      page: 1,
      limit: 20,
    });

    expect(result.items.map((record) => record.id)).toEqual([
      `${TEST_PREFIX}newer`,
      `${TEST_PREFIX}older`,
    ]);
    expect(result.items).toEqual([
      expect.objectContaining({ legacy: true, metadata: null }),
      expect.objectContaining({ legacy: true, metadata: null }),
    ]);
    expect(result.total).toBe(2);
  });

  it('동일한 발생 시각의 행을 두 페이지에서 누락·중복 없이 id 역순으로 조회한다', async () => {
    const insertedIds = [1, 2, 3, 4].map((tie) => `${TEST_PREFIX}tie-${tie}`);
    for (const id of insertedIds) {
      await seedUserHistory({
        id,
        action: 'TIED_TIMESTAMP_PAGINATION',
        occurredAt: '2080-07-25T03:00:00.000Z',
      });
    }

    const firstPage = await service.list({
      action: 'TIED_TIMESTAMP_PAGINATION',
      page: 1,
      limit: 2,
    });
    const secondPage = await service.list({
      action: 'TIED_TIMESTAMP_PAGINATION',
      page: 2,
      limit: 2,
    });
    const emptyPage = await service.list({
      action: 'TIED_TIMESTAMP_PAGINATION',
      page: 3,
      limit: 2,
    });

    expect(
      [...firstPage.items, ...secondPage.items].map((record) => record.id),
    ).toEqual([...insertedIds].reverse());
    expect([firstPage.total, secondPage.total, emptyPage.total]).toEqual([
      4, 4, 4,
    ]);
    expect(emptyPage.items).toEqual([]);
  });

  it('선택한 한국 날짜의 00:00부터 23:59:59.999까지만 조회한다', async () => {
    const boundaries = [
      ['before', '2080-07-23T14:59:59.999Z'],
      ['start', '2080-07-23T15:00:00.000Z'],
      ['end', '2080-07-24T14:59:59.999Z'],
      ['after', '2080-07-24T15:00:00.000Z'],
    ] as const;
    for (const [name, occurredAt] of boundaries) {
      await seedUserHistory({
        id: `${TEST_PREFIX}boundary-${name}`,
        action: 'BOUNDARY',
        targetId: name,
        occurredAt,
      });
    }

    const result = await service.list({
      action: 'BOUNDARY',
      from: '2080-07-24',
      to: '2080-07-24',
      page: 1,
      limit: 20,
    });

    expect(result.items.map((record) => record.target.id)).toEqual([
      'end',
      'start',
    ]);
  });

  it('팀 이력은 표시에 필요한 값만 내보내고 초대 이벤트는 피드에서 뺀다', async () => {
    const day = '2080-03-01';
    await seedTeamHistory({
      id: `${TEST_PREFIX}native-renamed`,
      event: 'RENAMED',
      occurredAt: `${day}T05:00:00.000Z`,
      data: { previousName: 'Before', name: 'After' },
    });
    await seedTeamHistory({
      id: `${TEST_PREFIX}native-removed`,
      event: 'MEMBER_REMOVED',
      occurredAt: `${day}T04:00:00.000Z`,
      data: {
        name: TEAM_NAME,
        removedUserId: STAFF_ID,
        previousLeaderId: ADMIN_ID,
        nextLeaderId: null,
      },
    });
    await seedTeamHistory({
      id: `${TEST_PREFIX}native-deleted`,
      actorId: null,
      event: 'DELETED',
      occurredAt: `${day}T03:00:00.000Z`,
      data: {
        reason: 'APPLICATIONLESS_TEAM',
        name: 'Deleted team',
        leaderId: ADMIN_ID,
        status: 'DRAFT',
        members: [{ userId: STAFF_ID }],
        deletedCounts: { members: 1 },
      },
    });
    await seedTeamHistory({
      id: `${TEST_PREFIX}native-review`,
      event: 'REJECTED',
      occurredAt: `${day}T02:00:00.000Z`,
      data: { revision: 2, rejectionReason: 'private review reason' },
    });
    await seedTeamHistory({
      id: `${TEST_PREFIX}native-invitation`,
      event: 'INVITATION_ACCEPTED',
      occurredAt: `${day}T01:00:00.000Z`,
      data: {
        invitation: {
          id: 'invitation',
          inviteeId: STAFF_ID,
          invitedById: ADMIN_ID,
          createdAt: `${day}T00:00:00.000Z`,
        },
      },
    });

    const result = await service.list({
      from: day,
      to: day,
      page: 1,
      limit: 20,
    });

    const program = PROGRAM_NAME;
    expect(
      result.items.map((record) => [
        record.action,
        record.actor?.login ?? null,
        record.target.name,
        record.target.programName,
        record.metadata,
      ]),
    ).toEqual([
      [
        'TEAM_RENAMED',
        'synthetic-233-Admin',
        'After',
        program,
        {
          schemaVersion: 1,
          programName: program,
          teamName: 'After',
          previousName: 'Before',
        },
      ],
      [
        'TEAM_MEMBERSHIP_CHANGED',
        'synthetic-233-Admin',
        TEAM_NAME,
        program,
        {
          schemaVersion: 1,
          programName: program,
          teamName: TEAM_NAME,
          operation: 'REMOVE',
          removedUserId: STAFF_ID,
          previousLeaderId: ADMIN_ID,
          nextLeaderId: null,
        },
      ],
      [
        'TEAM_DELETED',
        null,
        'Deleted team',
        program,
        { schemaVersion: 1, programName: program, teamName: 'Deleted team' },
      ],
      [
        'APPLICATION_REJECTED',
        'synthetic-233-Admin',
        TEAM_NAME,
        program,
        { schemaVersion: 1, programName: program, teamName: TEAM_NAME },
      ],
    ]);
    expect(result.items.map((record) => record.change)).toEqual([
      { field: 'teamName', before: 'Before', after: 'After' },
      null,
      null,
      null,
    ]);
    expect(result.items[1]?.teamMembership).toEqual({
      operation: 'REMOVE',
      leaderChanged: false,
      teamDeleted: true,
    });
    expect(result.items[2]?.category).toBe('SYSTEM');
    expect(result.total).toBe(4);
  });

  it('대상 라벨은 이벤트 시점 값이 없으면 현재 이름으로 대체하고 사라진 대상은 식별자로 표시한다', async () => {
    const day = '2080-04-01';
    await seedTeamHistory({
      id: `${TEST_PREFIX}label-repository`,
      event: 'REPOSITORY_PUBLISHED',
      occurredAt: `${day}T03:00:00.000Z`,
      data: {
        targetType: 'REPOSITORY',
        targetId: REPOSITORY_GITHUB_ID.toString(),
        metadata: {
          schemaVersion: 1,
          repositoryId: REPOSITORY_GITHUB_ID.toString(),
        },
      },
    });
    await prisma.programHistory.create({
      data: {
        id: `${TEST_PREFIX}label-program`,
        programId: PROGRAM_ID,
        actorId: ADMIN_ID,
        event: 'CREATED',
        occurredAt: new Date(`${day}T02:00:00.000Z`),
        source: 'APPLICATION',
        data: { schemaVersion: 1, metadata: {} },
      },
    });
    await prisma.programHistory.create({
      data: {
        id: `${TEST_PREFIX}label-gone`,
        programId: `${TEST_PREFIX}gone-program`,
        actorId: ADMIN_ID,
        event: 'DELETED',
        occurredAt: new Date(`${day}T01:00:00.000Z`),
        source: 'APPLICATION',
        data: { schemaVersion: 1, metadata: {} },
      },
    });

    const result = await service.list({
      from: day,
      to: day,
      page: 1,
      limit: 20,
    });

    expect(
      result.items.map((record) => [record.target.id, record.target.name]),
    ).toEqual([
      [REPOSITORY_GITHUB_ID.toString(), REPOSITORY_NAME],
      [PROGRAM_ID, PROGRAM_NAME],
      [`${TEST_PREFIX}gone-program`, null],
    ]);
  });

  it('제출·로그인 이력을 같은 피드에 SUBMISSION·LOGIN 분류로 합치고 분류별 건수를 센다', async () => {
    const day = '2080-05-01';
    const named = await prisma.user.create({
      data: {
        id: `${TEST_PREFIX}named`,
        githubId: 9_233_000_004n,
        nickname: 'synthetic-233-named',
        name: 'Synthetic Named Student',
        type: 'STUDENT',
        department: 'Synthetic department',
        departmentType: 'DEPARTMENT',
        profileCreatedAt: new Date('2080-01-01T00:00:00.000Z'),
        profileUpdatedAt: new Date('2080-01-01T00:00:00.000Z'),
      },
    });
    const milestone = await prisma.milestone.create({
      data: {
        programId: PROGRAM_ID,
        name: 'Synthetic milestone',
        startAt: new Date('2027-01-01T00:00:00.000Z'),
        dueAt: new Date('2027-02-01T00:00:00.000Z'),
      },
    });
    const requirement = await prisma.requirement.create({
      data: {
        milestoneId: milestone.id,
        name: 'Synthetic report',
        required: true,
        sortOrder: 1,
      },
    });
    const submission = await prisma.submission.create({
      data: {
        requirementId: requirement.id,
        teamId: TEAM_ID,
        submittedById: named.id,
        revision: 2,
      },
    });
    await prisma.submissionHistory.create({
      data: {
        id: `${TEST_PREFIX}submission`,
        submissionId: submission.id,
        event: 'RESUBMITTED',
        revision: 2,
        actorId: named.id,
        createdAt: new Date(`${day}T02:00:00.000Z`),
      },
    });
    await prisma.loginHistory.create({
      data: {
        id: `${TEST_PREFIX}login`,
        userId: named.id,
        event: 'LOGIN',
        success: true,
        loginAt: new Date(`${day}T01:00:00.000Z`),
      },
    });

    const all = await service.list({ from: day, to: day, page: 1, limit: 20 });
    const logins = await service.list({
      from: day,
      to: day,
      category: 'LOGIN',
      page: 1,
      limit: 20,
    });
    const byName = await service.list({
      from: day,
      to: day,
      q: 'named student',
      page: 1,
      limit: 20,
    });

    expect(all.items).toEqual([
      expect.objectContaining({
        id: `${TEST_PREFIX}submission`,
        action: 'SUBMISSION_RESUBMITTED',
        category: 'SUBMISSION',
        actor: {
          id: named.id,
          name: 'Synthetic Named Student',
          login: 'synthetic-233-named',
          role: 'STUDENT',
        },
        target: {
          type: 'SUBMISSION',
          id: submission.id,
          name: 'Synthetic report',
          login: null,
          role: null,
          programName: PROGRAM_NAME,
          teamName: TEAM_NAME,
        },
        change: { field: 'revision', before: null, after: '2' },
      }),
      expect.objectContaining({
        id: `${TEST_PREFIX}login`,
        action: 'LOGIN',
        category: 'LOGIN',
        actor: {
          id: named.id,
          name: 'Synthetic Named Student',
          login: 'synthetic-233-named',
          role: 'STUDENT',
        },
      }),
    ]);
    expect(all.counts).toEqual({
      ACCOUNT: 0,
      OPERATION: 0,
      SUBMISSION: 1,
      LOGIN: 1,
      SYSTEM: 0,
    });
    expect(logins.items.map((record) => record.id)).toEqual([
      `${TEST_PREFIX}login`,
    ]);
    expect([logins.total, logins.counts.SUBMISSION]).toEqual([1, 1]);
    expect(byName.total).toBe(2);
  });

  it('검색어는 행에 표시되는 이름·로그인(이벤트 시점 스냅숏 우선, 없으면 현재 사용자)과 일치한다', async () => {
    const day = '2080-06-01';
    const renamed = await prisma.user.create({
      data: {
        id: `${TEST_PREFIX}renamed`,
        githubId: 9_233_000_005n,
        nickname: 'synthetic-233-current-login',
        name: 'Synthetic Current Name',
        type: 'STUDENT',
        department: 'Synthetic department',
        departmentType: 'DEPARTMENT',
        profileCreatedAt: new Date('2080-01-01T00:00:00.000Z'),
        profileUpdatedAt: new Date('2080-01-01T00:00:00.000Z'),
      },
    });
    const data = {
      schemaVersion: 1,
      recordKind: 'DOMAIN_EVENT',
      action: 'SNAPSHOT_SEARCH_PROBE',
      targetType: 'USER',
      targetId: renamed.id,
      metadata: {
        schemaVersion: 2,
        eventKind: 'DIRECT_ROLE_CHANGED',
        actor: {
          displayName: 'Synthetic Historic Actor',
          githubLogin: 'synthetic-233-historic-actor',
        },
        target: {
          displayName: 'Synthetic Historic Target',
          githubLogin: 'synthetic-233-historic-target',
        },
        before: {
          role: 'STUDENT',
          accountStatus: 'ACTIVE',
          requestStatus: null,
        },
        after: { role: 'STAFF', accountStatus: 'ACTIVE', requestStatus: null },
      },
    };
    await prisma.$executeRaw`
      INSERT INTO "UserHistory" ("id", "userId", "actorId", "event", "occurredAt", "recordedAt", "source", "data")
      VALUES (${`${TEST_PREFIX}snapshot-search`}, ${renamed.id}, ${renamed.id}, 'TYPE_CHANGED',
        ${new Date(`${day}T01:00:00.000Z`)}, now(), 'APPLICATION', ${JSON.stringify(data)}::jsonb)`;

    const totalFor = async (q: string) =>
      (await service.list({ q, from: day, to: day, page: 1, limit: 20 })).total;

    expect(
      await Promise.all(
        [
          'Historic Actor',
          'historic-actor',
          'Historic Target',
          'historic-target',
          'Current Name',
          'current-login',
        ].map(totalFor),
      ),
    ).toEqual([1, 1, 1, 1, 0, 0]);
  });

  it('스냅숏에 표시 이름이 없으면 현재 User.name을 이름으로 돌려주고 그 이름으로 검색된다', async () => {
    const day = '2080-06-04';
    const named = await prisma.user.create({
      data: {
        id: `${TEST_PREFIX}nameless-snapshot`,
        githubId: 9_233_000_006n,
        nickname: 'synthetic-233-joined-login',
        name: 'Synthetic Joined Name',
        type: 'STUDENT',
        department: 'Synthetic department',
        departmentType: 'DEPARTMENT',
        profileCreatedAt: new Date('2080-01-01T00:00:00.000Z'),
        profileUpdatedAt: new Date('2080-01-01T00:00:00.000Z'),
      },
    });
    const data = {
      schemaVersion: 1,
      recordKind: 'DOMAIN_EVENT',
      action: 'NAMELESS_SNAPSHOT_PROBE',
      targetType: 'USER',
      targetId: named.id,
      metadata: {
        schemaVersion: 1,
        actor: { displayName: null, githubLogin: 'synthetic-233-old-login' },
        target: { displayName: null, githubLogin: 'synthetic-233-old-login' },
        changes: [],
      },
    };
    await prisma.$executeRaw`
      INSERT INTO "UserHistory" ("id", "userId", "actorId", "event", "occurredAt", "recordedAt", "source", "data")
      VALUES (${`${TEST_PREFIX}nameless-snapshot`}, ${named.id}, ${named.id}, 'PROFILE_UPDATED',
        ${new Date(`${day}T01:00:00.000Z`)}, now(), 'APPLICATION', ${JSON.stringify(data)}::jsonb)`;

    const result = await service.list({
      q: 'Joined Name',
      from: day,
      to: day,
      page: 1,
      limit: 20,
    });

    expect(result.total).toBe(1);
    expect(result.items[0]?.actor).toEqual({
      id: named.id,
      name: 'Synthetic Joined Name',
      login: 'synthetic-233-old-login',
      role: 'STUDENT',
    });
    expect(result.items[0]?.target).toMatchObject({
      name: 'Synthetic Joined Name',
      login: 'synthetic-233-old-login',
    });
  });

  it('공유 요청 id는 계정·팀·프로그램 이력 모두에서 그대로 내보낸다', async () => {
    const day = '2080-06-02';
    const requestId = `${TEST_PREFIX}shared-request`;
    const accountData = {
      schemaVersion: 1,
      recordKind: 'DOMAIN_EVENT',
      action: 'SHARED_REQUEST_PROBE',
      targetType: 'USER',
      targetId: STAFF_ID,
      metadata: { schemaVersion: 1, requestId },
    };
    await prisma.$executeRaw`
      INSERT INTO "UserHistory" ("id", "userId", "actorId", "event", "occurredAt", "recordedAt", "source", "data")
      VALUES (${`${TEST_PREFIX}request-account`}, ${STAFF_ID}, ${ADMIN_ID}, 'PROFILE_UPDATED',
        ${new Date(`${day}T03:00:00.000Z`)}, now(), 'APPLICATION', ${JSON.stringify(accountData)}::jsonb)`;
    await seedTeamHistory({
      id: `${TEST_PREFIX}request-team`,
      event: 'RENAMED',
      occurredAt: `${day}T02:00:00.000Z`,
      data: { previousName: 'Before', name: 'After', requestId },
    });
    await prisma.programHistory.create({
      data: {
        id: `${TEST_PREFIX}request-program`,
        programId: PROGRAM_ID,
        actorId: ADMIN_ID,
        event: 'CREATED',
        occurredAt: new Date(`${day}T01:00:00.000Z`),
        source: 'APPLICATION',
        data: {
          schemaVersion: 1,
          metadata: { schemaVersion: 1, programName: 'P', requestId },
        },
      },
    });

    const result = await service.list({
      from: day,
      to: day,
      page: 1,
      limit: 20,
    });

    expect(result.items.map((record) => [record.id, record.requestId])).toEqual(
      [
        [`${TEST_PREFIX}request-account`, requestId],
        [`${TEST_PREFIX}request-team`, requestId],
        [`${TEST_PREFIX}request-program`, requestId],
      ],
    );
  });

  it('스냅숏이 없는 과거 신청 이벤트는 현재 신청자 이름·로그인으로 채우지 않는다', async () => {
    const day = '2080-06-03';
    await seedTeamHistory({
      id: `${TEST_PREFIX}v1-application`,
      event: 'APPROVED',
      occurredAt: `${day}T01:00:00.000Z`,
      data: {
        applicationId: `${TEST_PREFIX}application`,
        revision: 1,
        rejectionReason: null,
      },
    });

    const result = await service.list({
      from: day,
      to: day,
      page: 1,
      limit: 20,
    });

    expect(result.items[0]?.target).toMatchObject({
      type: 'APPLICATION',
      name: null,
      login: null,
      teamName: TEAM_NAME,
    });
  });
});
