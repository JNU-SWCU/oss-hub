import { SIGNUP_FLOW_PATHS } from './signup-routes';
import type { SessionRoleState } from './use-session-role';

export type SignupCompletionState = Pick<
  SessionRoleState,
  'status' | 'isProfileComplete'
>;

export function isSignupComplete(state: SignupCompletionState): boolean {
  return (
    (state.status === 'assigned' || state.status === 'unassigned') &&
    state.isProfileComplete
  );
}

export function shouldShowAccountSlot(
  state: SignupCompletionState,
  pathname: string,
): boolean {
  return (
    state.status === 'anonymous' ||
    isSignupComplete(state) ||
    SIGNUP_FLOW_PATHS.has(pathname)
  );
}
