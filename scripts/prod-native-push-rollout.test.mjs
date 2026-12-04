import test from 'node:test';
import assert from 'node:assert/strict';
import { assertRequest, assertProdInventory, CONFIRMATIONS, LIVE_QUEUES } from './prod-native-push-rollout.mjs';
test('commission requires its own confirmation and uses the exact two PROD groups', () => {
  assert.throws(() => assertRequest('commission', CONFIRMATIONS.enable));
  assertRequest('commission', CONFIRMATIONS.commission);
  const config = {
    branch: 'prod', environment: 'opencloud-prod', apiHost: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
    groups: LIVE_QUEUES.map(notification_queue => ({ canisterIds: { notification_queue } })),
  };
  assertProdInventory(config);
  assert.throws(() => assertProdInventory({ ...config, groups: config.groups.slice(0, 1) }));
  assert.throws(() => assertProdInventory({ ...config, branch: 'main' }));
});
test('inspect needs no phrase', () => assertRequest('inspect', ''));
test('enable needs exact phrase', () => {
  assert.throws(() => assertRequest('enable', 'yes'));
  assertRequest('enable', CONFIRMATIONS.enable);
});
test('disable phrase cannot enable', () => assert.throws(() => assertRequest('enable', CONFIRMATIONS.disable)));
test('unknown action refused', () => assert.throws(() => assertRequest('purge', '')));
