'use client';

import { type ComponentProps } from 'react';
import { X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ConsentRequiredItem } from '@/lib/consent-policy';

export function ConsentPolicyCloseButton(props: ComponentProps<'button'>) {
  return (
    <Button
      data-slot="consent-policy-close"
      className="shrink-0 text-cosmos-copy hover:bg-cosmos-muted/10 hover:text-cosmos-copy"
      type="button"
      variant="ghost"
      size="icon"
      aria-label="전문 닫기"
      {...props}
    >
      <X aria-hidden="true" />
    </Button>
  );
}

export function ConsentPolicyDocumentFrame({
  item,
  className,
}: {
  readonly item: ConsentRequiredItem;
  readonly className?: string;
}) {
  return (
    <iframe
      className={cn('w-full rounded-card bg-cosmos-near', className)}
      sandbox=""
      src={item.documentUrl}
      title={`${item.label} 전문`}
    />
  );
}
