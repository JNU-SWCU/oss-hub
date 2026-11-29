import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { legacyDatabaseUrl, sql } from './user-consolidation-migration-harness';
import { AUDIT_SOURCE_QUERIES } from '../src/platform/audit-source.config';
import { loadPrismaQueryLintConfig } from '../src/platform/prisma-query-lint.config';
import { AdminAccessHistoryRepository } from '../src/users/admin-access-history.repository';

const migration = '20261129000000_retire_unselected_user_type';
const exec = promisify(execFile);
const backend = process.cwd();
const migrations = join(backend, 'prisma/migrations');
const template = new URL(legacyDatabaseUrl);
template.pathname = `/retirement_template_${process.pid}`;
const maintenance = new URL(legacyDatabaseUrl);
maintenance.pathname = '/postgres';
let directory: string;
let migrationSql: string;
let preflightSql: string;
let sequence = 0;

jest.setTimeout(120_000);

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'type-retirement-'));
  await mkdir(join(directory, 'migrations'));
  await cp(
    join(backend, 'prisma/schema.prisma'),
    join(directory, 'schema.prisma'),
  );
  for (const file of await readdir(migrations)) {
    if (file < migration || file === 'migration_lock.toml') {
      await cp(join(migrations, file), join(directory, 'migrations', file), {
        recursive: true,
      });
    }
  }
  await sql(
    maintenance.toString(),
    `CREATE DATABASE "${template.pathname.slice(1)}"`,
  );
  await prismaMigration(template.toString(), 'deploy');
  migrationSql = await readFile(
    join(migrations, migration, 'migration.sql'),
    'utf8',
  );
  preflightSql = await readFile(
    join(
      backend,
      'prisma/diagnostics/retire-unselected-user-type.preflight.sql',
    ),
    'utf8',
  );
});

afterAll(async () => {
  await sql(
    maintenance.toString(),
    `DROP DATABASE IF EXISTS "${template.pathname.slice(1)}" WITH (FORCE)`,
  );
  if (directory) await rm(directory, { recursive: true, force: true });
});

function prismaMigration(url: string, ...args: string[]) {
  return exec(
    join(backend, 'node_modules/.bin/prisma'),
    ['migrate', ...args, '--schema', join(directory, 'schema.prisma')],
    {
      cwd: backend,
      env: { ...process.env, DATABASE_URL: url },
      timeout: 60_000,
    },
  );
}

async function inFixture(check: (url: string) => Promise<void>) {
  const name = `retirement_${process.pid}_${++sequence}`;
  await sql(
    maintenance.toString(),
    `CREATE DATABASE "${name}" TEMPLATE "${template.pathname.slice(1)}"`,
  );
  const url = new URL(template);
  url.pathname = `/${name}`;
  try {
    await sql(
      url.toString(),
      `
      INSERT INTO "User" (id,"githubId",login,type,"accountStatus",name,department,"departmentType","studentId","profileCreatedAt","profileUpdatedAt","updatedAt") VALUES
        ('active-a',1,'synthetic-a','UNSELECTED','ACTIVE',NULL,NULL,NULL,NULL,NULL,NULL,now()),
        ('missing-id',2,'synthetic-b','STUDENT','ACTIVE','Synthetic B','Department','DEPARTMENT',NULL,now(),now(),now()),
        ('missing-phone',3,'synthetic-c','STUDENT','ACTIVE','Synthetic C','Department','DEPARTMENT','2026199901',now(),now(),now()),
        ('blocked',4,'synthetic-d','STUDENT','DEACTIVATED','Synthetic D','Department','DEPARTMENT','2026199902',now(),now(),now());
      INSERT INTO "User" (id,"githubId",login,type,"accountStatus",name,department,"departmentType","approvalStatus","profileCreatedAt","profileUpdatedAt","updatedAt") VALUES
        ('approved-staff',5,'synthetic-approved','STAFF','ACTIVE','Synthetic Approved','Office','PROGRAM_OFFICE','APPROVED',now(),now(),now()),
        ('rejected-staff',6,'synthetic-rejected','STAFF','ACTIVE','Synthetic Rejected','Office','PROGRAM_OFFICE','REJECTED',now(),now(),now());
      INSERT INTO "UserHistory" (id,"userId",event,source,data) VALUES ('signup-a','active-a','SIGNED_UP','APPLICATION','{"schemaVersion":1,"recordKind":"SIGNUP"}');
      INSERT INTO "LoginHistory" (id,"userId",event,provider,success) VALUES ('login-a','active-a','LOGIN','github',true);
      INSERT INTO "UserPolicy" (id,"userId","policyVersion") VALUES ('policy-a','active-a','2026-11-01');
    `,
    );
    await check(url.toString());
  } finally {
    await sql(maintenance.toString(), `DROP DATABASE "${name}" WITH (FORCE)`);
  }
}

