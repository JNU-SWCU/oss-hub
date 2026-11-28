import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createQueryRoot } from '../../../test-support/render-with-query';
import SignupPage from '@/app/signup/page';
import SignupPendingPage from '@/app/signup/pending/page';
import { ConsentRequiredDialog } from '@/features/consents/components/consent-required-dialog';
import { apiPath } from '@/lib/api-client';
import type { SignupContext } from '@/features/signup/types';

const context: SignupContext = {
  githubLogin: 'synthetic-member',
  avatarUrl: null,
  mode: 'NEW',
  flowId: 'synthetic-flow',
  policy: {
    version: 'test-version',
    items: [
      {
        key: 'PRIVACY',
        label: '개인정보 수집·이용',
        documentUrl: '/policies/privacy',
      },
      {
        key: 'GITHUB_ACTIVITY',
        label: 'GitHub 활동 수집·공개 범위',
        documentUrl: '/policies/github-activity',
      },
      {
        key: 'ORG_REPOSITORY_TERMS',
        label: 'Org 저장소 운영 약관',
        documentUrl: '/policies/org-repository-terms',
      },
    ],
  },
  expiresAt: '2026-11-01T00:10:00Z',
};

vi.mock('@/app/_shell/use-session-role', () => ({
  useSessionRole: () => ({
    status: 'unassigned',
    isProfileComplete: true,
    staffAccessRequestStatus: 'REJECTED',
    staffAccessRequestRejectionReason: '합성 반려 사유',
    retry: () => {},
  }),
}));

const RECONSENT = '약관이 바뀌었습니다. 다시 확인하세요.';
const FORBIDDEN =
  /STEP|가입 이어하기|정책 버전|변경된 필수 동의|비동의시 서비스 이용이 어렵습니다\.|(?:해요|돼요|있어요|없어요)[.!?]/;

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createQueryRoot(container);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === apiPath('auth/signup')) return Response.json(context);
      if (url === apiPath('consents/current'))
        return Response.json({
          policyVersion: context.policy.version,
          requiredItems: context.policy.items,
          consented: false,
          acceptedPolicyVersion: null,
        });
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('renders a single signup form and the original three consent labels and document triggers', async () => {
  await act(async () => root.render(<SignupPage />));
  await vi.waitFor(() =>
    expect(container.querySelector('form')).not.toBeNull(),
  );
  expect(container.querySelectorAll('form')).toHaveLength(1);
  expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(3);
  for (const item of context.policy.items) {
    expect(
      [...container.querySelectorAll('label')].some(
        (label) => label.textContent === item.label,
      ),
    ).toBe(true);
    expect(
      [...container.querySelectorAll('button')].some((button) =>
        button.textContent?.includes(`${item.label} 전문 보기`),
      ),
    ).toBe(true);
  }
  expect(container.textContent).not.toMatch(FORBIDDEN);
  expect(container.textContent).not.toContain(RECONSENT);
});

it('places the updated-policy copy only in the re-consent dialog', async () => {
  await act(async () =>
    root.render(
      <ConsentRequiredDialog
        open
        onOpenChange={() => {}}
        onCompleted={() => {}}
      />,
    ),
  );
  const dialog = document.body.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain(RECONSENT);
  expect(dialog?.textContent).not.toMatch(FORBIDDEN);
});

it('offers rejected staff a retry without sending them back to signup', async () => {
  await act(async () => root.render(<SignupPendingPage />));
  expect(container.textContent).toContain('합성 반려 사유');
  expect(container.textContent).toContain('다시 승인 요청하기');
  expect(container.textContent).not.toMatch(FORBIDDEN);
  expect(container.textContent).not.toContain(RECONSENT);
  expect(container.querySelector('a[href="/signup"]')).toBeNull();
});
