import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthConfig } from '../platform/auth.config';
import { AuthSessionService } from '../platform/auth-session.service';
import { OriginGuard } from '../platform/origin.guard';
import { ProblemDetailFilter } from '../platform/problem-detail.filter';
import { SignupTokenService } from '../platform/signup-token.service';
import { CURRENT_CONSENT_POLICY } from '../users/consents.service';
import { ConsentRequiredItemResponseDto } from '../users/dto/consent-current-response.dto';
import { MemberSignupService } from '../users/member-signup.service';
import { MemberSignupRepository } from '../users/member-signup.repository';
import { RequiredConsentService } from '../users/required-consent.service';
import { SignupProfileValidationService } from '../users/signup-profile-validation.service';
import { UserProfileService } from '../users/user-profile.service';
import { AuthController } from './auth.controller';
import { AuthFlowService } from './auth-flow.service';
import { AuthService, LoginHistoryService } from './auth.service';
import { LoginHistoryController } from './login-history.controller';
import { GLOBAL_AUTHENTICATION_GUARD_PROVIDERS } from '../../test/global-authentication-guard.fixture';
import { STATELESS_PROVIDERS } from '../../test/stateless-providers.fixture';

const allowedOrigin = 'https://frontend.test';
const sessionSecret = new Uint8Array(32).fill(18);
const signups = new SignupTokenService({ sessionSecret } as AuthConfig);
const session = new AuthSessionService();
const repository = { register: jest.fn() };
const recordLogin = jest.fn();
const observePrivate = jest.fn();
const context = {
  mode: 'NEW',
  githubId: '54321',
  login: 'synthetic-login',
  name: 'Private Name',
  email: 'private@example.test',
  avatarUrl: null,
  accessToken: 'private-credential',
} as const;
const body = {
  memberKind: 'STUDENT',
  name: '이름',
  department: '학과',
  studentId: '900001',
  phone: '00012345678',
  policyVersion: CURRENT_CONSENT_POLICY.policyVersion,
  acceptedItems: CURRENT_CONSENT_POLICY.requiredItems.map(({ key }) => key),
};
let app: INestApplication;
let url: string;
let cookie: string;
let flowId: string;

beforeAll(async () => {
  const module = await Test.createTestingModule({
    controllers: [AuthController, LoginHistoryController],
    providers: [
      ...STATELESS_PROVIDERS,
      ...GLOBAL_AUTHENTICATION_GUARD_PROVIDERS,
      AuthFlowService,
      AuthSessionService,
      SignupTokenService,
      OriginGuard,
      MemberSignupService,
      RequiredConsentService,
      SignupProfileValidationService,
      UserProfileService,
      {
        provide: AuthConfig,
        useValue: { allowedOrigin, sessionSecret, useSecureCookies: true },
      },
      { provide: AuthService, useValue: { observePrivate } },
      { provide: LoginHistoryService, useValue: { recordLogin } },
      { provide: MemberSignupRepository, useValue: repository },
    ],
  }).compile();
  app = module.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new ProblemDetailFilter());
  await app.listen(0, '127.0.0.1');
  url = `${await app.getUrl()}/api/v1/auth/signup`;
  const token = await signups.issue(context);
  cookie = `${session.signupCookieName(true)}=${token}`;
  const claims = await signups.read(token);
  if (!claims) throw new Error('Expected valid signup token');
  flowId = claims.fid;
});

afterAll(async () => app?.close());
beforeEach(() => jest.resetAllMocks());

function post(
  headers: HeadersInit = { origin: allowedOrigin },
  patch: Record<string, unknown> = {},
) {
  return fetch(url, {
    method: 'POST',
    headers: {
      connection: 'close',
      cookie,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ ...body, flowId, ...patch }),
  });
}

