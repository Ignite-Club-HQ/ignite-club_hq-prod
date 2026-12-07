import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dmCutoverSettings, threadCutoverSettings } from './dev-dm-cutover-policy.mjs';
import { frontendEnv } from './deployment.mjs';

const load = name => JSON.parse(readFileSync(new URL('../../deploy/opencloud/' + name + '.json', import.meta.url)));

test('pairs the exact two DEV messaging and PII authorities reciprocally', () => {
  const config = load('dev');
  const settings = dmCutoverSettings(config);
  assert.equal(settings.size, 4);
  for (const { canisterIds: { messaging_domain: messaging, pii_access_control: pii } } of config.groups) {
    assert.deepEqual(settings.get(messaging), { IGNITE_DM_VETKEYS_DEV: '1', IGNITE_DM_PII_AUTHORITY: pii });
    assert.deepEqual(settings.get(pii), { IGNITE_DM_VETKEYS_DEV: '1', IGNITE_DM_MESSAGING_AUTHORITY: messaging });
  }
});

test('refuses PROD and a mixed deployment', () => {
  const dev = load('dev');
  const prod = load('prod');
  assert.throws(() => dmCutoverSettings(prod), /Pinned DEV/);
  dev.groups[0].canisterIds.pii_access_control = prod.groups[0].canisterIds.pii_access_control;
  assert.throws(() => dmCutoverSettings(dev), /Pinned DEV/);
});

test('enables all six existing DEV messaging, relay and queue canisters with the matching frontend', () => {
  const dev = load('dev');
  const prod = load('prod');
  const settings = threadCutoverSettings(dev);
  assert.deepEqual([...settings.keys()].sort(), dev.groups.flatMap(group =>
    ['messaging_domain', 'pii_access_control', 'notification_queue'].map(service => group.canisterIds[service])).sort());
  assert.ok([...settings.values()].every(value => value.IGNITE_CHAT_VETKEYS_DEV === '1'));
  assert.equal(frontendEnv(dev).IGNITE_LIVE_DEV_THREAD_VETKEYS, '1');
  assert.equal(frontendEnv(dev).IGNITE_LIVE_DEV_CHAT_KEY_REUSE, '1');
  assert.equal(frontendEnv(dev).IGNITE_LIVE_PROD_CHAT_KEY_REUSE, undefined);
  assert.equal(frontendEnv(prod).IGNITE_LIVE_DEV_CHAT_KEY_REUSE, undefined);
  assert.equal(frontendEnv(prod).IGNITE_LIVE_PROD_CHAT_KEY_REUSE, undefined);
  assert.throws(() => threadCutoverSettings({ ...prod, activation: dev.activation }), /Pinned DEV/);
  assert.equal(frontendEnv({ ...prod, activation: dev.activation }).IGNITE_LIVE_DEV_THREAD_VETKEYS, undefined);
  dev.groups[0].canisterIds.notification_queue = prod.groups[0].canisterIds.notification_queue;
  assert.throws(() => threadCutoverSettings(dev), /Pinned DEV thread notification queue/);
});
