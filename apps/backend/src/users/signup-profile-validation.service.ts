import { Injectable } from '@nestjs/common';
import { DomainException } from '../platform/error-code.error';
import { SystemErrorCode } from '../platform/system-error-code.error';
import type {
  PatchUserProfileInput,
  UserProfileRecord,
} from './profile-validation.config';
import { DepartmentType, MemberKind } from './user-contract.config';
import { UserProfileService } from './user-profile.service';
import type { CompleteUserProfileInput } from './users.repository';

@Injectable()
export class SignupProfileValidationService {
  constructor(private readonly profile: UserProfileService) {}

  validate(
    user: UserProfileRecord,
    input: PatchUserProfileInput,
  ): CompleteUserProfileInput {
    if (input.staffNumber !== undefined) {
      throw this.invalidProfile(
        '교직원 번호는 가입 완료 후 수정할 수 있습니다.',
      );
    }
    const memberKind = user.selectedMemberKind ?? user.memberKind ?? null;
    if (memberKind === null) {
      throw this.invalidProfile('회원 유형을 먼저 선택해 주세요.');
    }
    const name = this.profile.normalizeProfileText(input.name);
    if (!this.profile.isValidUserName(name)) {
      throw this.invalidProfile('이름 형식이 올바르지 않습니다.');
    }
    const { department, departmentType } = this.resolveProfileDepartment(
      user,
      input,
    );
    this.requireAllowedDepartmentType(memberKind, departmentType);
    const isApprovedStaff =
      memberKind === MemberKind.STAFF && user.approvalStatus === 'APPROVED';

    return {
      name,
      studentId: this.completionStudentId(memberKind, user, input),
      department,
      ...this.completionPhone(memberKind, user, input),
      memberKind,
      departmentType,
      requestsStaffAccess: memberKind === MemberKind.STAFF && !isApprovedStaff,
    };
  }

  private completionStudentId(
    memberKind: MemberKind,
    user: UserProfileRecord,
    input: PatchUserProfileInput,
  ): string | null {
    switch (memberKind) {
      case MemberKind.STUDENT: {
        const studentId = input.studentId ?? user.studentId;
        const valid =
          studentId !== null &&
          (input.studentId === undefined
            ? this.profile.isStoredStudentId(studentId)
            : this.profile.isValidStudentId(studentId));
        if (!valid) {
          throw this.invalidProfile('학생 가입에는 학번이 필요합니다.');
        }
        return studentId;
      }
      case MemberKind.STAFF:
        if (input.studentId !== undefined) {
          throw this.invalidProfile('학번은 학생만 저장할 수 있습니다.');
        }
        return null;
    }
  }

  private completionPhone(
    memberKind: MemberKind,
    user: UserProfileRecord,
    input: PatchUserProfileInput,
  ): { readonly phone?: string } {
    const phone = this.resolveProfilePhone(input);
    if (
      memberKind === MemberKind.STUDENT &&
      phone.phone === undefined &&
      (user.phone === null || user.phone === undefined)
    ) {
      throw this.invalidProfile('학생 가입에는 연락처가 필요합니다.');
    }
    return phone;
  }

  resolveProfilePhone(input: PatchUserProfileInput): {
    readonly phone?: string;
  } {
    if (input.phone === undefined) {
      return {};
    }
    if (!this.profile.isValidPhone(input.phone)) {
      throw this.invalidProfile('연락처 형식이 올바르지 않습니다.');
    }
    return { phone: input.phone };
  }

  resolveProfileDepartment(
    user: UserProfileRecord,
    input: PatchUserProfileInput,
  ): { readonly department: string; readonly departmentType: DepartmentType } {
    if (input.department === undefined) {
      throw this.invalidProfile(
        input.departmentType === undefined
          ? '소속을 입력해 주세요.'
          : '소속 유형과 이름을 하나의 형식으로 보내 주세요.',
      );
    }
    const department = this.profile.normalizeProfileText(input.department);
    if (!this.profile.isValidDepartment(department)) {
      throw this.invalidProfile('소속 형식이 올바르지 않습니다.');
    }
    return {
      department,
      departmentType:
        input.departmentType ??
        user.departmentType ??
        DepartmentType.DEPARTMENT,
    };
  }

  requireAllowedDepartmentType(
    memberKind: MemberKind,
    departmentType: DepartmentType,
  ): void {
    switch (memberKind) {
      case MemberKind.STUDENT:
        if (departmentType !== DepartmentType.DEPARTMENT) {
          throw this.invalidProfile('학생 소속은 학과여야 합니다.');
        }
        return;
      case MemberKind.STAFF:
        return;
    }
  }

  invalidProfile(message: string): DomainException {
    return new DomainException({
      code: SystemErrorCode.VALIDATION_FAILED,
      status: 400,
      message,
    });
  }
}
