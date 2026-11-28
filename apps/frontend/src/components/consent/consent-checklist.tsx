'use client';

import { useId } from 'react';

import { Button } from '@/components/ui/button';
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';
import { cn } from '@/lib/utils';
import type { ConsentRequiredItem } from '@/lib/consent-policy';

const consentPanelClassName =
  'rounded-card border border-cosmos-border bg-cosmos-muted/5';

export interface ConsentChecklistProps {
  readonly items: readonly ConsentRequiredItem[];
  readonly acceptedKeys: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onToggle: (key: string) => void;
  readonly onOpenPolicy: (
    item: ConsentRequiredItem,
    trigger: HTMLButtonElement,
  ) => void;
}

export function ConsentChecklist({
  items,
  acceptedKeys,
  disabled,
  onToggle,
  onOpenPolicy,
}: ConsentChecklistProps) {
  const idPrefix = useId();
  return (
    <FieldSet
      className={cn('gap-0 overflow-hidden', consentPanelClassName)}
      disabled={disabled}
    >
      <FieldLegend className="sr-only">필수 동의</FieldLegend>
      {items.map((item, index) => {
        const inputId = `${idPrefix}-${index}`;
        return (
          <Field
            key={item.key}
            className="flex-wrap justify-between gap-x-4 gap-y-1 border-t border-cosmos-border px-4 first-of-type:border-t-0"
            orientation="horizontal"
          >
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <input
                id={inputId}

                className="size-5 shrink-0 accent-cosmos-repository outline-none focus-visible:ring-3 focus-visible:ring-cosmos-copy/60"
                type="checkbox"
                checked={acceptedKeys.has(item.key)}
                onChange={() => onToggle(item.key)}
              />
              <FieldLabel
                className="min-h-11 min-w-0 flex-1 cursor-pointer items-center text-sm font-medium"
                htmlFor={inputId}
              >
                {item.label}
              </FieldLabel>
            </div>
            <ConsentPolicyTrigger item={item} onOpen={onOpenPolicy} />
          </Field>
        );
      })}
    </FieldSet>
  );
}

function ConsentPolicyTrigger({
  item,
  onOpen,
}: {
  readonly item: ConsentRequiredItem;
  readonly onOpen: (
    item: ConsentRequiredItem,
    trigger: HTMLButtonElement,
  ) => void;
}) {
  return (
    <Button
      className="h-auto min-h-11 shrink-0 px-0 text-cosmos-repository underline"
      type="button"
      variant="link"
      size="sm"
      aria-haspopup="dialog"
      onClick={(event) => onOpen(item, event.currentTarget)}
    >
      <span className="sr-only">{item.label} </span>전문 보기
    </Button>
  );
}
