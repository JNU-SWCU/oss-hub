import { expect, test, type Page } from '@playwright/test';
import { captureF3Evidence } from './support/f3-evidence';
import {
  CONSENTED_RESPONSE,
  fulfillJson,
  installSyntheticAuthority,
} from './support/member-access-fixture';

const policy = {
  version: CONSENTED_RESPONSE.policyVersion,
  items: CONSENTED_RESPONSE.requiredItems,
};

async function installSignup(
  page: Page,
  options: {
    readonly expired?: boolean;
    readonly conflict?: 'SIGNUP_CONTEXT_CHANGED' | 'ALREADY_MEMBER';
    readonly sessionIssued?: boolean;
  } = {},
) {
  const sessionIssued = !options.conflict && options.sessionIssued !== false;
  let signupBody: Record<string, unknown> | null = null;
  let signupPosts = 0;
  let consentPosts = 0;
  await installSyntheticAuthority(
    page,
    {
      role: null,
      memberKind: 'STAFF',
      hasStaffAccess: false,
      hasAdminAccess: false,
    },
    {
      'GET /api/v1/auth/session': (route) =>
        fulfillJson(
          route,
          signupBody && sessionIssued
            ? {
                isAuthenticated: true,
                user: {
                  nickname: 'synthetic-login',
                  name: '합성 회원',
                  email: null,
                  avatarUrl: null,
                  role: signupBody.memberKind === 'STUDENT' ? 'STUDENT' : null,
                  memberKind: signupBody.memberKind,
                  hasStaffAccess: false,
                  hasAdminAccess: false,
                  isProfileComplete: true,
                },
              }
            : { isAuthenticated: false, user: null },
        ),
      'GET /api/v1/auth/signup': (route) =>
        options.expired
          ? fulfillJson(route, { status: 401 }, 401)
          : fulfillJson(route, {
              githubLogin: 'synthetic-login',
              avatarUrl: null,
              mode: 'NEW',
              flowId: 'synthetic-flow',
              policy,
              expiresAt: new Date(Date.now() + 600000).toISOString(),
            }),
      'POST /api/v1/auth/signup': (route) => {
        signupPosts += 1;
        signupBody = route.request().postDataJSON() as Record<string, unknown>;
        if (options.conflict)
          return fulfillJson(
            route,
            {
              type: 'about:blank',
              title: 'Conflict',
              detail: 'Signup conflict',
              instance: '/api/v1/auth/signup',
              code: options.conflict,
              status: 409,
            },
            409,
          );
        const { memberKind } = signupBody;
        return fulfillJson(
          route,
          {
            memberKind,
            approvalStatus: memberKind === 'STAFF' ? 'PENDING' : 'NOT_REQUIRED',
            sessionIssued,
          },
          201,
        );
      },
      'POST /api/v1/consents': (route) => {
        consentPosts += 1;
        return fulfillJson(route, {}, 400);
      },
      'GET /api/v1/role-requests': (route) =>
        fulfillJson(route, {
          status: 'PENDING',
          request: {
            requestedRole: 'STAFF',
            status: 'PENDING',
            requestedAt: '2026-11-01T00:00:00Z',
            decidedAt: null,
            rejectionReason: null,
          },
        }),
      'GET /api/v1/dashboard/student': (route) =>
        fulfillJson(route, { items: [] }),
      'GET /api/v1/dashboard/student/feedback': (route) =>
        fulfillJson(route, { items: [], nextCursor: null }),
      'GET /api/v1/notifications/team-decisions': (route) =>
        fulfillJson(route, { items: [], hasMore: false }),
      'GET /api/v1/notifications/team-deletions': (route) =>
        fulfillJson(route, { items: [], hasMore: false }),
      'GET /api/v1/team-invitations/received': (route) =>
        fulfillJson(route, []),
    },
  );
  await page.goto('/signup');
  return {
    counts: () => ({ signupPosts, consentPosts }),
    body: () => signupBody,
  };
}

async function fillStudent(page: Page) {
  await page.getByRole('radio', { name: '학생' }).check();
  await page.getByLabel('이름').fill('합성 학생 회원');
  await page.getByLabel('학번').fill('260901');
  await page.getByLabel('전화번호').fill('1'.repeat(10));
  await page.locator('#profile-department').selectOption('인공지능학부');
}

async function acceptAll(page: Page) {
  for (const item of policy.items)
    await page.getByRole('checkbox', { name: item.label }).check();
}

test('missing or invalid profile fields never send a signup request', async ({
  page,
}, testInfo) => {
  const wire = await installSignup(page);
  await page.getByRole('radio', { name: '학생' }).check();
  await page.getByLabel('학번').fill('12345');
  await acceptAll(page);
  await page.getByRole('button', { name: '가입', exact: true }).click();
  for (const id of ['name', 'student-id', 'phone', 'department']) {
    await expect(page.locator(`#profile-${id}-error`)).toBeVisible();
  }
  await expect(page).toHaveURL(/\/signup$/);
  expect(wire.counts()).toEqual({ signupPosts: 0, consentPosts: 0 });
  await captureF3Evidence(page, testInfo, 'signup-invalid-profile');
});

