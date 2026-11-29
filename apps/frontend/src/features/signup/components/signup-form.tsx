'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { SignupTitle, signupPrimaryClassName } from '@/components';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { ConsentRequiredItem } from '@/lib/consent-policy';
import { ConsentChecklist } from '@/components/consent/consent-checklist';
import { ConsentPolicyDialog } from '@/components/consent/consent-policy-dialog';
import {
  STAFF_NUMBER_MAX_LENGTH,
  staffNumberError,
  type ProfileMemberKind,
} from '@/lib/profile/profile-requirements';
import { validateProfileForm } from '@/lib/profile/profile-state';
import { rememberSignupCompletion } from '@/lib/signup-completion-notice';
import { createSignup } from '../api';
import {
  buildSignupRequest,
  INITIAL_SIGNUP_PROFILE,
  signupConsent,
  signupDestination,
  signupError,
} from '../signup-state';
import type { SignupContext } from '../types';
import { SignupProfileFields } from './signup-profile-fields';

const SIGNUP_ERRORS = {
  expired: '가입 시간이 지났습니다. GitHub로 다시 로그인하세요.',
  'context-changed':
    '다른 탭에서 로그인한 계정이 바뀌었습니다. GitHub로 다시 로그인하세요.',
  'already-member': '이미 가입한 계정입니다.',
  'session-not-issued': '가입을 마쳤습니다. GitHub로 다시 로그인하세요.',
  'policy-changed': '약관이 바뀌었습니다. 동의 항목을 다시 확인하세요.',
  'student-id-taken': '이미 사용 중인 학번입니다. 학번을 다시 확인하세요.',
  invalid: '입력 정보와 동의 항목을 다시 확인하세요.',
  unknown: '가입 정보를 저장하지 못했습니다. 다시 시도해 주세요.',
} as const;

const MEMBER_KINDS = [
  { value: 'STUDENT', label: '학생' },
  { value: 'STAFF', label: '교직원' },
] as const;

