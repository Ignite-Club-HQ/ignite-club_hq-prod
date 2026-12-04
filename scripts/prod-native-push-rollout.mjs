// Governor-only switch for all-member native push on the live alert queue.
// inspect reads only; enable/disable call configure_native_push_rollout with the
// queue's currently bound sender, then read the state back.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { identityFromPem } from './prod-connection-check.mjs';

const inventory = JSON.parse(readFileSync(new URL('../deploy/opencloud/prod.json', import.meta.url), 'utf8'));
export const LIVE_QUEUES = ['eslcn-laaaa-aaac5-aaehq-cai', 'hl3dx-biaaa-aaac5-aaeoa-cai'];
const LIVE_HOST = 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net';
const SENDER_URL = 'https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/icp-dev-push-sender';
export function assertProdInventory(data) {
  if (data.branch !== 'prod' || data.environment !== 'opencloud-prod' || data.apiHost !== LIVE_HOST ||
      JSON.stringify(data.groups.map(g => g.canisterIds.notification_queue)) !== JSON.stringify(LIVE_QUEUES)) {
    throw new Error('Unexpected OpenCloud PROD queue inventory');
  }
}
export const CONFIRMATIONS = { commission: 'COMMISSION PROD OPENCLOUD PUSH', enable: 'ENABLE PUSH FOR ALL MEMBERS', disable: 'DISABLE PUSH FOR ALL MEMBERS' };

export function assertRequest(action, confirmation) {
  if (!['inspect', 'commission', 'enable', 'disable'].includes(action)) throw new Error('Only inspect, commission, enable or disable supported');
  if (action !== 'inspect' && confirmation !== CONFIRMATIONS[action]) throw new Error(`Exact confirmation required: ${CONFIRMATIONS[action]}`);
}

export const idlFactory = ({ IDL }) => IDL.Service({
  native_push_rollout: IDL.Func([], [IDL.Opt(IDL.Record({ enabled: IDL.Bool, started_at_ms: IDL.Nat64 }))], ['query']),
  native_push_configuration: IDL.Func([], [IDL.Record({ worker: IDL.Opt(IDL.Principal), queue: IDL.Principal, enabled: IDL.Bool })], ['query']),
  configure_native_push_worker: IDL.Func([IDL.Principal], [IDL.Variant({ Ok: IDL.Null, Err: IDL.Text })], []),
  configure_native_push_rollout: IDL.Func([IDL.Bool, IDL.Principal], [IDL.Variant({ Ok: IDL.Nat64, Err: IDL.Text })], []),
});

export async function applyRolloutAction(action, queues, sender, hostedQueues) {
  if (action === 'inspect') return;
  if (!['commission', 'enable', 'disable'].includes(action)) throw new Error('Unsupported native push action');
  for (const { config, canisterId, rollout } of queues) {
    if (action === 'commission' && rollout?.enabled) throw new Error(`${canisterId} already has all-member push enabled`);
    if (config.worker.length && config.worker[0].toText() !== sender.toText()) throw new Error(`${canisterId} has a different sender`);
    if (action !== 'commission' && (!config.enabled || !hostedQueues.some(q => q.queue === canisterId && q.commissioned))) {
      throw new Error(`${canisterId} is not commissioned`);
    }
  }
  for (const { canisterId, actor, config } of queues) {
    if (action === 'commission') {
      if (!config.worker.length) {
        const res = await actor.configure_native_push_worker(sender);
        if ('Err' in res) throw new Error(`${canisterId} refused the sender binding`);
      }
      const after = await actor.native_push_configuration();
      if (after.worker[0]?.toText() !== sender.toText() || !after.enabled) throw new Error('Binding readback did not match');
      if ((await actor.native_push_rollout())[0]?.enabled !== false) throw new Error('Commissioned queue should have delivery paused');
      console.log(`${canisterId} sender bound, delivery paused`);
      continue;
    }
    const want = action === 'enable';
    const res = await actor.configure_native_push_rollout(want, sender);
    if ('Err' in res) throw new Error(`${canisterId} refused the rollout switch`);
    if ((await actor.native_push_rollout())[0]?.enabled !== want) throw new Error('Rollout readback did not match');
    console.log(`${canisterId} ${want ? 'all members' : 'paused'}`);
  }
}

async function main() {
  const env = process.env;
  assertRequest(env.ROLLOUT_ACTION, env.CONFIRMATION);
  assertProdInventory(inventory);
  if (env.GITHUB_REF !== 'refs/heads/prod' || env.IGNITE_ICP_ENV !== 'prod') throw new Error('PROD release context required');
  const require = createRequire(`${env.CHECK_DEPS_DIR}/package.json`);
  const { HttpAgent, Actor } = require('@icp-sdk/core/agent');
  const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
  const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
  const identity = identityFromPem(readFileSync(env.CHECK_KEY_PEM, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
  if (!env.PROD_GOVERNOR_PRINCIPAL || env.PROD_GOVERNOR_PRINCIPAL !== inventory.controllers.governor || identity.getPrincipal().toText() !== env.PROD_GOVERNOR_PRINCIPAL) throw new Error('Signing key is not the recorded governor');
  const { Principal } = require('@icp-sdk/core/principal');
  const agent = await HttpAgent.create({ host: LIVE_HOST, identity, shouldFetchRootKey: false });
  const queues = await Promise.all(LIVE_QUEUES.map(async canisterId => {
    const actor = Actor.createActor(idlFactory, { agent, canisterId });
    const config = await actor.native_push_configuration();
    if (config.queue.toText() !== canisterId) throw new Error('Sender configuration does not match the queue inventory');
    const rollout = (await actor.native_push_rollout())[0];
    console.log(`${canisterId} ${config.worker.length ? 'bound' : 'unbound'}, ${rollout?.enabled ? 'all members' : 'paused'}`);
    return { canisterId, actor, config, rollout };
  }));
  if (env.ROLLOUT_ACTION === 'inspect') return;

  const health = await fetch(SENDER_URL, { signal: AbortSignal.timeout(30_000) });
  if (!health.ok) throw new Error('PROD native sender health unavailable');
  const hosted = await health.json();
  const sender = Principal.fromText(hosted.sender);
  if (sender.isAnonymous() || LIVE_QUEUES.some(id => !hosted.queues?.some(q => q.queue === id))) {
    throw new Error('Hosted runner does not declare both PROD groups');
  }
  await applyRolloutAction(env.ROLLOUT_ACTION, queues, sender, hosted.queues);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