test('student signup needs all three agreements and sends exactly one signup POST', async ({
  page,
}) => {
  const wire = await installSignup(page);
  await fillStudent(page);
  const missing = policy.items[2];
  if (!missing) throw new Error('Expected three required agreements');
  await acceptAll(page);
  await page.getByRole('checkbox', { name: missing.label }).uncheck();
  await page.getByRole('button', { name: '가입', exact: true }).click();
  await expect(
    page.getByText('필수 동의 항목을 모두 확인해 주세요.'),
  ).toBeVisible();
  expect(wire.counts()).toEqual({ signupPosts: 0, consentPosts: 0 });
  await page.getByRole('checkbox', { name: missing.label }).check();
  await page.getByRole('button', { name: '가입', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(wire.counts()).toEqual({ signupPosts: 1, consentPosts: 0 });
  expect(wire.body()).toEqual({
    flowId: 'synthetic-flow',
    memberKind: 'STUDENT',
    name: '합성 학생 회원',
    department: '인공지능학부',
    departmentType: 'DEPARTMENT',
    studentId: '260901',
    phone: '1'.repeat(10),
    policyVersion: policy.version,
    acceptedItems: policy.items.map(({ key }) => key),
  });
});

test('staff signup opens the pending approval screen', async ({ page }) => {
  const wire = await installSignup(page);
  await page.getByRole('radio', { name: '교직원' }).check();
  await page.getByLabel('이름').fill('합성 교직원 회원');
  await page.locator('#profile-department').selectOption('인공지능학부');
  await acceptAll(page);
  await page.getByRole('button', { name: '가입', exact: true }).click();
  await expect(page).toHaveURL(/\/signup\/pending$/);
  await expect(page.getByText('교직원 승인을 기다리고 있습니다')).toBeVisible();
  expect(wire.counts()).toEqual({ signupPosts: 1, consentPosts: 0 });
});

test('an expired signup context asks the visitor to sign in again', async ({
  page,
}) => {
  const wire = await installSignup(page, { expired: true });
  await expect(
    page.getByText('가입 시간이 지났습니다. GitHub로 다시 로그인하세요.'),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'GitHub로 로그인' }),
  ).toBeVisible();
  expect(wire.counts()).toEqual({ signupPosts: 0, consentPosts: 0 });
});

test('a context conflict disables submission and asks the visitor to sign in again', async ({
  page,
}) => {
  const wire = await installSignup(page, {
    conflict: 'SIGNUP_CONTEXT_CHANGED',
  });
  await fillStudent(page);
  await acceptAll(page);
  await page.getByRole('button', { name: '가입', exact: true }).click();
  await expect(
    page.getByText('다른 탭에서 로그인한 계정이 바뀌었습니다.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'GitHub로 로그인' }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/signup$/);
  expect(wire.counts()).toEqual({ signupPosts: 1, consentPosts: 0 });
});

for (const [options, message] of [
  [{ conflict: 'ALREADY_MEMBER' }, '이미 가입한 계정입니다.'],
  [{ sessionIssued: false }, '가입을 마쳤습니다. GitHub로 다시 로그인하세요.'],
] as const) {
  test(`signup without a member session: ${message}`, async ({ page }) => {
    const wire = await installSignup(page, options);
    await fillStudent(page);
    await acceptAll(page);
    await page.getByRole('button', { name: '가입', exact: true }).click();
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'GitHub로 로그인' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: '가입', exact: true }),
    ).toHaveCount(0);
    await expect(page).toHaveURL(/\/signup$/);
    expect(
      await page.evaluate(() =>
        window.sessionStorage.getItem('oss-hub-signup-completed'),
      ),
    ).toBeNull();
    expect(wire.counts()).toEqual({ signupPosts: 1, consentPosts: 0 });
  });
}

test('a member accepts changed terms without leaving the current page', async ({
  page,
}) => {
  let consented = false;
  const accepted: unknown[] = [];
  await installSyntheticAuthority(
    page,
    {
      role: 'STUDENT',
      memberKind: 'STUDENT',
      hasStaffAccess: false,
      hasAdminAccess: false,
    },
    {
      'GET /api/v1/consents': (route) =>
        fulfillJson(route, {
          ...CONSENTED_RESPONSE,
          consented,
          acceptedPolicyVersion: consented ? policy.version : null,
        }),
      'POST /api/v1/consents': (route) => {
        accepted.push(route.request().postDataJSON());
        consented = true;
        return fulfillJson(route, {
          policyVersion: policy.version,
          consentedAt: '2026-11-01T00:00:00Z',
        });
      },
      'GET /api/v1/dashboard/student': (route) =>
        fulfillJson(route, { items: [] }),
      'GET /api/v1/dashboard/student/feedback': (route) =>
        fulfillJson(route, { items: [], nextCursor: null }),
      'GET /api/v1/notifications/team-decisions': (route) =>
        fulfillJson(route, { items: [], hasMore: false }),
      'GET /api/v1/notifications/team-deletions': (route) =>
        fulfillJson(route, { items: [], hasMore: false }),
      'GET /api/v1/team-invitations/received': (route) =>
        fulfillJson(route, []),
    },
  );
  await page.goto('/dashboard');
  const dialog = page.getByRole('dialog', {
    name: '개인정보·활동 동의가 필요합니다',
  });
  await expect(dialog).toContainText('약관이 바뀌었습니다. 다시 확인하세요.');
  await acceptAll(page);
  await dialog.getByRole('button', { name: '동의하고 계속' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(accepted).toEqual([
    {
      policyVersion: policy.version,
      acceptedItems: policy.items.map(({ key }) => key),
    },
  ]);
});
