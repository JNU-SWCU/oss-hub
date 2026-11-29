import { describe, expect, it } from 'vitest';
import {
  isSignupComplete,
  shouldShowAccountSlot,
  type SignupCompletionState,
} from './signup-completion';
import { SIGNUP_FLOW_PATHS } from './signup-routes';

const OUTSIDE = '/programs';

const INSIDE = '/signup';

function state(
  overrides: Partial<SignupCompletionState> = {},
): SignupCompletionState {
  return {
    status: 'unassigned',
    isProfileComplete: false,
    ...overrides,
  };
}

describe('isSignupComplete', () => {
  it.each(['assigned', 'unassigned'] as const)(
    'requires a complete profile for %s members regardless of approval',
    (status) => {
      expect(isSignupComplete(state({ status, isProfileComplete: true }))).toBe(
        true,
      );
      expect(
        isSignupComplete(state({ status, isProfileComplete: false })),
      ).toBe(false);
    },
  );

  it.each(['loading', 'error', 'anonymous'] as const)(
    'does not treat %s as a member',
    (status) => {
      expect(isSignupComplete(state({ status }))).toBe(false);
    },
  );
});

describe('shouldShowAccountSlot', () => {
  it('가입을 마치지 않은 사람은 가입 화면 밖에서 계정 표식을 내지 않는다', () => {
    expect(shouldShowAccountSlot(state(), OUTSIDE)).toBe(false);
  });

  it('가입을 마치지 않은 사람도 가입 화면 안에서는 계정 표식을 본다', () => {
    expect(shouldShowAccountSlot(state(), INSIDE)).toBe(true);
  });

  it.each([...SIGNUP_FLOW_PATHS])(
    '가입 절차 화면 %s에서는 계정 표식을 낸다',
    (pathname) => {
      expect(shouldShowAccountSlot(state(), pathname)).toBe(true);
    },
  );

  it('프로필을 마치지 않은 배정 사용자도 가입 화면 밖에서는 표식을 잃는다', () => {
    expect(
      shouldShowAccountSlot(
        state({ status: 'assigned', isProfileComplete: false }),
        OUTSIDE,
      ),
    ).toBe(false);
  });

  it('가입을 마친 사용자는 어느 화면에서나 계정을 본다', () => {
    expect(
      shouldShowAccountSlot(
        state({ status: 'assigned', isProfileComplete: true }),
        OUTSIDE,
      ),
    ).toBe(true);
  });

  it('비로그인 방문자의 슬롯은 그대로 둔다', () => {
    expect(shouldShowAccountSlot(state({ status: 'anonymous' }), OUTSIDE)).toBe(
      true,
    );
  });

  it('랜딩은 가입 절차 화면이 아니다', () => {
    expect(shouldShowAccountSlot(state(), '/')).toBe(false);
  });
});
