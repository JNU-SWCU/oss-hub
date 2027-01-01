import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getImgProps } from 'next/dist/shared/lib/get-img-props';
import { imageConfigDefault } from 'next/dist/shared/lib/image-config';
import defaultLoader from 'next/dist/shared/lib/image-loader';
import { hasLocalMatch } from 'next/dist/shared/lib/match-local-pattern';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nextConfig from './next.config';

const getRewrites = async () => {
  if (nextConfig.rewrites === undefined) {
    throw new Error('rewrite 설정이 필요합니다.');
  }

  return nextConfig.rewrites();
};

describe('nextConfig rewrites', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('개발 환경에서 기본 backend origin으로 API 요청을 rewrite한다', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BACKEND_ORIGIN', undefined);

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'http://localhost:4000/api/v1/:path*',
      },
    ]);
  });

  it('production에서는 HTTPS backend origin으로 API 요청을 rewrite한다', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BACKEND_ORIGIN', 'https://backend.example.test/');

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'https://backend.example.test/api/v1/:path*',
      },
    ]);
  });

  it('production에서 승인되지 않은 HTTPS origin을 거부한다', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BACKEND_ORIGIN', 'https://unapproved.example.test');

    await expect(getRewrites()).rejects.toThrow('승인된 rewrite 대상');
  });

  it('production에서 BACKEND_ORIGIN 누락을 거부한다', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BACKEND_ORIGIN', undefined);

    await expect(getRewrites()).rejects.toThrow('BACKEND_ORIGIN');
  });

  it.each([
    'http://backend.example.test',
    'https://backend.example.test/path',
    'https://backend.example.test?',
    'https://backend.example.test#',
    'https://user@backend.example.test',
    'not-an-origin',
  ])(
    'production에서 canonical HTTPS origin이 아닌 값을 거부한다: %s',
    async (origin) => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('BACKEND_ORIGIN', origin);

      await expect(getRewrites()).rejects.toThrow('BACKEND_ORIGIN');
    },
  );

  it('개발 환경에서 BACKEND_ORIGIN을 사용한다', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BACKEND_ORIGIN', 'http://backend:4000/');

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'http://backend:4000/api/v1/:path*',
      },
    ]);
  });

  it('레거시 OSS_HUB_LOCAL_REVIEW_FIXTURES 입력이 개발 기본 backend rewrite를 바꾸지 않는다', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BACKEND_ORIGIN', undefined);
    vi.stubEnv('OSS_HUB_LOCAL_REVIEW_FIXTURES', '1');

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'http://localhost:4000/api/v1/:path*',
      },
    ]);
  });

  it('레거시 OSS_HUB_LOCAL_REVIEW_FIXTURES 입력이 가드된 개발 loopback origin rewrite를 바꾸지 않는다', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BACKEND_ORIGIN', 'http://localhost:4000');
    vi.stubEnv('OSS_HUB_LOCAL_REVIEW_FIXTURES', '1');

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'http://localhost:4000/api/v1/:path*',
      },
    ]);
  });

  it('레거시 OSS_HUB_LOCAL_REVIEW_FIXTURES 입력이 개발 커스텀 BACKEND_ORIGIN rewrite를 바꾸지 않는다', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BACKEND_ORIGIN', 'http://backend:4000/');
    vi.stubEnv('OSS_HUB_LOCAL_REVIEW_FIXTURES', '1');

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'http://backend:4000/api/v1/:path*',
      },
    ]);
  });

  it('레거시 OSS_HUB_LOCAL_REVIEW_FIXTURES 입력이 production backend rewrite를 바꾸지 않는다', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BACKEND_ORIGIN', 'https://backend.example.test');
    vi.stubEnv('OSS_HUB_LOCAL_REVIEW_FIXTURES', '1');

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'https://backend.example.test/api/v1/:path*',
      },
    ]);
  });
});

describe('nextConfig redirects', () => {
  it('철거한 주소를 각각의 통합 화면으로 영구 이동시킨다', async () => {
    if (nextConfig.redirects === undefined) {
      throw new Error('redirect 설정이 필요합니다.');
    }

    await expect(nextConfig.redirects()).resolves.toEqual([
      { source: '/dashboard/me', destination: '/settings', permanent: true },
      {
        source: '/programs/:id/notifications',
        destination: '/programs/:id',
        permanent: true,
      },
      {
        source: '/programs/:id/milestones/:milestoneId/documents',
        destination: '/programs/:id/documents?milestoneId=:milestoneId',
        permanent: true,
      },
    ]);
  });
});

