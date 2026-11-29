import {
  createController,
  createResponse,
  recordLogin,
  requestWithCookie,
  syntheticUser,
} from './auth.controller.spec.helpers';
import { AuthSessionService } from '../platform/auth-session.service';

const authSessionService = new AuthSessionService();

describe('AuthController github callback', () => {
  beforeEach(() => {
    recordLogin.mockReset();
    recordLogin.mockResolvedValue(undefined);
  });

  it('callback redirect 응답에 no-referrer/no-store를 설정한다', async () => {
    const flow = authSessionService.createFlowState();
    const res = createResponse();

    await createController().githubCallback(
      'synthetic-code',
      flow.state,
      undefined,
      requestWithCookie(
        `${authSessionService.flowCookieName(true)}=${authSessionService.encodeFlowCookie(flow)}`,
      ),
      res,
    );

    expect(res.setHeader).toHaveBeenCalledWith(
      'Referrer-Policy',
      'no-referrer',
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(res.redirect).toHaveBeenCalledWith(302, 'https://oss.example');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Set-Cookie',
      expect.arrayContaining([expect.stringContaining('__Host-oss_signup=;')]),
    );
    expect(recordLogin).toHaveBeenCalledWith(syntheticUser.id);
  });

  it.each([
    [
      { kind: 'SIGNUP', token: 'opaque-token' },
      'https://oss.example/signup',
      '__Host-oss_signup=opaque-token',
    ],
    [
      { kind: 'BLOCKED' },
      'https://oss.example/?authError=1',
      '__Host-oss_signup=;',
    ],
  ])(
    'does not issue a member session for %p',
    async (login, destination, signupCookie) => {
      const flow = authSessionService.createFlowState();
      const res = createResponse();
      const issueSession = jest.fn();
      await createController({
        completeLogin: jest.fn().mockResolvedValue(login),
        issueSession,
      }).githubCallback(
        'synthetic-code',
        flow.state,
        undefined,
        requestWithCookie(
          `${authSessionService.flowCookieName(true)}=${authSessionService.encodeFlowCookie(flow)}`,
        ),
        res,
      );
      expect(res.redirect).toHaveBeenCalledWith(302, destination);
      expect(res.setHeader).toHaveBeenCalledWith(
        'Set-Cookie',
        expect.arrayContaining([
          expect.stringContaining(signupCookie),
          expect.stringContaining('__Host-oss_session=;'),
        ]),
      );
      expect(issueSession).not.toHaveBeenCalled();
      expect(recordLogin).not.toHaveBeenCalled();
    },
  );

  it('로그인 이력 저장 실패가 정상 세션 발급을 막지 않는다', async () => {
    const flow = authSessionService.createFlowState();
    const res = createResponse();
    recordLogin.mockRejectedValue(new Error('synthetic history failure'));

    await createController().githubCallback(
      'synthetic-code',
      flow.state,
      undefined,
      requestWithCookie(
        `${authSessionService.flowCookieName(true)}=${authSessionService.encodeFlowCookie(flow)}`,
      ),
      res,
    );

    expect(res.redirect).toHaveBeenCalledWith(302, 'https://oss.example');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Set-Cookie',
      expect.arrayContaining([
        expect.stringContaining(
          `${authSessionService.sessionCookieName(true)}=`,
        ),
      ]),
    );
  });
});
