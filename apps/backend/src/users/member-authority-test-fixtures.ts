import { type UserProfileRecord } from './profile-validation.config';
export function profileRecord(
  id: string,
  profile: Partial<UserProfileRecord> & {
    readonly hasStaffAccess?: boolean;
  } = {},
): UserProfileRecord {
  const { hasStaffAccess = false, ...raw } = profile;
  const kind =
    raw.memberKind === undefined
      ? (raw.selectedMemberKind ?? 'STUDENT')
      : raw.memberKind;
  return {
    id,
    githubId: 4242n,
    githubLogin: id,
    selectedMemberKind: kind,
    memberKind: kind,
    departmentType: null,
    hasAdminAccess: false,
    name: null,
    studentId: null,
    staffNumber: null,
    department: null,
    phone: null,
    profileCreatedAt: raw.name == null ? null : new Date('2026-01-01'),
    approvalStatus: hasStaffAccess
      ? 'APPROVED'
      : kind === 'STAFF'
        ? 'PENDING'
        : 'NOT_REQUIRED',
    approvalRequestId: null,
    ...raw,
  };
}
