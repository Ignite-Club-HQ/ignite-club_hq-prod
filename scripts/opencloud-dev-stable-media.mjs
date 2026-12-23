import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { guard } from './opencloud/dev-auto.mjs';
import { identityFromPem } from './prod-connection-check.mjs';

const root = new URL('../', import.meta.url);
const load = file => JSON.parse(readFileSync(new URL(file, root)));
const canisterIds = new Map([
  ['g1', 'glatt-niaaa-aaac5-aadvq-cai'],
  ['g2', 'fsqsj-haaaa-aaac5-aad4a-cai'],
]);

export function target(config, peer, branch, group) {
  const canisterId = canisterIds.get(group);
  if (!canisterId) throw Error('Choose DEV group g1 or g2');
  const rows = guard({ config, peer, branch });
  const store = rows.find(row => row.scope === group && row.service === 'media_blob_store');
  if (store?.id !== canisterId || config.apiHost !== `https://${config.operatorId}.icp.net`) {
    throw Error('Unexpected DEV media store or engine host');
  }
  return store.id;
}

export async function switchStorage(store, apply, group) {
  const [before, status] = await Promise.all([store.get_usage(), store.stable_storage_status()]);
  if (!apply || status.enabled) return { usage: before, status };

  if (group === 'g2' && (before.total_bytes !== 0n || status.legacy_count !== 0n || status.indexed_count !== 0n)) {
    throw Error('DEV Group 2 must be empty before enabling stable storage');
  }
  if (status.legacy_count > 100n) throw Error('DEV store has more than 100 legacy files');
  let copiedBytes = 0n;
  for (let remaining = status.legacy_count; remaining > 0n; remaining--) {
    const result = await store.migrate_legacy_blob();
    if (!('Ok' in result)) throw Error(`Copy paused: ${result.Err}`);
    if (result.Ok.remaining !== remaining - 1n) throw Error('Live inventory changed during migration');
    copiedBytes += result.Ok.copied_bytes;
  }

  const migrated = await store.stable_storage_status();
  const usage = await store.get_usage();
  if (migrated.legacy_count !== 0n || migrated.indexed_count !== status.legacy_count + status.indexed_count ||
    usage.total_bytes !== before.total_bytes || usage.capacity_limit_bytes !== before.capacity_limit_bytes) {
    throw Error('Migration readback differs from the original inventory');
  }
  const enabled = await store.enable_stable_media_storage();
  if (!('Ok' in enabled)) throw Error(`Enable refused: ${enabled.Err}`);
  const after = await store.stable_storage_status();
  if (!after.enabled) throw Error('Stable storage still disabled after enable');
  return { usage, status: after, copiedBytes };
}

async function main() {
  const [mode, group, ...extra] = process.argv.slice(2);
  if (extra.length || !['check', 'migrate'].includes(mode)) throw Error('Choose check or migrate, then g1 or g2');
  const config = load('deploy/opencloud/dev.json');
  const id = target(config, load('deploy/opencloud/prod.json'), process.env.GITHUB_REF_NAME, group);
  const require = createRequire(new URL('frontend/package.json', root));
  const { Actor, HttpAgent } = require('@icp-sdk/core/agent');
  let identity;
  if (mode === 'migrate') {
    const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
    const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
    identity = identityFromPem(readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
    if (identity.getPrincipal().toText() !== config.controllers.governor) throw Error('Wrong DEV governor');
  }
  const agent = HttpAgent.createSync({
    host: config.apiHost, identity, shouldFetchRootKey: false,
    shouldVerifyQuerySignatures: true, retryTimes: 0,
  });
  const store = Actor.createActor(({ IDL: i }) => i.Service({
    get_usage: i.Func([], [i.Record({ total_bytes: i.Nat64, capacity_limit_bytes: i.Nat64 })], ['query']),
    stable_storage_status: i.Func([], [i.Record({ enabled: i.Bool, legacy_count: i.Nat, indexed_count: i.Nat })], ['query']),
    migrate_legacy_blob: i.Func([], [i.Variant({ Ok: i.Record({ remaining: i.Nat, copied_bytes: i.Nat }), Err: i.Text })], []),
    enable_stable_media_storage: i.Func([], [i.Variant({ Ok: i.Null, Err: i.Text })], []),
  }), { agent, canisterId: id });
  const state = await switchStorage(store, mode === 'migrate', group);
  console.log(`DEV ${group} ${id} ${JSON.stringify(state, (_, value) => typeof value === 'bigint' ? value.toString() : value)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
