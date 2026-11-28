import { expect, it } from 'vitest';
import { ApiError, apiPath } from '@/lib/api-client';
import {
  buildSignupRequest,
  INITIAL_SIGNUP_PROFILE,
  signupDestination,
  signupError,
} from './signup-state';
import type { SignupContext } from './types';

const context: SignupContext = {
  flowId: 'synthetic-flow',
  githubLogin: 'synthetic-login',
  avatarUrl: null,
  mode: 'REENTRY',
  expiresAt: '2026-11-01T00:10:00Z',
  policy: {
    version: 'test-version',
    items: ['privacy', 'activity', 'terms'].map((key) => ({
      key,
      label: key,
      documentUrl: `/policies/${key}`,
    })),
  },
};
const keys = new Set(context.policy.items.map(({ key }) => key));
const student = {
  ...INITIAL_SIGNUP_PROFILE,
  name: ' 합성 학생 ',
  studentId: '260901',
  phone: '1'.repeat(10),
  departmentOption: '인공지능학부',
};

it('builds a single context-bound student request in policy order', () => {
  expect(
    buildSignupRequest(
      context,
      'STUDENT',
      student,
      new Set([...keys].reverse()),
      'not-for-students',
    ),
  ).toEqual({
    flowId: 'synthetic-flow',
    memberKind: 'STUDENT',
    name: '합성 학생',
    department: '인공지능학부',
    departmentType: 'DEPARTMENT',
    studentId: student.studentId,
    phone: student.phone,
    policyVersion: 'test-version',
    acceptedItems: [...keys],
  });
});

it('requires a role, student phone and the exact consent key set before issuing a request', () => {
  expect(buildSignupRequest(context, null, student, keys)).toBeNull();
  expect(
    buildSignupRequest(context, 'STUDENT', { ...student, phone: '' }, keys),
  ).toBeNull();
  expect(
    buildSignupRequest(
      context,
      'STUDENT',
      student,
      new Set(['privacy', 'activity', 'wrong']),
    ),
  ).toBeNull();
  expect(
    buildSignupRequest(
      context,
      'STUDENT',
      student,
      new Set(['privacy', 'activity']),
    ),
  ).toBeNull();
});

it('includes staff affiliation and optional number without leaking student fields', () => {
  expect(
    buildSignupRequest(
      context,
      'STAFF',
      {
        ...student,
        departmentType: 'PROGRAM_OFFICE',
        programOfficeName: ' 합성 사업단 ',
      },
      keys,
      '  E-100  ',
    ),
  ).toEqual({
    flowId: 'synthetic-flow',
    memberKind: 'STAFF',
    name: '합성 학생',
    department: '합성 사업단',
    departmentType: 'PROGRAM_OFFICE',
    staffNumber: 'E-100',
    policyVersion: 'test-version',
    acceptedItems: [...keys],
  });
});

it.each([
  [401, 'UNAUTHENTICATED', 'expired'],
  [400, 'VALIDATION_FAILED', 'invalid'],
  [409, 'SIGNUP_CONTEXT_CHANGED', 'context-changed'],
  [409, 'POLICY_VERSION_CHANGED', 'policy-changed'],
  [409, 'ALREADY_MEMBER', 'already-member'],
  [409, 'STUDENT_ID_TAKEN', 'student-id-taken'],
  [422, 'CON_003', 'unknown'],
] as const)('classifies signup error %i %s as %s', (status, code, expected) => {
  expect(
    signupError(
      new ApiError({
        status,
        code,
        type: 'about:blank',
        title: 'test',
        detail: 'test',
        instance: apiPath('auth/signup'),
      }),
    ),
  ).toBe(expected);
});

it('routes pending staff and active students to different destinations', () => {
  expect(
    signupDestination({
      memberKind: 'STAFF',
      approvalStatus: 'PENDING',
      sessionIssued: true,
    }),
  ).toBe('/signup/pending');
  expect(
    signupDestination({
      memberKind: 'STUDENT',
      approvalStatus: 'NOT_REQUIRED',
      sessionIssued: true,
    }),
  ).toBe('/dashboard');
});