describe('nextConfig poweredByHeader', () => {
  it('X-Powered-By 배너를 끈다', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});

describe('nextConfig image optimizer', () => {
  it('88px 카드에 2배 해상도를 넘지 않는 고밀도 표지 URL을 제공한다', () => {
    const { props } = getImgProps(
      {
        src: '/program-cover-source/p1/c1',
        alt: '',
        fill: true,
        sizes: '88px',
      },
      {
        defaultLoader,
        imgConf: { ...imageConfigDefault, ...nextConfig.images },
      },
    );
    const candidates = props.srcSet?.split(', ').map((entry) => {
      const [url, descriptor] = entry.split(' ');
      const width = Number(
        new URL(url, 'https://example.test').searchParams.get('w'),
      );
      return { width, descriptor };
    });
    expect(candidates).toContainEqual({ width: 176, descriptor: '176w' });
  });

  it('공개 프로그램 표지 경로만 최적화 대상으로 받는다', () => {
    const patterns = nextConfig.images?.localPatterns ?? [];

    expect(hasLocalMatch(patterns, '/program-cover-source/p1/c1')).toBe(true);
    expect(hasLocalMatch(patterns, '/program-cover-source/p1/c1?v=2')).toBe(
      false,
    );
    expect(hasLocalMatch(patterns, '/api/v1/programs/p1/cover/c1')).toBe(false);
    expect(hasLocalMatch(patterns, '/api/v1/submissions/s1/files/f1')).toBe(
      false,
    );
  });
});

describe('production Vercel origin authentication', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const stubProductionVercelBuild = () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('BACKEND_ORIGIN', 'https://backend.example.test');
  };

  it('32-byte 이상의 vercel Basic credential을 요구한다', async () => {
    stubProductionVercelBuild();
    vi.stubEnv(
      'ORIGIN_BASIC_AUTH',
      `Basic ${Buffer.from(`vercel:${'x'.repeat(32)}`).toString('base64')}`,
    );

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'https://backend.example.test/api/v1/:path*',
      },
    ]);
  });

  it.each([
    undefined,
    'Basic not-base64',
    `Basic ${Buffer.from('other-user:credential-with-at-least-32-bytes').toString('base64')}`,
    `Basic ${Buffer.from('vercel:too-short').toString('base64')}`,
    `Basic ${Buffer.from(`vercel:${'x'.repeat(31)}\0`).toString('base64')}`,
    `Bearer ${Buffer.from(`vercel:${'x'.repeat(32)}`).toString('base64')}`,
  ])('누락되거나 malformed된 credential을 거부한다: %s', async (credential) => {
    stubProductionVercelBuild();
    vi.stubEnv('ORIGIN_BASIC_AUTH', credential);

    await expect(getRewrites()).rejects.toThrow('ORIGIN_BASIC_AUTH');
  });

  it('preview Vercel deployment는 origin credential 없이 설정을 생성한다', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('BACKEND_ORIGIN', 'https://backend.example.test');
    vi.stubEnv('ORIGIN_BASIC_AUTH', undefined);

    await expect(getRewrites()).resolves.toEqual([
      {
        source: '/api/v1/:path*',
        destination: 'https://backend.example.test/api/v1/:path*',
      },
    ]);
  });
});

describe('Vercel production config', () => {
  it('Git 자동배포를 끄고 browser authorization을 runtime secret으로 대체하고 원본 공급자 헤더를 지운다', () => {
    const vercelConfig: unknown = JSON.parse(
      readFileSync(join(__dirname, 'vercel.json'), 'utf8'),
    );

    expect(vercelConfig).toEqual({
      $schema: 'https://openapi.vercel.sh/vercel.json',

      regions: ['icn1'],
      git: { deploymentEnabled: false },
      routes: [
        {
          src: '/api/v1(?:/(.*))?',
          continue: true,
          transforms: [
            {
              type: 'request.headers',
              op: 'delete',
              target: { key: 'authorization' },
            },
            {
              type: 'request.headers',
              op: 'set',
              target: { key: 'authorization' },
              args: '$ORIGIN_BASIC_AUTH',
              env: ['ORIGIN_BASIC_AUTH'],
            },
            {
              type: 'response.headers',
              op: 'delete',
              target: { key: 'x-railway-edge' },
            },
            {
              type: 'response.headers',
              op: 'delete',
              target: { key: 'x-railway-request-id' },
            },
            {
              type: 'response.headers',
              op: 'delete',
              target: { key: 'x-hikari-trace' },
            },
          ],
        },
      ],
    });
  });
});
