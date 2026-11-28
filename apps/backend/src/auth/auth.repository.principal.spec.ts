import { AuthRepository } from './auth.repository';
import type { PrismaService } from '../platform/prisma.service';

function repositoryWith(row: Record<string, unknown>): AuthRepository {
  return new AuthRepository({
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'synthetic-user',
        githubId: 424242n,
        nickname: 'synthetic',
        name: null,
        avatarUrl: null,
        accountStatus: 'ACTIVE',
        sessionVersion: 0,
        approvalStatus: 'NOT_REQUIRED',
        admin: null,
        studentId: null,
        department: null,
        profileCreatedAt: null,
        ...row,
      }),
    },
  } as unknown as PrismaService);
}

describe('AuthRepository raw principal projection', () => {
  it('returns stored approval rather than making an operational staff decision', async () => {
    const repository = repositoryWith({
      type: 'STAFF',
      approvalStatus: 'APPROVED',
    });
    expect(await repository.findByGithubId(424242n)).toMatchObject({
      memberKind: 'STAFF',
      approvalStatus: 'APPROVED',
      profileCreatedAt: null,
    });
  });
  it('keeps student identity independent from an administrator grant', async () => {
    const repository = repositoryWith({
      type: 'STUDENT',
      admin: { userId: 'synthetic-user' },
    });
    expect(await repository.findByGithubId(424242n)).toMatchObject({
      memberKind: 'STUDENT',
      approvalStatus: 'NOT_REQUIRED',
      hasAdminAccess: true,
    });
  });
});
