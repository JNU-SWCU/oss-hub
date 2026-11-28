import type { ConsentRequiredItem } from '@/lib/consent-policy';
import type { ProfileMemberKind } from '@/lib/profile/profile-requirements';

export interface SignupContext {
  readonly githubLogin: string;
  readonly avatarUrl: string | null;
  readonly mode: 'NEW' | 'REENTRY';
  readonly flowId: string;
  readonly policy: {
    readonly version: string;
    readonly items: readonly ConsentRequiredItem[];
  };
  readonly expiresAt: string;
}

export interface SignupRequest {
  readonly flowId: string;
  readonly memberKind: ProfileMemberKind;
  readonly name: string;
  readonly department: string;
  readonly departmentType?: 'DEPARTMENT' | 'PROGRAM_OFFICE';
  readonly studentId?: string;
  readonly phone?: string;
  readonly staffNumber?: string;
  readonly policyVersion: string;
  readonly acceptedItems: readonly string[];
}

export interface SignupResult {
  readonly memberKind: ProfileMemberKind;
  readonly approvalStatus: 'PENDING' | 'NOT_REQUIRED';
  readonly sessionIssued: boolean;
}
