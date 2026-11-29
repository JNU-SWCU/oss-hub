'use client';

import { redirect } from 'next/navigation';
import { StaffAccessRequestScreen } from '@/features/signup/components/staff-access-request-screen';
import { LoginRequiredNotice } from '../../_shell/login-required-notice';
import { SessionError } from '../../_shell/session-error';
import { useSessionRole } from '../../_shell/use-session-role';

export function StaffAccessRequestRoute() {
  const state = useSessionRole();
  if (state.status === 'loading')
    return <p role="status">승인 상태를 확인하는 중…</p>;
  if (state.status === 'anonymous') return <LoginRequiredNotice />;
  if (state.status === 'error' || !state.isProfileComplete)
    return <SessionError onRetry={state.retry} />;
  if (state.status === 'assigned') redirect('/dashboard');
  if (!state.staffAccessRequestStatus)
    return <SessionError onRetry={state.retry} />;
  return (
    <StaffAccessRequestScreen
      staffAccessRequestStatus={state.staffAccessRequestStatus}
      staffAccessRequestRejectionReason={
        state.staffAccessRequestRejectionReason
      }
      onRefresh={state.retry}
    />
  );
}
