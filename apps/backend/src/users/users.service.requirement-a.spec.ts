import { SignupProfileValidationService } from './signup-profile-validation.service';
import { MemberKind } from './user-contract.config';
import { DomainException } from '../platform/error-code.error';
import { SystemErrorCode } from '../platform/system-error-code.error';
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
    readonly completed?: ProfileCompletionOutcome;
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
  const completeProfileIfUnchanged = jest
    .fn()
    .mockResolvedValue(overrides.completed ?? 'completed');
  const updateProfileFields = jest.fn().mockResolvedValue(undefined);
  const fillStudentId = jest
    .fn()
    .mockResolvedValue(overrides.studentIdFill ?? 'filled');
  const userHistory = { record: jest.fn() };
  const repository: UsersRepositoryPort = {
    findByGithubId,
    listParticipationMemberships: jest.fn().mockResolvedValue([]),
    completeProfileIfUnchanged,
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
    staffNumber: null,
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
describe('역할별 필수 항목', () => {
  it('교직원은 학번 없이 이름·학과만으로 완료된다', async () => {
    const { service, completeProfileIfUnchanged } = buildService({
      user: emptyUser('STAFF'),
    });
    const profile = await service.completeMyProfile(githubId, {
      name: input.name,
      department: input.department,
    });
    expect(profile).toEqual({
      githubLogin: '',
      memberKind: MemberKind.STAFF,
      name: input.name,
      studentId: null,
      staffNumber: null,
      department: input.department,
      phone: null,
      isComplete: true,
      participations: [],
    });
    expect(completeProfileIfUnchanged).toHaveBeenCalledWith(
      expect.anything(),
      {
        name: input.name,
        studentId: null,
        department: input.department,
        memberKind: MemberKind.STAFF,
        departmentType: 'DEPARTMENT',
        requestsStaffAccess: true,
      },
      expect.any(Function),
    );
  });
  it('학생은 연락처가 있어야 가입을 완료한다', async () => {
    const { service, completeProfileIfUnchanged } = buildService({
      user: emptyUser('STUDENT'),
    });
    const error = await captureDomainException(() =>
      service.completeMyProfile(githubId, {
        name: input.name,
        studentId: input.studentId,
        department: input.department,
      }),
    );
    expect(error.errorCode).toMatchObject({
      code: SystemErrorCode.VALIDATION_FAILED,
      status: 400,
    });
    expect(completeProfileIfUnchanged).not.toHaveBeenCalled();
  });
  it('교직원이 학과를 빠뜨리면 400 검증 오류로 거부한다', async () => {
    const { service, completeProfileIfUnchanged } = buildService({
      user: emptyUser('STAFF'),
    });
    const error = await captureDomainException(() =>
      service.completeMyProfile(githubId, {
        name: input.name,
        department: '',
      }),
    );
    expect(error.errorCode).toMatchObject({
      code: SystemErrorCode.VALIDATION_FAILED,
      status: 400,
    });
    expect(completeProfileIfUnchanged).not.toHaveBeenCalled();
  });
  it('저장돼 있던 예전 형식 학번은 형식 검사 없이 완료 저장에 실린다', async () => {
    const legacyStudentId = '9'.repeat(9);
    const { service, completeProfileIfUnchanged } = buildService({
      user: {
        ...emptyUser('STUDENT'),
        name: '합성 학생',
        studentId: legacyStudentId,
        phone: input.phone,
      },
    });
    const profile = await service.completeMyProfile(githubId, {
      name: input.name,
      department: input.department,
    });
    expect(profile).toMatchObject({
      studentId: legacyStudentId,
      phone: input.phone,
      isComplete: true,
    });
    expect(completeProfileIfUnchanged).toHaveBeenCalledWith(
      expect.anything(),
      {
        name: input.name,
        studentId: legacyStudentId,
        department: input.department,
        memberKind: MemberKind.STUDENT,
        departmentType: 'DEPARTMENT',
        requestsStaffAccess: false,
      },
      expect.any(Function),
    );
  });
  it('요청에 실려 온 학번의 형식이 틀리면 400으로 거부한다', async () => {
    const { service, completeProfileIfUnchanged } = buildService({
      user: emptyUser('STUDENT'),
    });
    const error = await captureDomainException(() =>
      service.completeMyProfile(githubId, {
        name: input.name,
        studentId: '9'.repeat(9),
        department: input.department,
      }),
    );
    expect(error.errorCode).toMatchObject({
      code: SystemErrorCode.VALIDATION_FAILED,
      status: 400,
    });
    expect(completeProfileIfUnchanged).not.toHaveBeenCalled();
  });
  it('미분류 legacy 관리자는 회원 유형 추론 없이 완료를 거부한다', async () => {
    const { service, completeProfileIfUnchanged } = buildService({
      user: { ...emptyUser('ADMIN'), name: null },
    });
    const error = await captureDomainException(() =>
      service.completeMyProfile(githubId, {
        name: input.name,
        department: input.department,
      }),
    );
    expect(error.errorCode).toMatchObject({
      code: SystemErrorCode.VALIDATION_FAILED,
      status: 400,
    });
    expect(completeProfileIfUnchanged).not.toHaveBeenCalled();
  });
});
