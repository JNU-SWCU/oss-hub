import { createConsentRequest } from '@/lib/consent-policy';
import {
  normalizeProfileText,
  staffNumberError,
  type ProfileMemberKind,
} from '@/lib/profile/profile-requirements';
import { toCompleteProfileRequest } from '@/lib/profile/profile-state';
import type { ProfileFormValues } from '@/lib/profile/types';
import { ApiError } from '@/lib/api-client';
import type { SignupContext, SignupRequest, SignupResult } from './types';

export const INITIAL_SIGNUP_PROFILE: ProfileFormValues = {
  name: '',
  studentId: '',
  savedStudentId: '',
  phone: '',
  departmentType: 'DEPARTMENT',
  departmentOption: '',
  otherDepartment: '',
  programOfficeName: '',
};

export function signupConsent(
  policy: SignupContext['policy'],
  acceptedKeys: ReadonlySet<string>,
) {
  return createConsentRequest(
    { policyVersion: policy.version, requiredItems: policy.items },
    acceptedKeys,
  );
}

export function buildSignupRequest(
  context: SignupContext,
  memberKind: ProfileMemberKind | null,
  values: ProfileFormValues,
  acceptedKeys: ReadonlySet<string>,
  staffNumber = '',
): SignupRequest | null {
  if (!memberKind || staffNumberError(staffNumber, memberKind)) return null;
  const profile = toCompleteProfileRequest(
    memberKind === 'STAFF' ? { ...values, studentId: '', phone: '' } : values,
    memberKind,
  );
  const consent = signupConsent(context.policy, acceptedKeys);
  if (!profile || !consent) return null;
  const { studentId, phone, ...common } = profile;
  const normalizedStaffNumber = normalizeProfileText(staffNumber);
  return {
    ...common,
    ...(memberKind === 'STAFF' && normalizedStaffNumber
      ? { staffNumber: normalizedStaffNumber }
      : {}),
    ...(memberKind === 'STUDENT' ? { studentId, phone } : {}),
    ...consent,
    flowId: context.flowId,
    memberKind,
  };
}

export function signupDestination(
  result: SignupResult,
): '/dashboard' | '/signup/pending' {
  return result.approvalStatus === 'PENDING' ? '/signup/pending' : '/dashboard';
}

export function signupError(error: unknown) {
  if (!(error instanceof ApiError)) return 'unknown';
  const { status, code } = error.problem;
  if (status === 401) return 'expired';
  if (status === 400) return 'invalid';
  if (status !== 409) return 'unknown';
  switch (code) {
    case 'SIGNUP_CONTEXT_CHANGED':
      return 'context-changed';
    case 'POLICY_VERSION_CHANGED':
      return 'policy-changed';
    case 'ALREADY_MEMBER':
      return 'already-member';
    case 'STUDENT_ID_TAKEN':
      return 'student-id-taken';
    default:
      return 'unknown';
  }
}
