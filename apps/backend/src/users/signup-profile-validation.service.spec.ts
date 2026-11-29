import { SignupProfileValidationService } from './signup-profile-validation.service';
import { DepartmentType, MemberKind } from './user-contract.config';
import { UserProfileService } from './user-profile.service';
const validator = new SignupProfileValidationService(new UserProfileService());
const staffInput = {
  name: '합성 교직원',
  departmentType: DepartmentType.PROGRAM_OFFICE,
  department: '합성 사업단',
} as const;
describe('SignupProfileValidationService', () => {
  it('정규화된 사번과 사업단 소속을 저장할 가입 프로필로 반환한다', () => {
    expect(
      validator.validate(MemberKind.STAFF, {
        ...staffInput,
        staffNumber: '  TEST-42  ',
      }),
    ).toEqual({
      ...staffInput,
      memberKind: MemberKind.STAFF,
      staffNumber: 'TEST-42',
      studentId: null,
    });
  });
  it('학생이 사번을 제출하면 거부한다', () => {
    expect(() =>
      validator.validate(MemberKind.STUDENT, {
        name: '합성 학생',
        studentId: '801030',
        department: '인공지능학부',
        phone: '1'.repeat(11),
        staffNumber: 'TEST-42',
      }),
    ).toThrow('교직원 번호 형식이 올바르지 않습니다.');
  });
});
