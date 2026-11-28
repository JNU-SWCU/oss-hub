import { SignupProfileValidationService } from './signup-profile-validation.service';
import { profileRecord } from './member-authority-test-fixtures';
import { MemberKind } from './user-contract.config';
import { DomainException } from '../platform/error-code.error';
import { SystemErrorCode } from '../platform/system-error-code.error';
import { UsersErrorCode } from './users-error-code.error';
import type {
  ProfileCompletionOutcome,
  UsersRepositoryPort,
} from './users.repository';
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
    readonly completed?: ProfileCompletionOutcome;
    readonly studentIdFill?: StudentIdFillOutcome;
    readonly consentError?: Error;
  } = {},
) {
  const requireCurrent = overrides.consentError
    ? jest.fn().mockRejectedValue(overrides.consentError)
    : jest.fn().mockResolvedValue(undefined);
  const stored: StoredUser | null =
    overrides.user === undefined
      ? {
          id: 'synthetic-user',
          name: 'GitHub 합성 이름',
          studentId: null,
          staffNumber: null,
          department: null,
          phone: null,
          selectedMemberKind: MemberKind.STUDENT,
          memberKind: MemberKind.STUDENT,
          hasAdminAccess: false,
        }
      : overrides.user;
  const kind =
    stored === null
      ? null
      : (stored.memberKind ??
        stored.selectedMemberKind ??
        (stored.role === undefined || stored.role === 'STUDENT'
          ? MemberKind.STUDENT
          : stored.role === 'STAFF'
            ? MemberKind.STAFF
            : null));
  const findByGithubId = jest.fn().mockResolvedValue(
    stored === null
      ? null
      : profileRecord(stored.id, {
          ...stored,
          memberKind: kind,
          selectedMemberKind: kind,
        }),
  );
  const completeProfileIfUnchanged = jest
    .fn()
    .mockResolvedValue(overrides.completed ?? 'completed');
  const updateProfileFields = jest.fn().mockResolvedValue(undefined);
  const fillStudentId = jest
    .fn()
    .mockResolvedValue(overrides.studentIdFill ?? 'filled');
  const repository: UsersRepositoryPort = {
    findByGithubId,
    listParticipationMemberships: jest.fn().mockResolvedValue([]),
    completeProfileIfUnchanged,
    fillStudentId,
    updateProfileFields,
  };
  const record = jest.fn().mockResolvedValue(undefined);
  return {
    service: new UsersService(
      repository,
      { requireCurrent },
      { record },
      new HistoryMetadataService(),
      new UserProfileService(),
      new SignupProfileValidationService(new UserProfileService()),
    ),
    requireCurrent,
    findByGithubId,
    completeProfileIfUnchanged,
    fillStudentId,
    updateProfileFields,
  };
}
function emptyUser(role: 'STUDENT' | 'STAFF' | 'ADMIN' | null): StoredUser {
  const selectedMemberKind =
    role === 'STUDENT'
      ? MemberKind.STUDENT
      : role === 'STAFF'
        ? MemberKind.STAFF
        : null;
  return {
    id: 'synthetic-user',
    name: 'GitHub 합성 이름',
    studentId: null,
    department: null,
    role,
    selectedMemberKind,
    memberKind: selectedMemberKind,
    hasAdminAccess: role === 'ADMIN',
  };
}
async function captureDomainException(
  operation: () => Promise<unknown>,
): Promise<DomainException> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof DomainException) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected DomainException');
}
describe('기존 데이터 호환 후속', () => {
  it('학과가 빈 미완료 학생이 학번만 채워도 완료되지 않는다', async () => {
    const { service, completeProfileIfUnchanged } = buildService({
      user: { ...emptyUser('STUDENT'), name: null },
    });
    const error = await captureDomainException(() =>
      service.completeMyProfile(githubId, {
        name: input.name,
        studentId,
        department: '',
      }),
    );
    expect(error.errorCode).toMatchObject({
      code: SystemErrorCode.VALIDATION_FAILED,
      status: 400,
    });
    expect(completeProfileIfUnchanged).not.toHaveBeenCalled();
  });
  it('이미 학번이 있는 학생이 다른 값을 보내면 USR_003으로 거부한다', async () => {
    const { service, updateProfileFields } = buildService({
      user: {
        id: 'synthetic-user',
        name: input.name,
        studentId,
        staffNumber: null,
        department: input.department ?? null,
        role: 'STUDENT',
      },
    });
    const error = await captureDomainException(() =>
      service.patchMyProfile(githubId, { ...input, studentId: '9'.repeat(6) }),
    );
    expect(error.errorCode.code).toBe(UsersErrorCode.STUDENT_ID_IMMUTABLE);
    expect(updateProfileFields).not.toHaveBeenCalled();
  });
  it('이미 있는 학번과 같은 값을 다시 보내면 통과하고 학번은 건드리지 않는다', async () => {
    const existingUser = {
      id: 'synthetic-user',
      name: input.name,
      studentId,
      department: input.department ?? null,
      phone: null,
      role: 'STUDENT' as const,
    };
    const { service, updateProfileFields } = buildService({
      user: existingUser,
    });
    const profile = await service.patchMyProfile(githubId, {
      ...input,
      name: '수정된 이름',
    });
    expect(profile).toEqual({
      githubLogin: 'synthetic-user',
      memberKind: MemberKind.STUDENT,
      name: '수정된 이름',
      studentId,
      staffNumber: null,
      department: input.department,
      phone: null,
      isComplete: true,
      participations: [],
    });
    expect(updateProfileFields).toHaveBeenCalledWith(
      profileRecord(existingUser.id, {
        ...existingUser,
        memberKind: MemberKind.STUDENT,
        selectedMemberKind: MemberKind.STUDENT,
      }),
      {
        name: '수정된 이름',
        department: input.department,
        departmentType: 'DEPARTMENT',
      },
      expect.any(Function),
      expect.any(Function),
    );
  });
});
