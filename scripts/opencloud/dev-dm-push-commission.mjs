import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { identityFromPem } from '../prod-connection-check.mjs';

const host = 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net';
const identityCanister = 'h5lly-yyaaa-aaac5-aadqq-cai';
const groups = [
  ['gxejc-2iaaa-aaac5-aadxq-cai', 'gzgek-byaaa-aaac5-aadwq-cai'],
  ['fouiy-qaaaa-aaac5-aad6a-cai', 'f4s7b-4qaaa-aaac5-aad5a-cai'],
];
const url = 'https://ecsdwrarzfexssxtrymj.supabase.co/functions/v1/icp-dev-push-sender';

assert.equal(process.env.GITHUB_REF, 'refs/heads/main', 'DEV main required');
assert.equal(process.env.DM_PUSH_CONFIRMATION, 'ENABLE OPENCLOUD DEV DM PUSH', 'Explicit DEV DM push approval required');
const config = JSON.parse(readFileSync(new URL('../../deploy/opencloud/dev.json', import.meta.url)));
assert.equal(config.environment, 'opencloud-dev');
assert.equal(config.apiHost, host);
assert.equal(config.shared.identity_access, identityCanister);
assert.deepEqual(config.groups.map(group => [group.canisterIds.notification_queue, group.canisterIds.messaging_domain]), groups);

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { Actor, HttpAgent } = require('@icp-sdk/core/agent');
const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
const { Principal } = require('@icp-sdk/core/principal');
const operator = identityFromPem(readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
assert.equal(operator.getPrincipal().toText(), config.controllers.governor, 'DEV governor required');

async function senderInfo() {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(25_000) });
  assert.ok(response.ok, 'DEV sender status unavailable');
  const state = await response.json();
  assert.ok(Array.isArray(state.queues), 'DEV sender did not report its queue inventory');
  const queues = state.queues.filter(row => groups.some(([id]) => row.queue === id));
  assert.equal(new Set(queues.map(row => row.queue)).size, groups.length, 'Publish the DEV sender code before commissioning');
  const sender = Principal.fromText(state.sender);
  assert.ok(!sender.isAnonymous() && sender.toText() !== 'aaaaa-aa', 'Valid sender required');
  return { queues, sender };
}

const { sender } = await senderInfo();
const agent = await HttpAgent.create({ host, identity: operator, shouldSyncTime: false });
const queueIdl = ({ IDL: I }) => I.Service({
  native_push_configuration: I.Func([], [I.Record({ worker: I.Opt(I.Principal), queue: I.Principal, enabled: I.Bool })], ['query']),
  native_push_rollout: I.Func([], [I.Opt(I.Record({ enabled: I.Bool, started_at_ms: I.Nat64 }))], ['query']),
  read_group_opening_configuration: I.Func([], [I.Vec(I.Tuple(I.Text, I.Text))], []),
  configure_native_push_worker: I.Func([I.Principal], [I.Variant({ Ok: I.Null, Err: I.Text })], []),
  configure_native_push_rollout: I.Func([I.Bool, I.Principal], [I.Variant({ Ok: I.Nat64, Err: I.Text })], []),
});
const queues = await Promise.all(groups.map(async ([id, messaging]) => {
  const actor = Actor.createActor(queueIdl, { agent, canisterId: id });
  const [before, wiring] = await Promise.all([
    actor.native_push_configuration(), actor.read_group_opening_configuration(),
  ]);
  assert.equal(before.queue.toText(), id);
  const settings = new Map(wiring);
  assert.equal(settings.get('identity_access'), identityCanister);
  assert.equal(settings.get('messaging_domain'), messaging);
  assert.ok(!before.worker.length || before.worker[0].toText() === sender.toText(), 'Existing queue sender differs');
  return { id, actor, before };
}));

for (const { id, actor, before } of queues) {
  if (!before.worker.length) {
    assert.ok('Ok' in await actor.configure_native_push_worker(sender), 'DEV sender binding refused');
  }
  const after = await actor.native_push_configuration();
  assert.equal(after.worker[0]?.toText(), sender.toText(), 'DEV sender binding unconfirmed');
  assert.ok('Ok' in await actor.configure_native_push_rollout(true, sender), 'DEV DM push rollout refused');
  assert.equal((await actor.native_push_rollout())[0]?.enabled, true, 'DEV DM push rollout unconfirmed');
  console.log('DEV DM push configured for ' + id);
}
const after = await senderInfo();
assert.equal(after.sender.toText(), sender.toText(), 'DEV sender identity changed');
assert.ok(after.queues.every(row => row.commissioned === true), 'DEV sender did not see both bindings');
