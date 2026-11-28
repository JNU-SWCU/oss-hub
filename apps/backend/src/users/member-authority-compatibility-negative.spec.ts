import { SignupProfileValidationService } from './signup-profile-validation.service';
import { DepartmentType, MemberKind } from './user-contract.config';
import { DomainException } from '../platform/error-code.error';
import { SystemErrorCode } from '../platform/system-error-code.error';
import type { PatchUserProfileInput } from './profile-validation.config';
import { UserProfileService } from './user-profile.service';
const validator = new SignupProfileValidationService(new UserProfileService());
const student = MemberKind.STUDENT;
const staff = MemberKind.STAFF;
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
  throw new TypeError('Expected profile signup to fail');
}
describe('member authority signup negative contract', () => {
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
    MemberKind,
    PatchUserProfileInput,
  ])[])('%s fails closed', (_label, target, input) => {
    expect(errorCode(() => validator.validate(target, input))).toBe(
      SystemErrorCode.VALIDATION_FAILED,
    );
  });
});
