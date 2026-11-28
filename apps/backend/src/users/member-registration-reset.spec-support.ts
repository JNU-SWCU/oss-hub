import type { MemberRegistrationResetTarget } from './member-registration-reset.repository';

type ResetRow = MemberRegistrationResetTarget & { sessionVersion: number };

export function buildRow(overrides: Partial<ResetRow> = {}): ResetRow {
  return {
    id: 'target',
    githubId: 424242n,
    nickname: 'synthetic-login',
    accountStatus: 'DEACTIVATED',
    sessionVersion: 0,
    type: null,
    phone: null,
    name: null,
    studentId: null,
    staffNumber: null,
    department: null,
    departmentType: null,
    profileCreatedAt: null,
    profileUpdatedAt: null,
    approvalStatus: 'NOT_REQUIRED',
    approvalRequestId: null,
    approvalRequestedAt: null,
    approvalDecidedAt: null,
    approvalDecidedById: null,
    approvalReason: null,
    admin: null,
    ...(overrides.type == null ? {} : { accountStatus: 'ACTIVE' }),
    ...overrides,
  };
}
