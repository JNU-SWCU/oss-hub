import { Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthConfig, HTTP_AUTH_KINDS } from '../platform/auth.config';
import {
  AuthSessionService,
  SESSION_MAX_AGE_SECONDS,
} from '../platform/auth-session.service';
import { AuthService, LoginHistoryService } from './auth.service';
import type { AuthUser, OptionalSessionRequest } from './http-auth.types';
import { SignupTokenService } from '../platform/signup-token.service';
import { DomainException } from '../platform/error-code.error';
import { AUTH_ERROR_CODES, AuthErrorCode } from './auth-error-code.error';
import { MemberSignupService } from '../users/member-signup.service';
import {
  CURRENT_CONSENT_POLICY,
  type ConsentPolicy,
} from '../users/consents.service';
import type {
  MemberSignupInput,
  MemberSignupOutcome,
} from '../users/member-signup.types';

export interface SignupContextView {
  readonly githubLogin: string;
  readonly avatarUrl: string | null;
  readonly mode: 'NEW' | 'REENTRY';
  readonly flowId: string;
  readonly expiresAt: string;
  readonly policy: ConsentPolicy;
}

const FLOW_COOKIE_MAX_AGE_SECONDS = 600;

export interface GithubCallbackQuery {
  readonly code: string | undefined;
  readonly state: string | undefined;
  readonly oauthError: string | undefined;
}

@Injectable()
export class AuthFlowService {
  private readonly logger = new Logger(AuthFlowService.name);

  constructor(
    private readonly authService: AuthService,
    private readonly config: AuthConfig,
    private readonly loginHistoryService: LoginHistoryService,
    private readonly authSessionService: AuthSessionService,
    private readonly signupTokens: SignupTokenService,
    private readonly signupService: MemberSignupService,
  ) {}

  startGithubLogin(prompt: 'select_account' | undefined, res: Response): void {
    const redirect = this.authService.buildAuthorizeRedirect(prompt);
    res.setHeader(
      'Set-Cookie',
      this.authSessionService.serializeCookie(
        this.authSessionService.flowCookieName(this.config.useSecureCookies),
        redirect.flowCookieValue,
        {
          maxAgeSeconds: FLOW_COOKIE_MAX_AGE_SECONDS,
          secure: this.config.useSecureCookies,
        },
      ),
    );
    res.redirect(302, redirect.url);
  }

  async completeGithubCallback(
    { code, state, oauthError }: GithubCallbackQuery,
    req: Request,
    res: Response,
  ): Promise<void> {
    const secure = this.config.useSecureCookies;
    this.setCallbackSecurityHeaders(res);
    const cookies = this.authSessionService.parseCookies(req.headers.cookie);
    const clearFlowCookie = this.authSessionService.serializeCookie(
      this.authSessionService.flowCookieName(secure),
      '',
      {
        maxAgeSeconds: 0,
        secure,
      },
    );

    if (oauthError || !code || !state) {
      this.redirectWithError(
        res,
        this.shouldClearFlowCookie(
          state,
          cookies[this.authSessionService.flowCookieName(secure)],
        )
          ? clearFlowCookie
          : undefined,
      );
      return;
    }

    try {
      const login = await this.authService.completeLogin({
        code,
        state,
        flowCookie: cookies[this.authSessionService.flowCookieName(secure)],
      });
      if (login.kind === 'SIGNUP') {
        res.setHeader('Set-Cookie', [
          clearFlowCookie,
          this.authSessionService.serializeClearedSessionCookie(secure),
          this.authSessionService.serializeSignupCookie(secure, login.token),
        ]);
        this.logger.log({ event: 'auth.signup.token_issued' });
        res.redirect(302, `${this.config.frontendUrl}/signup`);
        return;
      }
      if (login.kind === 'BLOCKED') {
        res.setHeader('Set-Cookie', [
          clearFlowCookie,
          this.authSessionService.serializeClearedSessionCookie(secure),
          this.authSessionService.serializeSignupCookie(secure),
        ]);
        this.redirectWithError(res);
        return;
      }
      const sessionToken = await this.authService.issueSession(login.user);
      await this.recordLoginHistory(login.user.id);
      res.setHeader('Set-Cookie', [
        clearFlowCookie,
        this.authSessionService.serializeSignupCookie(secure),
        this.authSessionService.serializeCookie(
          this.authSessionService.sessionCookieName(secure),
          sessionToken,
          {
            maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
            secure,
          },
        ),
      ]);
      res.redirect(302, this.config.frontendUrl);
    } catch (error) {
      this.logger.warn(
        `GitHub OAuth callback 실패: ${
          error instanceof Error ? error.name : 'UnknownError'
        } @ ${req.path}`,
      );

      this.redirectWithError(
        res,
        this.shouldClearFlowCookie(
          state,
          cookies[this.authSessionService.flowCookieName(secure)],
        )
          ? clearFlowCookie
          : undefined,
      );
    }
  }

  async getSignup(req: Request): Promise<SignupContextView> {
    const context = await this.requireSignup(req);
    return {
      githubLogin: context.login,
      avatarUrl: context.avatarUrl,
      mode: context.mode,
      flowId: context.fid,
      expiresAt: new Date(context.exp * 1000).toISOString(),
      policy: CURRENT_CONSENT_POLICY,
    };
  }