const preserved = `SELECT to_jsonb(u) FROM "User" u WHERE id NOT IN ('active-a','missing-id') ORDER BY id`;
const allState = `SELECT jsonb_build_array((SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM "User" u), (SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM "UserHistory" h))`;
const bareStaffSelection = `UPDATE "User" SET type='STAFF', "approvalStatus"='PENDING' WHERE id='active-a'`;

async function preflight(url: string): Promise<unknown> {
  const diagnostic = (await sql(url, preflightSql))
    .split('\n')
    .find((line) => line.startsWith('{'));
  if (!diagnostic) throw new Error('Preflight counts were not emitted');
  return JSON.parse(diagnostic);
}

it.each([false, true])(
  'reconciles retirement with retained backup = %s',
  async (backup) => {
    await inFixture(async (url) => {
      const before = await sql(url, preserved);
      expect(await preflight(url)).toMatchObject({
        A: 1,
        B: 1,
        D: 1,
        E: 0,
        F: 0,
        moveSetRows: 2,
        moveSetWithAnyCompanion: 0,
      });
      await sql(
        url,
        `${backup ? "SET signup.retain_retirement_backup='on';" : ''}\n${migrationSql}`,
      );
      expect(await sql(url, preserved)).toBe(before);
      expect(
        await sql(
          url,
          `SELECT id FROM "LoginHistory" WHERE "userId"='active-a'`,
        ),
      ).toBe('login-a');
      expect(
        await sql(url, `SELECT id FROM "UserPolicy" WHERE "userId"='active-a'`),
      ).toBe('policy-a');
      expect(
        await sql(
          url,
          `SELECT id FROM "User" WHERE type IS NULL AND "accountStatus"='DEACTIVATED' AND "sessionVersion"=1 ORDER BY id`,
        ),
      ).toBe('active-a\nmissing-id');
      expect(
        await sql(
          url,
          `SELECT "sourceId" FROM "UserHistory" WHERE event='LEGACY_IMPORT' AND "sourcePart"='type-retirement' AND data->>'recordKind'='USER_TYPE_RETIREMENT' ORDER BY "sourceId"`,
        ),
      ).toBe('active-a\nmissing-id');
      expect(
        await sql(
          url,
          `SELECT id FROM (${AUDIT_SOURCE_QUERIES.ACCOUNT}) feed ORDER BY id`,
        ),
      ).toBe('signup-a');
      const client = loadPrismaQueryLintConfig().createLintedPrismaClient(url);
      try {
        await expect(
          new AdminAccessHistoryRepository().listAdminAccessStaffAccessRequestHistory(
            client,
            'active-a',
            { page: 1, limit: 10 },
          ),
        ).resolves.toEqual({ items: [], total: 0, page: 1, limit: 10 });
      } finally {
        await client.$disconnect();
      }
      expect(await sql(url, `SELECT enum_range(NULL::"UserType")`)).toBe(
        '{STUDENT,STAFF}',
      );
      for (const values of [
        `"accountStatus"='ACTIVE'`,
        `name='Unexpected'`,
        `"approvalStatus"='PENDING'`,
        `"studentId"='2026199903'`,
      ]) {
        await expect(
          sql(url, `UPDATE "User" SET ${values} WHERE id='active-a'`),
        ).rejects.toThrow(/check constraint/);
      }
      if (backup) {
        expect(
          await sql(
            url,
            'SELECT user_id FROM user_type_retirement_backup.retired_users ORDER BY user_id',
          ),
        ).toBe('active-a\nmissing-id');
        for (const statement of [
          'TRUNCATE user_type_retirement_backup.retired_users',
          'DELETE FROM user_type_retirement_backup.retired_users',
          `UPDATE user_type_retirement_backup.retired_users SET previous_status = 'ACTIVE'`,
        ]) {
          await expect(sql(url, statement)).rejects.toThrow(/immutable/);
        }
      } else {
        expect(
          await sql(
            url,
            "SELECT to_regnamespace('user_type_retirement_backup') IS NULL",
          ),
        ).toBe('t');
      }
    });
  },
);

