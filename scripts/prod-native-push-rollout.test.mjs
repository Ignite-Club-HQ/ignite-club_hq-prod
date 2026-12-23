import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRolloutAction, assertRequest, assertProdInventory, CONFIRMATIONS, LIVE_QUEUES } from './prod-native-push-rollout.mjs';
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

function rolloutQueues(sender, isBound = false) {
  return LIVE_QUEUES.map(canisterId => {
    const config = { enabled: isBound, worker: isBound ? [sender] : [] };
    const rollout = { enabled: false, started_at_ms: 0n };
    const calls = [];
    const actor = {
      async configure_native_push_worker(worker) {
        assert.equal(worker, sender);
        config.worker = [worker];
        config.enabled = true;
        calls.push(['bind', worker]);
        return { Ok: null };
      },
      async native_push_configuration() { return config; },
      async native_push_rollout() { return [rollout]; },
      async configure_native_push_rollout(enabled, worker) {
        assert.equal(worker, sender);
        rollout.enabled = enabled;
        calls.push(['rollout', enabled, worker]);
        return { Ok: 1n };
      },
    };
    return { canisterId, config, rollout, actor, calls };
  });
}

test('both PROD queues commission while paused and activate for all accounts', async () => {
  const sender = { toText: () => 'worker' };
  const queues = rolloutQueues(sender);
  await applyRolloutAction('commission', queues, sender, []);
  for (const q of queues) assert.deepEqual(q.calls, [['bind', sender]]);
  const hosted = queues.map(q => ({ queue: q.canisterId, commissioned: true }));
  await applyRolloutAction('enable', queues, sender, hosted);
  await applyRolloutAction('disable', queues, sender, hosted);
  for (const q of queues) {
    assert.deepEqual(q.calls, [['bind', sender], ['rollout', true, sender], ['rollout', false, sender]]);
  }
});

test('checks both sender bindings before enabling delivery on either group', async () => {
  const sender = { toText: () => 'worker' };
  const queues = rolloutQueues(sender, true);
  const partialHealth = [{ queue: queues[0].canisterId, commissioned: true }];
  await assert.rejects(applyRolloutAction('enable', queues, sender, partialHealth), /not commissioned/);
  for (const q of queues) assert.deepEqual(q.calls, []);
});
