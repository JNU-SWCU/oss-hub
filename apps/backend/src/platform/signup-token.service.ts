import { Injectable } from '@nestjs/common';
import { hkdfSync, randomBytes } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { AuthConfig } from './auth.config';
import type { SignupContext, SignupIdentity } from './signup-token.types';

export const SIGNUP_MAX_AGE_SECONDS = 600;
const ISSUER = 'oss-hub';
const AUDIENCE = 'oss-hub-signup';
const TYPE = 'oss-hub-signup+jwe';

@Injectable()
export class SignupTokenService {
  constructor(private readonly config: AuthConfig) {}

  async issue(identity: SignupIdentity): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new EncryptJWT({
      ...identity,
      fid: randomBytes(16).toString('base64url'),
    })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: TYPE })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + SIGNUP_MAX_AGE_SECONDS)
      .encrypt(this.key());
  }

  async read(token: string | undefined): Promise<SignupContext | null> {
    if (!token || token.length > 3500) return null;
    try {
      const { payload: p, protectedHeader } = await jwtDecrypt(
        token,
        this.key(),
        {
          audience: AUDIENCE,
          issuer: ISSUER,
          keyManagementAlgorithms: ['dir'],
          contentEncryptionAlgorithms: ['A256GCM'],
          requiredClaims: ['iat', 'exp'],
          clockTolerance: 5,
          maxTokenAge: SIGNUP_MAX_AGE_SECONDS,
        },
      );
      if (
        protectedHeader.typ !== TYPE ||
        Object.keys(protectedHeader).length !== 3 ||
        p.aud !== AUDIENCE ||
        !Number.isSafeInteger(p.iat) ||
        typeof p.iat !== 'number' ||
        typeof p.exp !== 'number' ||
        !Number.isSafeInteger(p.exp) ||
        p.exp <= p.iat ||
        p.exp - p.iat > SIGNUP_MAX_AGE_SECONDS ||
        typeof p.fid !== 'string' ||
        !/^[A-Za-z0-9_-]{21}[AQgw]$/.test(p.fid) ||
        typeof p.githubId !== 'string' ||
        !/^[0-9]{1,19}$/.test(p.githubId) ||
        typeof p.login !== 'string' ||
        p.login.length === 0 ||
        typeof p.accessToken !== 'string' ||
        p.accessToken.length === 0 ||
        !nullableString(p.name) ||
        !nullableString(p.email) ||
        !nullableString(p.avatarUrl)
      )
        return null;
      const fields = {
        fid: p.fid,
        exp: p.exp,
        githubId: p.githubId,
        login: p.login,
        name: p.name,
        email: p.email,
        avatarUrl: p.avatarUrl,
        accessToken: p.accessToken,
      };
      if (
        p.mode === 'NEW' &&
        Object.keys(p).length === 12 &&
        !('uid' in p) &&
        !('sv' in p)
      ) {
        return { ...fields, mode: 'NEW' };
      }
      if (
        p.mode === 'REENTRY' &&
        Object.keys(p).length === 14 &&
        typeof p.uid === 'string' &&
        p.uid.length !== 0 &&
        typeof p.sv === 'number' &&
        Number.isSafeInteger(p.sv) &&
        p.sv >= 0
      ) {
        return { ...fields, mode: 'REENTRY', uid: p.uid, sv: p.sv };
      }
      return null;
    } catch {
      return null;
    }
  }

  private key(): Uint8Array {
    return new Uint8Array(
      hkdfSync(
        'sha256',
        this.config.sessionSecret,
        '',
        'oss-hub:signup:v1',
        32,
      ),
    );
  }
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}