it('migrates bare legacy staff selection without treating it as an approval request', async () => {
  await inFixture(async (url) => {
    await sql(url, bareStaffSelection);
    expect(await preflight(url)).toMatchObject({
      A: 0,
      B: 2,
      moveSetWithApproval: 0,
    });
    await sql(url, migrationSql);
    expect(
      await sql(
        url,
        `SELECT type IS NULL AND "accountStatus"='DEACTIVATED' AND "approvalStatus"='NOT_REQUIRED' FROM "User" WHERE id='active-a'`,
      ),
    ).toBe('t');
    expect(
      await sql(
        url,
        `SELECT data#>>'{before,type}' FROM "UserHistory" WHERE "sourceId"='active-a' AND "sourcePart"='type-retirement'`,
      ),
    ).toBe('STAFF');
  });
});

it.each([
  ['E', `UPDATE "User" SET "accountStatus"='DEACTIVATED' WHERE id='active-a'`],
  [
    'real staff request',
    `${bareStaffSelection}; UPDATE "User" SET "approvalRequestId"='real-request', "approvalRequestedAt"=now() WHERE id='active-a'`,
    1,
  ],
  [
    'approval history without current request',
    `${bareStaffSelection}; INSERT INTO "UserHistory" (id,"userId",event,source,data) VALUES ('old-request','active-a','APPROVAL_REQUESTED','APPLICATION','{"schemaVersion":1,"recordKind":"REQUEST_TRANSITION"}')`,
    1,
  ],
  [
    'domain activity',
    `UPDATE "User" SET "approvalDecidedById"='active-a', "approvalStatus"='APPROVED', type='STAFF', "studentId"=NULL WHERE id='blocked'`,
  ],
  [
    'administrator',
    `INSERT INTO "Admin" ("userId",origin) VALUES ('active-a','BOOTSTRAP')`,
  ],
])(
  'aborts before writes for %s',
  async (_reason, arrange, approvalRows = 0) => {
    await inFixture(async (url) => {
      await sql(url, arrange);
      expect(await preflight(url)).toMatchObject({
        moveSetWithApproval: approvalRows,
      });
      const before = await sql(url, allState);
      await expect(
        sql(url, `SET signup.retain_retirement_backup='on';\n${migrationSql}`),
      ).rejects.toThrow(/preflight guard failed/);
      expect(await sql(url, allState)).toBe(before);
      expect(
        await sql(
          url,
          "SELECT to_regnamespace('user_type_retirement_backup') IS NULL",
        ),
      ).toBe('t');
    });
  },
);

it('rolls back an aborted deploy, permits an approved retry, and never reapplies a successful entry', async () => {
  await cp(
    join(migrations, migration),
    join(directory, 'migrations', migration),
    { recursive: true },
  );
  await inFixture(async (url) => {
    await sql(
      url,
      `UPDATE "User" SET "accountStatus"='DEACTIVATED' WHERE id='active-a'`,
    );
    const before = await sql(url, allState);
    await expect(prismaMigration(url, 'deploy')).rejects.toThrow();
    expect(await sql(url, allState)).toBe(before);
    const ledger = `SELECT count(*) FROM _prisma_migrations WHERE migration_name='${migration}'`;
    expect(
      await sql(
        url,
        `${ledger} AND finished_at IS NULL AND rolled_back_at IS NULL`,
      ),
    ).toBe('1');
    await sql(
      url,
      `UPDATE "User" SET "accountStatus"='ACTIVE' WHERE id='active-a'`,
    );
    await prismaMigration(url, 'resolve', '--rolled-back', migration);
    await prismaMigration(url, 'deploy');
    const after = await sql(url, allState);
    await prismaMigration(url, 'deploy');
    expect(await sql(url, allState)).toBe(after);
    expect(
      await sql(
        url,
        `${ledger} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      ),
    ).toBe('1');
  });
});
