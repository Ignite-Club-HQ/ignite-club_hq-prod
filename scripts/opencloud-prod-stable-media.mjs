import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { identityFromPem } from './prod-connection-check.mjs';

async function switchStorage(store, group, apply) {
  async function read() {
    const [usage, status] = await Promise.all([store.get_usage(), store.stable_storage_status()]);
    return { usage, status };
  }

  const before = await read();
  if (!apply || before.status.enabled) return { before, after: before, copiedBytes: 0n };
  if (group === 'g2' && (before.usage.total_bytes !== 0n ||
      before.status.legacy_count !== 0n || before.status.indexed_count !== 0n)) {
    throw Error('PROD Group 2 must be empty for direct enable');
  }
  if (before.status.legacy_count > 100n) throw Error('Unexpected PROD legacy inventory');

  let copiedBytes = 0n;
  for (let remaining = before.status.legacy_count; remaining > 0n; remaining--) {
    const result = await store.migrate_legacy_blob();
    if (!('Ok' in result)) throw Error(`Copy paused: ${result.Err}`);
    if (result.Ok.remaining !== remaining - 1n) throw Error('Legacy inventory changed during copy');
    copiedBytes += result.Ok.copied_bytes;
  }

  const verify = ({ usage, status }) => {
    if (status.legacy_count !== 0n || status.indexed_count !== before.status.legacy_count + before.status.indexed_count ||
        usage.total_bytes !== before.usage.total_bytes || usage.capacity_limit_bytes !== before.usage.capacity_limit_bytes) {
      throw Error('PROD media count, bytes or capacity did not match the preflight');
    }
  };
  verify(await read());
  const result = await store.enable_stable_media_storage();
  if (!('Ok' in result)) throw Error(`Switch refused: ${result.Err}`);
  const after = await read();
  verify(after);
  if (!after.status.enabled) throw Error('Stable writes were not enabled');
  return { before, after, copiedBytes };
}

const root = new URL('../', import.meta.url);
const load = name => JSON.parse(readFileSync(new URL(`deploy/opencloud/${name}.json`, root)));
const config = load('prod');
const dev = load('dev');
const targets = new Map([['g1', 'eopy4-4aaaa-aaac5-aaefq-cai'], ['g2', 'hx7zg-wiaaa-aaac5-aaema-cai']]);
const [mode, group] = process.argv.slice(2);
if (!['check', 'migrate'].includes(mode) || !targets.has(group) || process.env.GITHUB_REF_NAME !== 'prod') {
  throw Error('Select a known PROD group and check or migrate on the prod branch');
}
const id = targets.get(group);
if (config.environment !== 'opencloud-prod' || config.applicationKey !== 'ignite_prod_v2' ||
    config.apiHost !== 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net' ||
    config.groups.find(row => row.id === group)?.canisterIds.media_blob_store !== id ||
    dev.groups.some(row => Object.values(row.canisterIds).includes(id))) {
  throw Error('Unexpected OpenCloud PROD media target');
}

const require = createRequire(new URL('frontend/package.json', root));
const { Actor, HttpAgent } = require('@icp-sdk/core/agent');
let identity;
if (mode === 'migrate') {
  const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
  const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
  identity = identityFromPem(readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
  if (identity.getPrincipal().toText() !== config.controllers.governor) throw Error('Wrong PROD governor');
}
const agent = HttpAgent.createSync({
  host: config.apiHost, identity, shouldFetchRootKey: false, shouldVerifyQuerySignatures: true, retryTimes: 0,
});
const store = Actor.createActor(({ IDL: i }) => i.Service({
  get_usage: i.Func([], [i.Record({ total_bytes: i.Nat64, capacity_limit_bytes: i.Nat64 })], ['query']),
  stable_storage_status: i.Func([], [i.Record({ enabled: i.Bool, legacy_count: i.Nat, indexed_count: i.Nat })], ['query']),
  migrate_legacy_blob: i.Func([], [i.Variant({ Ok: i.Record({ remaining: i.Nat, copied_bytes: i.Nat }), Err: i.Text })], []),
  enable_stable_media_storage: i.Func([], [i.Variant({ Ok: i.Null, Err: i.Text })], []),
}), { agent, canisterId: id });
try {
  const report = await switchStorage(store, group, mode === 'migrate');
  console.log(`OpenCloud PROD ${group} ${id} ${JSON.stringify(report, (_, v) => typeof v === 'bigint' ? v.toString() : v)}`);
} catch (error) {
  if (error.message.startsWith('Copy paused:') || error.message.startsWith('Switch refused:')) {
    console.error(error.message);
  }
  console.error('PROD media operation stopped. Check the live counts before another write.');
  process.exitCode = 1;
}
