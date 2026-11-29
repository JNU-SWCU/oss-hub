import type { PatchUserProfileInput } from './profile-validation.config';
import type { DepartmentType, MemberKind } from './user-contract.config';

export type SignupProfile = {
  memberKind: MemberKind;
  name: string;
  department: string;
  departmentType: DepartmentType;
  studentId: string | null;
  phone?: string;
  staffNumber: string | null;
};

export type MemberSignupInput = PatchUserProfileInput & {
  flowId: string;
  memberKind: MemberKind;
  policyVersion: string;
  acceptedItems: string[];
};

export type MemberSignupOutcome = {
  memberKind: MemberKind;
  approvalStatus: 'NOT_REQUIRED' | 'PENDING';
};
