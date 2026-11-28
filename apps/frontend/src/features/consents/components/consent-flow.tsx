'use client';

import { useCallback, useRef, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConsentPolicyDialog } from '@/components/consent/consent-policy-dialog';
import type { ConsentRequiredItem } from '@/lib/consent-policy';
import {
  ConsentForm,
  ConsentPolicySkeleton,
  ConsentStatusCard,
} from './consent-view';
import { useConsentFlow } from './use-consent-flow';

export function ConsentFlow({
  onCompleted,
}: {
  readonly onCompleted: () => void;
}) {
  const { retryLoad, state, submit, toggleSelection } = useConsentFlow({
    onCompleted,
  });

  const [openPolicy, setOpenPolicy] = useState<ConsentRequiredItem | null>(
    null,
  );
  const policyTriggerRef = useRef<HTMLButtonElement | null>(null);

  const openPolicyDocument = useCallback(
    (item: ConsentRequiredItem, trigger: HTMLButtonElement) => {
      policyTriggerRef.current = trigger;
      setOpenPolicy(item);
    },
    [],
  );
  const closePolicyDocument = useCallback(() => setOpenPolicy(null), []);
  const focusPolicyTrigger = useCallback(
    () => policyTriggerRef.current?.focus(),
    [],
  );

  let content;
  switch (state.kind) {
    case 'loading':
      content = <ConsentPolicySkeleton />;
      break;
    case 'refreshing':
      content = (
        <ConsentStatusCard>변경된 정책을 확인하는 중입니다…</ConsentStatusCard>
      );
      break;
    case 'complete':
      content = <ConsentStatusCard>동의를 저장했습니다.</ConsentStatusCard>;
      break;
    case 'ready':
    case 'submitting':
      content = (
        <ConsentForm
          state={state}
          onToggle={toggleSelection}
          onSubmit={() => void submit()}
          onOpenPolicy={openPolicyDocument}
        />
      );
      break;
    case 'error':
      switch (state.phase) {
        case 'submit':
          content = (
            <ConsentForm
              state={state}
              onToggle={toggleSelection}
              onSubmit={() => void submit()}
              onOpenPolicy={openPolicyDocument}
            />
          );
          break;
        case 'load':
          content = (
            <Alert variant="destructive">
              <AlertTitle>동의 정보를 불러오지 못했습니다.</AlertTitle>
              <AlertDescription className="flex flex-col items-start gap-3">
                <span>{state.message}</span>
                <Button type="button" variant="outline" onClick={retryLoad}>
                  다시 시도
                </Button>
              </AlertDescription>
            </Alert>
          );
          break;
        default: {
          const exhaustive: never = state;
          content = exhaustive;
        }
      }
      break;
    default: {
      const exhaustive: never = state;
      content = exhaustive;
    }
  }

  return (
    <>
      {content}
      <ConsentPolicyDialog
        item={openPolicy}
        onClose={closePolicyDocument}
        onCloseFocusTrigger={focusPolicyTrigger}
      />
    </>
  );
}
