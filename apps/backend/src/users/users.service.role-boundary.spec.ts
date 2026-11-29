import { SignupProfileValidationService } from './signup-profile-validation.service';
import { MemberKind } from './user-contract.config';
import type { UsersRepositoryPort } from './users.repository';
import type { PatchUserProfileInput } from './profile-validation.config';
import { UsersService } from './users.service';
import { HistoryMetadataService } from '../platform/history-metadata.service';
import { UserProfileService } from './user-profile.service';
type StudentIdFillOutcome = Awaited<
  ReturnType<UsersRepositoryPort['fillStudentId']>
>;
const githubId = 4242n;
const studentId = '1'.repeat(6);
const input: PatchUserProfileInput = {
  name: '합성 사용자',
  studentId,
  department: '인공지능학부',
  phone: '1'.repeat(11),
};
type StoredUser = {
  readonly id: string;
  readonly name: string | null;
  readonly studentId: string | null;
  readonly staffNumber?: string | null;
  readonly department: string | null;
  readonly phone?: string | null;
  readonly role?: 'STUDENT' | 'STAFF' | 'ADMIN' | null;
  readonly selectedMemberKind?: MemberKind | null;
  readonly memberKind?: MemberKind | null;
  readonly hasAdminAccess?: boolean;
};
function buildService(
  overrides: {
    readonly user?: StoredUser | null;
    readonly studentIdFill?: StudentIdFillOutcome;
    readonly consentError?: Error;
  } = {},
) {
  const requireCurrent = overrides.consentError
    ? jest.fn().mockRejectedValue(overrides.consentError)
    : jest.fn().mockResolvedValue(undefined);
  const findByGithubId = jest.fn().mockResolvedValue(
    overrides.user === undefined
      ? {
          id: 'synthetic-user',
          name: 'GitHub 합성 이름',
          studentId: null,
          staffNumber: null,
          department: null,
          phone: null,
          role: null,
          selectedMemberKind: MemberKind.STUDENT,
          memberKind: null,
          hasAdminAccess: false,
        }
      : overrides.user,
  );
  const updateProfileFields = jest.fn().mockResolvedValue(undefined);
  const fillStudentId = jest
    .fn()
    .mockResolvedValue(overrides.studentIdFill ?? 'filled');
  const userHistory = { record: jest.fn() };
  const repository: UsersRepositoryPort = {
    findByGithubId,
    listParticipationMemberships: jest.fn().mockResolvedValue([]),
    fillStudentId,
    updateProfileFields,
  };
  return {
    service: new UsersService(
      repository,
      { requireCurrent },
      userHistory,
      new HistoryMetadataService(),
      new UserProfileService(),
      new SignupProfileValidationService(new UserProfileService()),
    ),
    requireCurrent,
    findByGithubId,
    fillStudentId,
    updateProfileFields,
  };
}
describe('역할 변경 경계', () => {
  it('학생이 교직원이 되어도 학번은 남고 프로필은 완료로 유지된다', async () => {
    const { service } = buildService({
      user: {
        id: 'synthetic-user',
        name: input.name,
        studentId,
        staffNumber: null,
        department: input.department ?? null,
        role: 'STAFF',
        selectedMemberKind: MemberKind.STUDENT,
        memberKind: MemberKind.STUDENT,
      },
    });
    await expect(service.getMyProfile(githubId)).resolves.toEqual({
      githubLogin: '',
      memberKind: MemberKind.STUDENT,
      name: input.name,
      studentId,
      staffNumber: null,
      department: input.department,
      phone: null,
      isComplete: true,
      participations: [],
    });
    await expect(
      service.requireCompleteProfile(githubId),
    ).resolves.toBeUndefined();
  });
});
