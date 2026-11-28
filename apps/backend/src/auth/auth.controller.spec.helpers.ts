import type { MemberSignupService } from '../users/member-signup.service';
import type { SignupTokenService } from '../platform/signup-token.service';
import { MemberKind } from '../users/user-contract.config';
import { AuthFlowService } from './auth-flow.service';
import { AccountStatus } from '@prisma/client';
import type { Request, Response } from 'express';
import { AuthConfig } from '../platform/auth.config';
import { AuthController } from './auth.controller';
import { AuthService, LoginHistoryService } from './auth.service';
import { AuthUser } from './http-auth.types';
import { AuthSessionService } from '../platform/auth-session.service';
export const syntheticUser: AuthUser = {
  id: 'synthetic-id',
  githubId: 424242n,
  nickname: 'synthetic-login',
  name: null,
  avatarUrl: null,
  accountStatus: AccountStatus.ACTIVE,
  sessionVersion: 0,
  memberKind: null,
  hasStaffAccess: false,
  hasAdminAccess: false,
  isProfileComplete: false,
};
const syntheticOnboardedUser: AuthUser = {
  ...syntheticUser,
  memberKind: MemberKind.STUDENT,
  isProfileComplete: true,
};
export const recordLogin = jest.fn();
export function createResponse(): Response & {
  setHeader: jest.Mock;
  redirect: jest.Mock;
} {
  return {
    setHeader: jest.fn(),
    redirect: jest.fn(),
  } as unknown as Response & {
    setHeader: jest.Mock;
    redirect: jest.Mock;
  };
}
export function createController(
  serviceOverrides: Partial<AuthService> = {},
): AuthController {
  const service = {
    completeLogin: jest
      .fn()
      .mockResolvedValue({ user: syntheticOnboardedUser, kind: 'MEMBER' }),
    issueSession: jest.fn().mockResolvedValue('synthetic-session'),
    ...serviceOverrides,
  } as unknown as AuthService;
  const config = {
    frontendUrl: 'https://oss.example',
    useSecureCookies: true,
  } as AuthConfig;
  return new AuthController(
    new AuthFlowService(
      service,
      config,
      {
        recordLogin,
      } as unknown as LoginHistoryService,
      new AuthSessionService(),
      {} as SignupTokenService,
      {} as MemberSignupService,
    ),
  );
}
export function requestWithCookie(cookie?: string): Request {
  return {
    headers: { cookie },
    path: '/api/v1/auth/github/callback',
  } as Request;
}
