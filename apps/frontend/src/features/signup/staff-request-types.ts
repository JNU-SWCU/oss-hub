export type StaffAccessRequestStatus =
  'PENDING' | 'APPROVED' | 'REJECTED' | 'REVOKED';

export interface StaffAccessRequest {
  readonly requestedRole: 'STAFF';
  readonly status: StaffAccessRequestStatus;
  readonly requestedAt: string;
  readonly decidedAt: string | null;
  readonly rejectionReason: string | null;
}
