'use client';

import { createConsentRequest } from '@/lib/consent-policy';

import { signupPrimaryClassName } from '@/components';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonBlock } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { type ConsentFlowState } from '../consent-state';
import {
  ConsentChecklist,
  type ConsentChecklistProps,
} from '@/components/consent/consent-checklist';

const consentPanelClassName =
  'rounded-card border border-cosmos-border bg-cosmos-muted/5';

type EditableConsentState = Extract<
  ConsentFlowState,
  | { readonly kind: 'ready' }
  | { readonly kind: 'submitting' }
  | { readonly kind: 'error'; readonly phase: 'submit' }
>;

interface ConsentFormProps extends Omit<
  ConsentChecklistProps,
  'items' | 'acceptedKeys' | 'disabled'
> {
  readonly state: EditableConsentState;
  readonly onSubmit: () => void;
}

export function ConsentForm({
  state,
  onToggle,
  onSubmit,
  onOpenPolicy,
}: ConsentFormProps) {
  const isSubmitting = state.kind === 'submitting';
  const canSubmit =
    !isSubmitting &&
    createConsentRequest(state.policy, state.acceptedKeys) !== null;

  return (
    <form
      className="flex flex-col gap-5 break-keep"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {state.kind === 'error' ? (
        <Alert variant="destructive">
          <AlertTitle>동의를 저장하지 못했습니다.</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      ) : null}

      {state.kind === 'ready' && state.notice === 'policy-updated' ? (
        <p className={cn('p-3 text-sm', consentPanelClassName)} role="status">
          정책이 변경되어 선택을 초기화했습니다.{' '}
          <span className="whitespace-nowrap">새 내용을 확인해 주세요.</span>
        </p>
      ) : null}

      <ConsentChecklist
        items={state.policy.requiredItems}
        acceptedKeys={state.acceptedKeys}
        disabled={isSubmitting}
        onToggle={onToggle}
        onOpenPolicy={onOpenPolicy}
      />

      <Button
        className={cn('self-start transition-none', signupPrimaryClassName)}
        type="submit"
        size="lg"
        disabled={!canSubmit}
        aria-busy={isSubmitting}
      >
        {isSubmitting ? '저장 중…' : '동의하고 계속'}
      </Button>
    </form>
  );
}

export function ConsentStatusCard({ children }: { readonly children: string }) {
  return (
    <p
      className={cn('p-4 text-sm text-muted-foreground', consentPanelClassName)}
      role="status"
    >
      {children}
    </p>
  );
}

export function ConsentPolicySkeleton() {
  return (
    <Skeleton
      className={cn('flex flex-col gap-4 p-4', consentPanelClassName)}
      label="동의 정책을 불러오는 중입니다."
    >
      <SkeletonBlock className="h-4 w-36 rounded" />
      <SkeletonBlock className="h-14 rounded-lg bg-muted/60" />
      <SkeletonBlock className="h-14 rounded-lg bg-muted/60" />
      <SkeletonBlock className="h-14 rounded-lg bg-muted/60" />
      <SkeletonBlock className="h-11 w-40 rounded-control" />
    </Skeleton>
  );
}
