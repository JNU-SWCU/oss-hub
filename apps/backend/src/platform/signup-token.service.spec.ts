import { hkdfSync } from 'node:crypto';
import { EncryptJWT } from 'jose';
import type { AuthConfig } from './auth.config';
import { AuthSessionService } from './auth-session.service';
import { SignupTokenService } from './signup-token.service';

const secret = new Uint8Array(32).fill(41);
const service = new SignupTokenService({ sessionSecret: secret } as AuthConfig);
const session = new AuthSessionService();
const identity = {
  mode: 'NEW',
  githubId: '54321',
  login: 'synthetic-user',
  name: 'Synthetic',
  avatarUrl: 'https://example.test/avatars/synthetic',
  email: 'synthetic@example.com',
  accessToken: 'synthetic-credential',
} as const;

it('round-trips both contexts without exposing private values in the compact cookie', async () => {
  const input = {
    ...identity,
    mode: 'REENTRY',
    uid: 'reentry-user',
    sv: 7,
  } as const;
  const token = await service.issue(input);
  const newToken = await service.issue(identity);
  const claims = await service.read(token);
  expect(claims).toMatchObject({
    ...input,
    fid: expect.any(String) as unknown,
    exp: expect.any(Number) as unknown,
  });
  expect((await service.read(newToken))?.fid).not.toBe(claims?.fid);
  const [header] = token.split('.');
  expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({
    alg: 'dir',
    enc: 'A256GCM',
    typ: 'oss-hub-signup+jwe',
  });
  expect(token).not.toContain(input.accessToken);
  expect(token).not.toContain(input.email);
  const cookie = session.serializeSignupCookie(true, token);
  expect(cookie).toBe(
    `__Host-oss_signup=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure`,
  );
  expect(Buffer.byteLength(cookie)).toBeLessThan(3500);
  expect(() => session.serializeSignupCookie(true, 'x'.repeat(3500))).toThrow(
    /size limit/,
  );
});

it('rejects tampering, mismatched keys, and session JWTs; the session reader rejects JWE', async () => {
  const token = await service.issue(identity);
  const segments = token.split('.');
  const ciphertext = segments[3]!;
  segments[3] = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1);
  await expect(service.read(segments.join('.'))).resolves.toBeNull();
  await expect(
    new SignupTokenService({
      sessionSecret: new Uint8Array(32),
    } as AuthConfig).read(token),
  ).resolves.toBeNull();
  await expect(
    service.read(await session.issueSessionToken(secret, 54321n, 0)),
  ).resolves.toBeNull();
  await expect(session.verifySessionToken(secret, token)).resolves.toBeNull();
});

it.each([
  ['expired', 'oss-hub-signup', 'oss-hub-signup+jwe', -606, 600, {}],
  ['too far in the future', 'oss-hub-signup', 'oss-hub-signup+jwe', 6, 600, {}],
  ['excess lifetime', 'oss-hub-signup', 'oss-hub-signup+jwe', 0, 601, {}],
  ['wrong audience', 'oss-hub-web', 'oss-hub-signup+jwe', 0, 600, {}],
  ['wrong type', 'oss-hub-signup', 'JWT', 0, 600, {}],
  [
    'wrong claim',
    'oss-hub-signup',
    'oss-hub-signup+jwe',
    0,
    600,
    { githubId: 54321 },
  ],
  [
    'missing generation',
    'oss-hub-signup',
    'oss-hub-signup+jwe',
    0,
    600,
    { mode: 'REENTRY', uid: 'user' },
  ],
  [
    'unexpected claim',
    'oss-hub-signup',
    'oss-hub-signup+jwe',
    0,
    600,
    { unexpected: true },
  ],
] as const)(
  'rejects %s',
  async (_name, audience, typ, offset, lifetime, additional) => {
    const iat = Math.floor(Date.now() / 1000) + offset;
    const key = new Uint8Array(
      hkdfSync('sha256', secret, '', 'oss-hub:signup:v1', 32),
    );
    const token = await new EncryptJWT({
      ...identity,
      fid: 'abcdefghijklmnopqrstuA',
      ...additional,
    })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ })
      .setIssuer('oss-hub')
      .setAudience(audience)
      .setIssuedAt(iat)
      .setExpirationTime(iat + lifetime)
      .encrypt(key);
    await expect(service.read(token)).resolves.toBeNull();
  },
);
