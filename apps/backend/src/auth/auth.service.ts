import { Injectable } from '@nestjs/common';
import type {
  LoginHistoryPage,
  ActiveAccountPrincipal,
  AuthLoginResult,
  AuthUser,
  GithubProfile,
} from './http-auth.types';
import { LOGIN_HISTORY_EVENTS, AuthConfig } from '../platform/auth.config';
import {
  LoginHistoryRepository,
  AuthRepository,
  type AuthUserRecord,
} from './auth.repository';
import { AccountStatus } from '@prisma/client';
import { DomainException } from '../platform/error-code.error';
import { AUTH_ERROR_CODES, AuthErrorCode } from './auth-error-code.error';
import { CollectionUserActivityService } from '../github/collection-user-activity.service';
import { UserProfileService } from '../users/user-profile.service';
import { AuthSessionService } from '../platform/auth-session.service';
import { SignupTokenService } from '../platform/signup-token.service';

@Injectable()
export class LoginHistoryService {
  constructor(private readonly repository: LoginHistoryRepository) {}

  async recordLogin(userId: string): Promise<void> {
    await this.repository.create(userId, LOGIN_HISTORY_EVENTS.LOGIN);
  }

  async recordLogout(userId: string): Promise<void> {
    await this.repository.create(userId, LOGIN_HISTORY_EVENTS.LOGOUT);
  }

  async findMine(
    userId: string,
    page: number,
    size: number,
  ): Promise<LoginHistoryPage> {
    return this.repository.findPage(userId, page, size);
  }
}

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';
const GITHUB_USER_EMAILS_URL = 'https://api.github.com/user/emails';
const GITHUB_API_VERSION = '2022-11-28';
const USER_AGENT = 'oss-hub-backend';
const UPSTREAM_TIMEOUT_MS = 10_000;
const GITHUB_OAUTH_SCOPE = 'read:user user:email';

export interface AuthorizeRedirect {
  url: string;
  flowCookieValue: string;
}

