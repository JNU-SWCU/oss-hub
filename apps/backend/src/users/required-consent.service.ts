import { Injectable } from '@nestjs/common';

@Injectable()
export class RequiredConsentService {
  evaluate(
    input: {
      readonly policyVersion: string;
      readonly acceptedItems: readonly string[];
    },
    policy: {
      readonly policyVersion: string;
      readonly requiredItems: readonly { readonly key: string }[];
    },
  ): 'accepted' | 'stale-policy' | 'missing-required-items' {
    if (input.policyVersion !== policy.policyVersion) {
      return 'stale-policy';
    }

    const accepted = new Set(input.acceptedItems);
    return input.acceptedItems.length === policy.requiredItems.length &&
      policy.requiredItems.every((item) => accepted.has(item.key))
      ? 'accepted'
      : 'missing-required-items';
  }
}
