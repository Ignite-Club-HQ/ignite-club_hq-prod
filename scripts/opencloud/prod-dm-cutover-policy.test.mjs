import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { clubIdentityBinding, missingProdCutoverSettings, prodDatabase, verifyProdEmailRouting, verifyProdThreadBindings } from './prod-dm-cutover-policy.mjs';
import { frontendEnv, inventory } from './deployment.mjs';
import { PROPOSED_ROUTING } from '../prod-sign-in-routing-policy.mjs';

const prod = JSON.parse(readFileSync(new URL('../../deploy/opencloud/prod.json', import.meta.url)));
const dev = JSON.parse(readFileSync(new URL('../../deploy/opencloud/dev.json', import.meta.url)));
const rows = inventory(prod);
const settings = () => new Map([
  ['IGNITE_ACCOUNT_ADMISSION_RELEASE', '1'], ['IGNITE_CLOUD_ENGINE', '1'], ['VETKD_KEY_NAME', 'key_1'],
  ['IGNITE_ACCOUNT_SERVICE_IDENTITY', prod.shared.identity_access],
]);

test('both PROD messaging and PII pairs must use their own canisters and preserve existing settings', () => {
  for (const group of prod.groups) {
    const messaging = rows.find(row => row.scope === group.id && row.service === 'messaging_domain');
    const pii = rows.find(row => row.scope === group.id && row.service === 'pii_access_control');
    const relay = missingProdCutoverSettings(messaging, prod, settings());
    assert.deepEqual(relay, { IGNITE_CHAT_VETKEYS_PROD: '1', IGNITE_DM_VETKEYS_PROD: '1', IGNITE_DM_PII_AUTHORITY: pii.id });
    const piiPatch = missingProdCutoverSettings(pii, prod, settings());
    assert.equal(piiPatch.IGNITE_DM_MESSAGING_AUTHORITY, messaging.id);
    assert.equal(piiPatch.IGNITE_CHAT_VETKEYS_PROD, '1');
    assert.equal(piiPatch.IGNITE_PII_RECOVERY_PROD, '1');
    assert.equal(relay.IGNITE_PII_RECOVERY_PROD, undefined);
    const retained = new Map([...settings(), ...Object.entries(relay), ['UNRELATED', 'value']]);
    assert.deepEqual(missingProdCutoverSettings(messaging, prod, retained), {});
    retained.set('IGNITE_DM_PII_AUTHORITY', dev.groups[0].canisterIds.pii_access_control);
    assert.throws(() => missingProdCutoverSettings(messaging, prod, retained), /Conflicting PROD setting/);
  }
});