it('returns just the public context and current policy, with no cache or credential fields', async () => {
  const response = await fetch(url, {
    headers: { cookie, connection: 'close' },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({
    githubLogin: context.login,
    avatarUrl: null,
    mode: 'NEW',
    flowId,
    expiresAt: expect.any(String) as unknown,
    policy: {
      version: CURRENT_CONSENT_POLICY.policyVersion,
      items: CURRENT_CONSENT_POLICY.requiredItems.map((item) =>
        ConsentRequiredItemResponseDto.from(item),
      ),
    },
  });
});

it('rejects an absent, invalid, or session-shaped signup cookie', async () => {
  const sessionToken = await session.issueSessionToken(
    sessionSecret,
    54321n,
    0,
  );
  for (const header of [
    '',
    `${session.signupCookieName(true)}=invalid`,
    `${session.signupCookieName(true)}=${sessionToken}`,
    `${session.sessionCookieName(true)}=${sessionToken}`,
  ]) {
    const response = await fetch(url, {
      headers: { cookie: header, connection: 'close' },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  }
});

it('does not accept a signup cookie on a member-only route', async () => {
  const response = await fetch(
    `${await app.getUrl()}/api/v1/users/me/login-history`,
    {
      headers: { cookie, connection: 'close' },
    },
  );
  expect(response.status).toBe(401);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
});

it('uses the account bound to the signup context even when a member session cookie is also present', async () => {
  const memberSession = await session.issueSessionToken(
    sessionSecret,
    11111n,
    0,
  );
  const response = await fetch(url, {
    headers: {
      cookie: `${session.sessionCookieName(true)}=${memberSession}; ${cookie}`,
      connection: 'close',
    },
  });
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    githubLogin: context.login,
    flowId,
  });
});

it.each([
  [{ origin: 'https://other.frontend.test' }],
  [{ origin: 'null', referer: `${allowedOrigin}/signup` }],
  [{}],
] as const)('fails closed for Origin headers %p', async (headers) => {
  const response = await post(headers);
  expect(response.status).toBe(403);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(repository.register).not.toHaveBeenCalled();
});

it.each([
  [{ flowId: 'older-flow' }, 409, 'SIGNUP_CONTEXT_CHANGED'],
  [{ policyVersion: 'old-policy' }, 409, 'POLICY_VERSION_CHANGED'],
  [{ acceptedItems: body.acceptedItems.slice(1) }, 400, 'SYS_003'],
  [
    { acceptedItems: body.acceptedItems.map(() => body.acceptedItems[0]) },
    400,
    'SYS_003',
  ],
  [{ phone: null }, 400, 'SYS_003'],
  [{ phone: undefined }, 400, 'SYS_003'],
  [{ studentId: undefined }, 400, 'SYS_003'],
] as const)(
  'rejects invalid signup input %p without clearing the cookie',
  async (patch, status, code) => {
    const response = await post(undefined, patch);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(repository.register).not.toHaveBeenCalled();
    expect(observePrivate).not.toHaveBeenCalled();
  },
);

it('sets the member session only after commit and starts collection even if login history fails', async () => {
  const calls: string[] = [];
  repository.register.mockImplementation(async () => {
    await Promise.resolve();
    calls.push('commit');
    return {
      kind: 'registered',
      userId: 'signup-user',
      githubId: 54321n,
      sessionVersion: 3,
      memberKind: 'STUDENT',
      approvalStatus: 'NOT_REQUIRED',
    };
  });
  observePrivate.mockImplementation(() => calls.push('collection'));
  recordLogin.mockImplementation(() => {
    calls.push('history');
    throw new Error('history unavailable');
  });
  const response = await post({ referer: `${allowedOrigin}/signup` });
  expect(response.status).toBe(201);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({
    memberKind: 'STUDENT',
    approvalStatus: 'NOT_REQUIRED',
    sessionIssued: true,
  });
  expect(calls).toEqual(['commit', 'collection', 'history']);
  expect(observePrivate).toHaveBeenCalledWith(
    context.accessToken,
    54321n,
    context.login,
  );
  const cookies = response.headers.getSetCookie();
  expect(cookies).toContain(
    '__Host-oss_signup=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
  );
  const sessionToken = cookies
    .find((entry) => entry.startsWith('__Host-oss_session='))
    ?.split(';')[0]
    ?.split('=')[1];
  expect(sessionToken).toBeDefined();
  if (!sessionToken) throw new Error('Expected member session cookie');
  await expect(
    session.verifySessionToken(sessionSecret, sessionToken),
  ).resolves.toEqual({ githubId: 54321n, sessionVersion: 3 });
});

it('reports a committed signup without a session and does not record login when signing fails', async () => {
  const calls: string[] = [];
  repository.register.mockImplementation(() => {
    calls.push('commit');
    return {
      kind: 'registered',
      userId: 'signup-user',
      githubId: 54321n,
      sessionVersion: 3,
      memberKind: 'STUDENT',
      approvalStatus: 'NOT_REQUIRED',
    };
  });
  observePrivate.mockImplementation(() => calls.push('collection'));
  const sign = jest
    .spyOn(AuthSessionService.prototype, 'issueSessionToken')
    .mockImplementationOnce(() => {
      calls.push('sign');
      return Promise.reject(new Error('session signing failed'));
    });
  try {
    const response = await post();
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      memberKind: 'STUDENT',
      approvalStatus: 'NOT_REQUIRED',
      sessionIssued: false,
    });
    expect(response.headers.getSetCookie()).toEqual([
      session.serializeSignupCookie(true),
      session.serializeClearedSessionCookie(true),
    ]);
    expect(calls).toEqual(['commit', 'collection', 'sign']);
    expect(recordLogin).not.toHaveBeenCalled();
  } finally {
    sign.mockRestore();
  }
});

it.each(['ALREADY_MEMBER', 'STUDENT_ID_TAKEN'] as const)(
  'returns repository conflict %s without starting collection',
  async (kind) => {
    repository.register.mockResolvedValue({ kind });
    const response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: kind });
    expect(response.headers.getSetCookie()).toHaveLength(
      kind === 'ALREADY_MEMBER' ? 1 : 0,
    );
    expect(observePrivate).not.toHaveBeenCalled();
    expect(recordLogin).not.toHaveBeenCalled();
  },
);