  async signup(
    req: Request,
    res: Response,
    input: MemberSignupInput,
  ): Promise<MemberSignupOutcome & { sessionIssued: boolean }> {
    const secure = this.config.useSecureCookies;
    const context = await this.requireSignup(req);
    try {
      const result = await this.signupService.register(context, input);
      this.authService.observePrivate(
        context.accessToken,
        result.githubId,
        context.login,
      );
      res.setHeader(
        'Set-Cookie',
        this.authSessionService.serializeSignupCookie(secure),
      );
      const outcome = {
        memberKind: result.memberKind,
        approvalStatus: result.approvalStatus,
      };
      try {
        const token = await this.authSessionService.issueSessionToken(
          this.config.sessionSecret,
          result.githubId,
          result.sessionVersion,
        );
        res.append(
          'Set-Cookie',
          this.authSessionService.serializeCookie(
            this.authSessionService.sessionCookieName(secure),
            token,
            { maxAgeSeconds: SESSION_MAX_AGE_SECONDS, secure },
          ),
        );
      } catch {
        this.logger.error('Session signing failed after signup commit');
        res.append(
          'Set-Cookie',
          this.authSessionService.serializeClearedSessionCookie(secure),
        );
        return { ...outcome, sessionIssued: false };
      }
      await this.recordLoginHistory(result.userId);
      return { ...outcome, sessionIssued: true };
    } catch (error) {
      if (
        error instanceof DomainException &&
        error.errorCode.code === 'ALREADY_MEMBER'
      ) {
        res.setHeader(
          'Set-Cookie',
          this.authSessionService.serializeSignupCookie(secure),
        );
      }
      throw error;
    }
  }

  private async requireSignup(req: Request) {
    const cookies = this.authSessionService.parseCookies(req.headers.cookie);
    const context = await this.signupTokens.read(
      cookies[
        this.authSessionService.signupCookieName(this.config.useSecureCookies)
      ],
    );
    if (!context) {
      this.logger.log({
        event: 'auth.signup.rejected',
        reason: 'TOKEN_INVALID',
      });
      throw new DomainException(
        AUTH_ERROR_CODES[AuthErrorCode.UNAUTHENTICATED],
      );
    }
    return context;
  }

  sessionUser(
    auth: OptionalSessionRequest['auth'],
    res: Response,
  ): AuthUser | undefined {
    switch (auth.kind) {
      case HTTP_AUTH_KINDS.ANONYMOUS:
        if (auth.hasSessionCookie) {
          this.clearSessionCookie(res);
        }
        return undefined;
      case HTTP_AUTH_KINDS.AUTHENTICATED:
        return auth.principal;
      default:
        return assertNeverHttpAuth(auth);
    }
  }

  async logout(
    auth: OptionalSessionRequest['auth'],
    res: Response,
  ): Promise<void> {
    const secure = this.config.useSecureCookies;
    res.setHeader('Set-Cookie', [
      this.authSessionService.serializeClearedSessionCookie(secure),
      this.authSessionService.serializeSignupCookie(secure),
    ]);
    switch (auth.kind) {
      case HTTP_AUTH_KINDS.ANONYMOUS:
        return;
      case HTTP_AUTH_KINDS.AUTHENTICATED:
        await this.authService.incrementSessionVersion(auth.principal.githubId);
        await this.recordLogoutHistory(auth.principal.githubId);
        return;
      default:
        return assertNeverHttpAuth(auth);
    }
  }

  private async recordLoginHistory(userId: string): Promise<void> {
    try {
      await this.loginHistoryService.recordLogin(userId);
    } catch (error) {
      this.logHistoryFailure('login', error);
    }
  }

  private async recordLogoutHistory(githubId: bigint): Promise<void> {
    try {
      const user = await this.authService.findMe(githubId);
      if (user !== null) {
        await this.loginHistoryService.recordLogout(user.id);
      }
    } catch (error) {
      this.logHistoryFailure('logout', error);
    }
  }

  private logHistoryFailure(action: 'login' | 'logout', error: unknown): void {
    this.logger.warn(
      `${action} history 기록 실패: ${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
  }

  private clearSessionCookie(res: Response): void {
    res.setHeader(
      'Set-Cookie',
      this.authSessionService.serializeClearedSessionCookie(
        this.config.useSecureCookies,
      ),
    );
  }

  private redirectWithError(res: Response, clearFlowCookie?: string): void {
    if (clearFlowCookie) {
      res.setHeader('Set-Cookie', clearFlowCookie);
    }
    res.redirect(302, `${this.config.frontendUrl}/?authError=1`);
  }

  private shouldClearFlowCookie(
    receivedState: string | undefined,
    flowCookie: string | undefined,
  ): boolean {
    if (!receivedState) {
      return false;
    }
    const flow = this.authSessionService.decodeFlowCookie(flowCookie);
    return (
      flow !== null &&
      this.authSessionService.isSameState(flow.state, receivedState)
    );
  }

  private setCallbackSecurityHeaders(res: Response): void {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'private, no-store');
  }
}

function assertNeverHttpAuth(auth: never): never {
  throw new TypeError(`Unexpected HTTP authentication kind: ${String(auth)}`);
}