export interface CompleteLoginInput {
  code: string;
  state: string;
  flowCookie: string | undefined;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly config: AuthConfig,
    private readonly repository: AuthRepository,
    private readonly userProfileService: UserProfileService,
    private readonly authSessionService: AuthSessionService,
    private readonly userActivityService: CollectionUserActivityService,
    private readonly signupTokens: SignupTokenService,
  ) {}

  buildAuthorizeRedirect(prompt?: 'select_account'): AuthorizeRedirect {
    const oauth = this.config.requireOauth();
    const flow = this.authSessionService.createFlowState();
    const url = new URL(GITHUB_AUTHORIZE_URL);
    url.searchParams.set('client_id', oauth.clientId);
    url.searchParams.set('redirect_uri', oauth.callbackUrl);
    url.searchParams.set('scope', GITHUB_OAUTH_SCOPE);
    url.searchParams.set('state', flow.state);
    url.searchParams.set(
      'code_challenge',
      this.authSessionService.toCodeChallenge(flow.verifier),
    );
    url.searchParams.set('code_challenge_method', 'S256');
    if (prompt === 'select_account') {
      url.searchParams.set('prompt', prompt);
    }
    return {
      url: url.toString(),
      flowCookieValue: this.authSessionService.encodeFlowCookie(flow),
    };
  }

  async completeLogin(input: CompleteLoginInput): Promise<AuthLoginResult> {
    const flow = this.authSessionService.decodeFlowCookie(input.flowCookie);
    if (
      !flow ||
      !this.authSessionService.isSameState(flow.state, input.state)
    ) {
      throw new DomainException(
        AUTH_ERROR_CODES[AuthErrorCode.OAUTH_FLOW_INVALID],
      );
    }
    const accessToken = await this.exchangeCode(input.code, flow.verifier);
    const profile = await this.fetchProfile(accessToken);
    const user = await this.repository.findByGithubId(profile.githubId);
    if (user?.accountStatus === AccountStatus.ACTIVE) {
      const refreshed = await this.repository.refreshIdentity(
        profile,
        user.sessionVersion,
      );
      if (!refreshed) return { kind: 'BLOCKED' };
      this.observePrivate(accessToken, profile.githubId, profile.login);
      return { kind: 'MEMBER', user: this.toAuthUser(refreshed) };
    }
    if (user && user.memberKind !== null) return { kind: 'BLOCKED' };
    const token = await this.signupTokens.issue({
      ...profile,
      githubId: profile.githubId.toString(),
      accessToken,
      ...(user
        ? { mode: 'REENTRY', uid: user.id, sv: user.sessionVersion }
        : { mode: 'NEW' }),
    });
    return { kind: 'SIGNUP', token };
  }

  observePrivate(accessToken: string, githubId: bigint, login: string): void {
    void this.userActivityService.observePrivate(accessToken, githubId, login);
  }

  async issueSession(user: AuthUser): Promise<string> {
    if (user.accountStatus !== AccountStatus.ACTIVE) {
      throw new DomainException(
        AUTH_ERROR_CODES[AuthErrorCode.UNAUTHENTICATED],
      );
    }
    return this.authSessionService.issueSessionToken(
      this.config.sessionSecret,
      user.githubId,
      user.sessionVersion,
    );
  }

  async getMe(githubId: bigint): Promise<ActiveAccountPrincipal> {
    const principal = await this.findActivePrincipal(githubId);
    if (principal === null) {
      throw new DomainException(
        AUTH_ERROR_CODES[AuthErrorCode.UNAUTHENTICATED],
      );
    }
    return principal;
  }

  async findActivePrincipal(
    githubId: bigint,
  ): Promise<ActiveAccountPrincipal | null> {
    const user = await this.repository.findByGithubId(githubId);
    if (user?.accountStatus !== AccountStatus.ACTIVE) {
      return null;
    }
    return { ...this.toAuthUser(user), accountStatus: AccountStatus.ACTIVE };
  }

  async findMe(githubId: bigint): Promise<AuthUser | null> {
    const user = await this.repository.findByGithubId(githubId);
    return user ? this.toAuthUser(user) : null;
  }

  private toAuthUser(record: AuthUserRecord): AuthUser {
    return {
      id: record.id,
      githubId: record.githubId,
      nickname: record.nickname,
      name: record.name,
      avatarUrl: record.avatarUrl,
      accountStatus: record.accountStatus,
      sessionVersion: record.sessionVersion,
      memberKind: record.memberKind,
      hasAdminAccess: record.hasAdminAccess,
      hasStaffAccess: this.userProfileService.hasStaffAccess(record),
      isProfileComplete:
        record.profileCreatedAt !== null &&
        record.memberKind !== null &&
        this.userProfileService.isCompleteProfileFields(
          record,
          record.memberKind,
        ),
    };
  }

  async incrementSessionVersion(githubId: bigint): Promise<void> {
    await this.repository.incrementSessionVersion(githubId);
  }

  private async exchangeCode(code: string, verifier: string): Promise<string> {
    const oauth = this.config.requireOauth();
    const response = await fetch(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        code,
        redirect_uri: oauth.callbackUrl,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`GitHub code 교환 실패 (HTTP ${response.status})`);
    }
    const body = (await response.json()) as Record<string, unknown>;
    const accessToken = body.access_token;
    if (typeof accessToken !== 'string' || accessToken.length === 0) {
      throw new Error('GitHub code 교환 응답에 access_token이 없습니다.');
    }
    return accessToken;
  }

  private async fetchProfile(accessToken: string): Promise<GithubProfile> {
    const response = await fetch(GITHUB_USER_URL, {
      headers: this.githubApiHeaders(accessToken),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`GitHub 프로필 조회 실패 (HTTP ${response.status})`);
    }
    const body = (await response.json()) as Record<string, unknown>;
    if (typeof body.id !== 'number' || typeof body.login !== 'string') {
      throw new Error('GitHub 프로필 응답 형식이 올바르지 않습니다.');
    }
    const email = await this.fetchPrimaryEmail(accessToken);
    return {
      githubId: BigInt(body.id),
      login: body.login,
      name: typeof body.name === 'string' ? body.name : null,
      avatarUrl: typeof body.avatar_url === 'string' ? body.avatar_url : null,
      email,
    };
  }

  private async fetchPrimaryEmail(accessToken: string): Promise<string | null> {
    const response = await fetch(GITHUB_USER_EMAILS_URL, {
      headers: this.githubApiHeaders(accessToken),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!response.ok) {
      return null;
    }
    const body: unknown = await response.json();
    if (!Array.isArray(body)) {
      return null;
    }
    const emails = body.flatMap((entry) => {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        typeof (entry as { email?: unknown }).email !== 'string' ||
        typeof (entry as { primary?: unknown }).primary !== 'boolean' ||
        typeof (entry as { verified?: unknown }).verified !== 'boolean'
      ) {
        return [];
      }
      const row = entry as {
        email: string;
        primary: boolean;
        verified: boolean;
      };
      return [
        {
          email: row.email,
          primary: row.primary,
          verified: row.verified,
        },
      ];
    });
    return this.authSessionService.selectGithubPrimaryEmail(emails);
  }

  private githubApiHeaders(accessToken: string): Record<string, string> {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': USER_AGENT,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
    };
  }
}
