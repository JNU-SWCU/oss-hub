'use client';

import { useCallback, useMemo } from 'react';
import { useSession } from '@/features/auth/use-session';
import { useStaffAccessRequestQuery } from '@/features/signup/staff-request-queries';
import type { StaffAccessRequestStatus } from '@/features/signup/staff-request-types';
import {
  EMPTY_MEMBER_ACCESS,
  memberSurfaces,
  type MemberAccess,
} from './member-access';
import { useOptionalSharedSessionRole } from './session-role-context';

export type SessionStatus =
  'loading' | 'error' | 'anonymous' | 'unassigned' | 'assigned';

function hasUsableSurface(user: MemberAccess): boolean {
  return memberSurfaces(user).length > 0;
}

export interface SessionRoleState extends MemberAccess {
  readonly status: SessionStatus;
  readonly staffAccessRequestStatus: StaffAccessRequestStatus | null;

  readonly staffAccessRequestRejectionReason: string | null;

  readonly isProfileComplete: boolean;
}

export interface SessionRoleResult extends SessionRoleState {
  retry: () => void;
}

const LOADING: SessionRoleState = {
  status: 'loading',
  ...EMPTY_MEMBER_ACCESS,
  staffAccessRequestStatus: null,
  staffAccessRequestRejectionReason: null,
  isProfileComplete: false,
};
const ERROR: SessionRoleState = {
  status: 'error',
  ...EMPTY_MEMBER_ACCESS,
  staffAccessRequestStatus: null,
  staffAccessRequestRejectionReason: null,
  isProfileComplete: false,
};
const ANONYMOUS: SessionRoleState = {
  status: 'anonymous',
  ...EMPTY_MEMBER_ACCESS,
  staffAccessRequestStatus: null,
  staffAccessRequestRejectionReason: null,
  isProfileComplete: false,
};

function useOwnedSessionRole(enabled: boolean): SessionRoleResult {
  const session = useSession();

  const staffSubject =
    enabled &&
    session.status === 'authenticated' &&
    session.user !== null &&
    session.user.memberKind === 'STAFF' &&
    !hasUsableSurface(session.user)
      ? session.user.nickname
      : null;

  const staffRequest = useStaffAccessRequestQuery(staffSubject);
  const { refetch } = staffRequest;
  const retry = useCallback(() => {
    if (staffSubject !== null) void refetch();
    session.retry();
  }, [staffSubject, refetch, session]);

  const state = useMemo<SessionRoleState>(() => {
    switch (session.status) {
      case 'loading':
        return LOADING;
      case 'error':
        return ERROR;
      case 'anonymous':
        return ANONYMOUS;
      case 'authenticated': {
        const user = session.user;
        if (user === null) return LOADING;
        if (hasUsableSurface(user)) {
          return {
            status: 'assigned',
            memberKind: user.memberKind,
            hasStaffAccess: user.hasStaffAccess,
            hasAdminAccess: user.hasAdminAccess,
            staffAccessRequestStatus: null,
            staffAccessRequestRejectionReason: null,
            isProfileComplete: user.isProfileComplete,
          };
        }
        if (user.memberKind !== 'STAFF') return ERROR;
        if (staffSubject === null) return LOADING;
        switch (staffRequest.status) {
          case 'pending':
            return LOADING;
          case 'error':
            return ERROR;
          case 'success':
            return {
              status: 'unassigned',
              memberKind: user.memberKind,
              hasStaffAccess: user.hasStaffAccess,
              hasAdminAccess: user.hasAdminAccess,
              staffAccessRequestStatus: staffRequest.data?.status ?? null,
              staffAccessRequestRejectionReason:
                staffRequest.data?.status === 'REJECTED'
                  ? (staffRequest.data.rejectionReason ?? null)
                  : null,
              isProfileComplete: user.isProfileComplete,
            };
          default: {
            const exhaustive: never = staffRequest;
            return exhaustive;
          }
        }
      }
      default: {
        const exhaustive: never = session.status;
        return exhaustive;
      }
    }
  }, [staffRequest, staffSubject, session.status, session.user]);

  return useMemo(() => ({ ...state, retry }), [retry, state]);
}

export function useIndependentSessionRole(): SessionRoleResult {
  return useOwnedSessionRole(true);
}

export function useSessionRole(): SessionRoleResult {
  const shared = useOptionalSharedSessionRole();
  const owned = useOwnedSessionRole(shared === null);
  return shared ?? owned;
}
