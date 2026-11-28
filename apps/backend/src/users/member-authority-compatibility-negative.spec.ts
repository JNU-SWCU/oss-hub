import { SignupProfileValidationService } from './signup-profile-validation.service';
import { DepartmentType, MemberKind } from './user-contract.config';
import { DomainException } from '../platform/error-code.error';
import { SystemErrorCode } from '../platform/system-error-code.error';
import { profileRecord } from './member-authority-test-fixtures';
import type { UsersRepositoryPort } from './users.repository';
import type { PatchUserProfileInput } from './profile-validation.config';
import { UsersService } from './users.service';
import { HistoryMetadataService } from '../platform/history-metadata.service';
import { UserProfileService } from './user-profile.service';
const validator = new SignupProfileValidationService(new UserProfileService());
const student = profileRecord('negative-student');
const staff = profileRecord('negative-staff', {
  memberKind: MemberKind.STAFF,
  hasStaffAccess: true,
  selectedMemberKind: MemberKind.STAFF,
});
const validStudentInput = {
  name: '합성 학생',
  studentId: '801020',
  department: '인공지능학부',
  phone: '1'.repeat(11),
} as const;
function errorCode(operation: () => unknown): string {
  try {
    operation();
  } catch (error) {
    if (error instanceof DomainException) {
      return error.errorCode.code;
    }
    throw error;
  }
  throw new TypeError('Expected profile completion to fail');
}
describe('member authority completion negative contract', () => {
  it.each([
    [
      'partial affiliation kind',
      {
        name: '합성 학생',
        studentId: '801021',
        departmentType: DepartmentType.DEPARTMENT,
      },
    ],
    [
      'missing student phone',
      {
        name: '합성 학생',
        studentId: '801022',
        department: '인공지능학부',
      },
    ],
  ] satisfies readonly (readonly [string, PatchUserProfileInput])[])(
    '%s fails closed',
    (_label, input) => {
      expect(errorCode(() => validator.validate(student, input))).toBe(
        SystemErrorCode.VALIDATION_FAILED,
      );
    },
  );
  it('blank affiliation fails closed after normalization', () => {
    const input = { ...validStudentInput, department: '   ' };
    expect(errorCode(() => validator.validate(student, input))).toBe(
      SystemErrorCode.VALIDATION_FAILED,
    );
  });
  it.each([
    [
      'missing student ID',
      student,
      { name: '합성 학생', department: '인공지능학부' },
    ],
    [
      'non-six-digit student ID',
      student,
      { ...validStudentInput, studentId: '80102' },
    ],
    ['staff student ID', staff, validStudentInput],
  ] satisfies readonly (readonly [
    string,
    typeof student,
    PatchUserProfileInput,
  ])[])('%s fails closed', (_label, target, input) => {
    expect(errorCode(() => validator.validate(target, input))).toBe(
      SystemErrorCode.VALIDATION_FAILED,
    );
  });
  it('duplicate student ID maps to the stable conflict code', async () => {
    const completeProfileIfUnchanged = jest
      .fn()
      .mockResolvedValue('student-id-taken');
    const repository: UsersRepositoryPort = {
      findByGithubId: jest.fn().mockResolvedValue(student),
      listParticipationMemberships: jest.fn().mockResolvedValue([]),
      completeProfileIfUnchanged,
      fillStudentId: jest.fn(),
      updateProfileFields: jest.fn(),
    };
    const service = new UsersService(
      repository,
      { requireCurrent: () => Promise.resolve(undefined) },
      { record: jest.fn() },
      new HistoryMetadataService(),
      new UserProfileService(),
      new SignupProfileValidationService(new UserProfileService()),
    );
    const completion = service.completeMyProfile(801020n, validStudentInput);
    await expect(completion).rejects.toMatchObject({
      errorCode: { code: 'USR_004', status: 409 },
    });
    expect(completeProfileIfUnchanged).toHaveBeenCalledTimes(1);
  });
});
