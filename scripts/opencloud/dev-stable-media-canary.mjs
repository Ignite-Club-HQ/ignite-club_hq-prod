import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { guard } from './dev-auto.mjs';
import { identityFromPem } from '../prod-connection-check.mjs';

const root = new URL('../../', import.meta.url);
const load = file => JSON.parse(readFileSync(new URL(file, root)));
const canisterId = 'fsqsj-haaaa-aaac5-aad4a-cai';

export function canaryTarget(config, peer, branch) {
  const rows = guard({ config, peer, branch });
  const target = rows.find(row => row.scope === 'g2' && row.service === 'media_blob_store');
  if (target?.id !== canisterId || config.apiHost !== `https://${config.operatorId}.icp.net`) {
    throw Error('Unexpected DEV Group 2 media canary or engine host');
  }
  return target.id;
}

export async function checkCanary(store, enable = false) {
  async function readEmptyStore() {
    const [usage, storage] = await Promise.all([store.get_usage(), store.stable_storage_status()]);
    if (usage.total_bytes !== 0n || storage.legacy_count !== 0n || storage.indexed_count !== 0n) {
      throw Error('DEV Group 2 store contains media');
    }
    if (!usage.accepting_uploads) throw Error('DEV Group 2 store is not accepting uploads');
    return { enabled: storage.enabled, limit: usage.capacity_limit_bytes };
  }

  const before = await readEmptyStore();
  if (!enable || before.enabled) return before;
  let result;
  try {
    // The canister also checks for pending uploads and legacy files at commit.
    result = await store.enable_stable_media_storage();
  } catch {
    throw Error('Enable reply uncertain. Use the read-only check before considering another enable run.');
  }
  if (!('Ok' in result)) throw Error('DEV Group 2 declined the stable storage switch');
  const after = await readEmptyStore();
  if (!after.enabled || after.limit !== before.limit) {
    throw Error('DEV Group 2 stable storage readback did not match the requested state');
  }
  return after;
}

async function main() {
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || !['check', 'enable'].includes(mode)) throw Error('Choose check or enable');
  const config = load('deploy/opencloud/dev.json');
  const id = canaryTarget(config, load('deploy/opencloud/prod.json'), process.env.GITHUB_REF_NAME);
  const require = createRequire(new URL('frontend/package.json', root));
  const { Actor, HttpAgent } = require('@icp-sdk/core/agent');
  let identity;
  if (mode === 'enable') {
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
    get_usage: i.Func([], [i.Record({ total_bytes: i.Nat64, capacity_limit_bytes: i.Nat64, accepting_uploads: i.Bool })], ['query']),
    stable_storage_status: i.Func([], [i.Record({ enabled: i.Bool, legacy_count: i.Nat, indexed_count: i.Nat })], ['query']),
    enable_stable_media_storage: i.Func([], [i.Variant({ Ok: i.Null, Err: i.Text })], []),
  }), { agent, canisterId: id });
  const state = await checkCanary(store, mode === 'enable');
  console.log(`DEV Group 2 ${id}: empty, stable storage ${state.enabled ? 'enabled' : 'disabled'}, capacity limit ${state.limit} bytes`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
