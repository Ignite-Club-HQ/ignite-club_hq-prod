import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dmCutoverSettings } from './dev-dm-cutover-policy.mjs';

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
