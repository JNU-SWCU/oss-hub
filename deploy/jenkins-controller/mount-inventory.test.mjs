import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInventory, missingMounts } from './mount-inventory.mjs';

test('mounted directory includes descendants but not adjacent paths', () => {
  assert.deepEqual(
    missingMounts(
      [
        '/var/lib/oss-hub',
        '/var/lib/oss-hub/edge/cert',
        '/var/lib/oss-hub-ci/edge',
        '/etc/machine-id',
        '/etc/oss-hub/env',
      ],
      [
        {
          type: 'bind',
          source: '/var/lib/oss-hub',
          target: '/var/lib/oss-hub',
        },
        {
          type: 'volume',
          source: '/etc/machine-id',
          target: '/etc/machine-id',
        },
        { type: 'bind', source: '/etc/oss-hub', target: '/config' },
      ],
    ),
    ['/etc/machine-id', '/etc/oss-hub/env', '/var/lib/oss-hub-ci/edge'],
  );
});

test('actual app Compose and pipeline paths fit the controller inventory', () => {
  const required = checkInventory();
  for (const path of [
    '/etc/machine-id',
    '/var/lib/oss-hub/edge/letsencrypt',
    '/var/lib/oss-hub/secrets/current/collection.pem',
  ]) {
    assert.ok(required.includes(path), path);
  }
});
