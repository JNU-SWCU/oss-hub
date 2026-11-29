export interface ConsentRequiredItem {
  readonly key: string;
  readonly label: string;
  readonly documentUrl: string;
}

export interface AcceptConsentRequest {
  readonly policyVersion: string;
  readonly acceptedItems: readonly string[];
}

export function createConsentRequest(
  policy: {
    readonly policyVersion: string;
    readonly requiredItems: readonly ConsentRequiredItem[];
  },
  acceptedKeys: ReadonlySet<string>,
): AcceptConsentRequest | null {
  const requiredKeys = policy.requiredItems.map((item) => item.key);
  const isComplete =
    requiredKeys.length > 0 &&
    acceptedKeys.size === requiredKeys.length &&
    requiredKeys.every((key) => acceptedKeys.has(key));

  return isComplete
    ? { policyVersion: policy.policyVersion, acceptedItems: requiredKeys }
    : null;
}