export function SignupForm({
  context,
  onRefresh,
  signIn,
}: {
  readonly context: SignupContext;
  readonly onRefresh: () => Promise<void>;
  readonly signIn: ReactNode;
}) {
  const [memberKind, setMemberKind] = useState<ProfileMemberKind | null>(null);
  const [staffNumber, setStaffNumber] = useState('');
  const [values, setValues] = useState(INITIAL_SIGNUP_PROFILE);
  const [acceptedKeys, setAcceptedKeys] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [openPolicy, setOpenPolicy] = useState<ConsentRequiredItem | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<keyof typeof SIGNUP_ERRORS | null>(null);
  const mustSignIn =
    error === 'expired' ||
    error === 'context-changed' ||
    error === 'already-member' ||
    error === 'session-not-issued';
  const staffNumberValidation = attempted
    ? staffNumberError(staffNumber, memberKind)
    : null;
  const consentMissing =
    attempted && !signupConsent(context.policy, acceptedKeys);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || mustSignIn) return;
    setAttempted(true);
    const request = buildSignupRequest(
      context,
      memberKind,
      values,
      acceptedKeys,
      staffNumber,
    );
    if (!request) {
      const form = event.currentTarget;
      requestAnimationFrame(() => {
        form
          .querySelector<HTMLElement>(
            memberKind === null
              ? 'input[name="memberKind"]'
              : '[aria-invalid="true"], input[type="checkbox"]:not(:checked)',
          )
          ?.focus();
      });
      return;
    }

    submitting.current = true;
    setSaving(true);
    setError(null);
    let navigating = false;
    try {
      const result = await createSignup(request);
      if (!result.sessionIssued) {
        setError('session-not-issued');
        return;
      }
      const destination = signupDestination(result);
      rememberSignupCompletion(destination);
      navigating = true;
      window.location.assign(destination);
    } catch (cause: unknown) {
      const failure = signupError(cause);
      setError(failure);
      if (failure === 'policy-changed') {
        setAcceptedKeys(new Set());
        setOpenPolicy(null);
        setAttempted(false);
        await onRefresh();
      }
    } finally {
      if (!navigating) {
        submitting.current = false;
        setSaving(false);
      }
    }
  }

  return (
    <>
      <header className="space-y-2">
        <SignupTitle>가입</SignupTitle>
        <p className="text-sm text-cosmos-muted">
          GitHub · {context.githubLogin}
        </p>
      </header>
      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => void submit(event)}
      >
        <fieldset
          className="flex flex-col gap-6"
          disabled={saving || mustSignIn}
        >
          <fieldset className="flex gap-5">
            <legend className="mb-2 font-medium">회원 유형</legend>
            {MEMBER_KINDS.map(({ value, label }) => (
              <label
                key={value}
                className="flex cursor-pointer items-center gap-2 text-sm"
              >
                <input
                  type="radio"
                  name="memberKind"
                  value={value}
                  checked={memberKind === value}
                  onChange={() => {
                    setMemberKind(value);
                    setValues((current) => ({
                      ...current,
                      studentId: '',
                      phone: '',
                      departmentType: 'DEPARTMENT',
                    }));
                  }}
                />
                {label}
              </label>
            ))}
            {attempted && !memberKind ? (
              <p role="alert" className="text-sm text-cosmos-danger">
                회원 유형을 선택해 주세요.
              </p>
            ) : null}
          </fieldset>
          {memberKind ? (
            <SignupProfileFields
              memberKind={memberKind}
              values={values}
              errors={validateProfileForm(values, memberKind)}
              showRequiredErrors={attempted}
              onChange={(patch) =>
                setValues((current) => ({ ...current, ...patch }))
              }
            />
          ) : null}
          {memberKind === 'STAFF' ? (
            <Field data-invalid={Boolean(staffNumberValidation) || undefined}>
              <FieldLabel htmlFor="signup-staff-number">
                교직원 번호 (선택)
              </FieldLabel>
              <Input
                id="signup-staff-number"
                maxLength={STAFF_NUMBER_MAX_LENGTH}
                aria-invalid={Boolean(staffNumberValidation)}
                aria-describedby={
                  staffNumberValidation
                    ? 'signup-staff-number-error'
                    : undefined
                }
                value={staffNumber}
                onChange={(event) => setStaffNumber(event.target.value)}
              />
              {staffNumberValidation ? (
                <FieldError id="signup-staff-number-error">
                  {staffNumberValidation}
                </FieldError>
              ) : null}
            </Field>
          ) : null}
          <ConsentChecklist
            items={context.policy.items}
            acceptedKeys={acceptedKeys}
            disabled={saving || mustSignIn}
            onToggle={(key) =>
              setAcceptedKeys((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              })
            }
            onOpenPolicy={(item, trigger) => {
              triggerRef.current = trigger;
              setOpenPolicy(item);
            }}
          />
          {consentMissing ? (
            <p role="alert" className="text-sm text-cosmos-danger">
              필수 동의 항목을 모두 확인해 주세요.
            </p>
          ) : null}
        </fieldset>
        {error ? (
          <p role="alert" className="text-sm text-cosmos-danger">
            {SIGNUP_ERRORS[error]}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button asChild variant="outline">
            <Link href="/">취소</Link>
          </Button>
          {mustSignIn ? (
            <Button asChild className={signupPrimaryClassName}>
              {signIn}
            </Button>
          ) : (
            <Button
              className={signupPrimaryClassName}
              type="submit"
              disabled={saving}
            >
              {saving ? '가입 중…' : '가입'}
            </Button>
          )}
        </div>
      </form>
      <ConsentPolicyDialog
        item={openPolicy}
        onClose={() => setOpenPolicy(null)}
        onCloseFocusTrigger={() => triggerRef.current?.focus()}
      />
    </>
  );
}