test('the deployed PROD frontend, key services and notification queues use one release setting and exact group bindings', () => {
  assert.equal(frontendEnv(prod).IGNITE_LIVE_PROD_THREAD_VETKEYS, '1');
  assert.equal(frontendEnv(prod).IGNITE_LIVE_PROD_CHAT_KEY_REUSE, '1');
  assert.equal(frontendEnv(prod).IGNITE_LIVE_PROD_VETKEY_RECOVERY, '1');
  assert.equal(frontendEnv(dev).IGNITE_LIVE_PROD_VETKEY_RECOVERY, undefined);
  assert.equal(frontendEnv(prod).IGNITE_LIVE_DEV_CHAT_KEY_REUSE, undefined);
  assert.equal(frontendEnv(prod).IGNITE_LIVE_DEV_THREAD_VETKEYS, undefined);
  assert.equal(frontendEnv(dev).IGNITE_LIVE_PROD_THREAD_VETKEYS, undefined);
  assert.equal(frontendEnv(dev).IGNITE_LIVE_DEV_THREAD_VETKEYS, '1');
  const off = { ...prod, activation: { threadVetKeys: false } };
  assert.equal(frontendEnv(off).IGNITE_LIVE_PROD_THREAD_VETKEYS, undefined);
  assert.equal(frontendEnv(off).IGNITE_LIVE_PROD_VETKEY_RECOVERY, undefined);
  assert.equal(frontendEnv({ ...prod, activation: { ...prod.activation, chatKeyReuse: false } }).IGNITE_LIVE_PROD_CHAT_KEY_REUSE, undefined);
  for (const group of prod.groups) {
    const queue = rows.find(row => row.scope === group.id && row.service === 'notification_queue');
    assert.deepEqual(missingProdCutoverSettings(queue, prod, new Map()), { IGNITE_CHAT_VETKEYS_PROD: '1' });
    assert.deepEqual(missingProdCutoverSettings(queue, off, new Map()), {});
    const expected = group.canisterIds.messaging_domain;
    const foreign = dev.groups.find(candidate => candidate.id === group.id).canisterIds.messaging_domain;
    assert.doesNotThrow(() => verifyProdThreadBindings([['messaging_domain', expected]], { messaging_domain: expected }));
    for (const binding of [[], [['messaging_domain', foreign]], [['messaging_domain', expected], ['messaging_domain', foreign]]]) {
      assert.throws(() => verifyProdThreadBindings(binding, { messaging_domain: expected }), /Missing or foreign PROD thread binding/);
    }
    const { club_domain, competition_domain, notification_queue } = group.canisterIds;
    const messagingLinks = { club_domain, competition_domain, notification_queue };
    assert.doesNotThrow(() => verifyProdThreadBindings(Object.entries(messagingLinks), messagingLinks));
    assert.throws(() => verifyProdThreadBindings(Object.entries({ ...messagingLinks, club_domain: '' }), messagingLinks), /thread binding for club_domain/);
  }
});

test('private-name bindings are set once and cannot overwrite a foreign identity', () => {
  assert.equal(clubIdentityBinding([['identity_access', '']], prod.shared.identity_access), false);
  assert.equal(clubIdentityBinding([['identity_access', prod.shared.identity_access]], prod.shared.identity_access), true);
  assert.throws(() => clubIdentityBinding([['identity_access', dev.shared.identity_access]], prod.shared.identity_access), /Foreign/);
  assert.throws(() => clubIdentityBinding([], prod.shared.identity_access), /Missing/);
});

test('email preflight only makes bounded reads to the exact PROD database and requires both email clubs', async () => {
  const calls = [];
  let value = PROPOSED_ROUTING;
  const fetcher = async (url, args) => {
    calls.push([url, args.method]);
    return { ok: true, json: async () => url.endsWith('/auth/v1/settings') ? { external: { email: true } } : [{ value }] };
  };
  await verifyProdEmailRouting(prodDatabase, 'sb_publishable_fixture', fetcher);
  assert.deepEqual(calls, [
    [prodDatabase + '/auth/v1/settings', undefined],
    [prodDatabase + '/rest/v1/app_settings?select=value&key=eq.backend_routing_config', undefined],
  ]);
  value = { ...PROPOSED_ROUTING, emailAuthClubs: PROPOSED_ROUTING.emailAuthClubs.slice(1) };
  await assert.rejects(verifyProdEmailRouting(prodDatabase, 'sb_publishable_fixture', fetcher), /Bridgewater and Basket Range/);
  await assert.rejects(verifyProdEmailRouting(dev.supabase.url, 'sb_publishable_fixture', fetcher), /PROD Supabase/);
});

test('routing audit keeps its temporary signing file until the checker has returned', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/opencloud-prod-commission.yml', import.meta.url), 'utf8');
  const routing = workflow.split('if [[ "$MODE" == routing-* ]]; then')[1].split('else')[0];
  assert.match(routing, /scripts\/opencloud\/prod-routing-approval\.mjs/);
  assert.doesNotMatch(routing, /rm -f|identity import/);
  assert.match(workflow, /trap 'rm -rf "\$ICP_HOME"' EXIT/);
});
