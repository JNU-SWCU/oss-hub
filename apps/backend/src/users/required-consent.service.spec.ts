import { RequiredConsentService } from './required-consent.service';

const service = new RequiredConsentService();

const keys = [
  'PRIVACY_COLLECTION',
  'GITHUB_ACTIVITY',
  'ORG_REPOSITORY_TERMS',
] as const;
const policy = {
  policyVersion: 'current',
  requiredItems: keys.map((key) => ({ key })),
};

describe('RequiredConsentService', () => {
  it('accepts all required items regardless of order', () => {
    expect(
      service.evaluate(
        {
          policyVersion: policy.policyVersion,
          acceptedItems: [...keys].reverse(),
        },
        policy,
      ),
    ).toBe('accepted');
  });

  it.each([
    ['a missing item', keys.slice(0, 2)],
    ['a duplicate in place of a required item', [keys[0], keys[0], keys[2]]],
    [
      'an unrelated item in place of a required item',
      [keys[0], keys[1], 'OTHER'],
    ],
    ['an extra duplicate', [...keys, keys[0]]],
  ] as const)('rejects %s', (_label, acceptedItems) => {
    expect(
      service.evaluate(
        { policyVersion: policy.policyVersion, acceptedItems },
        policy,
      ),
    ).toBe('missing-required-items');
  });

  it('reports a stale version before evaluating the items', () => {
    expect(
      service.evaluate({ policyVersion: 'stale', acceptedItems: [] }, policy),
    ).toBe('stale-policy');
  });
});
