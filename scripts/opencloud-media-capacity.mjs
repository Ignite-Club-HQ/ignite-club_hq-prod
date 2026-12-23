import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { identityFromPem } from './prod-connection-check.mjs';

const root = new URL('../', import.meta.url);
const load = name => JSON.parse(readFileSync(new URL(`deploy/opencloud/${name}.json`, root)));
const expected = {
  dev: { ref: 'main', key: 'ignite_dev_v2', g1: 'glatt-niaaa-aaac5-aadvq-cai', g2: 'fsqsj-haaaa-aaac5-aad4a-cai' },
  prod: { ref: 'prod', key: 'ignite_prod_v2', g1: 'eopy4-4aaaa-aaac5-aaefq-cai', g2: 'hx7zg-wiaaa-aaac5-aaema-cai' },
};
const [, , environment, group, mode, artifact] = process.argv;
const target = expected[environment];
if (!target || !['g1', 'g2'].includes(group) || !['check', 'raise'].includes(mode) || process.env.GITHUB_REF_NAME !== target.ref) {
  throw Error('Choose the exact OpenCloud environment, group and operation on its deployment branch');
}
const config = load(environment);
const id = target[group];
const operator = 's53an-5aaaa-aaac5-aaaaa-cai';
if (config.environment !== `opencloud-${environment}` || config.applicationKey !== target.key ||
  config.operatorId !== operator || config.apiHost !== `https://${operator}.icp.net` ||
  config.groups.find(row => row.id === group)?.canisterIds.media_blob_store !== id) {
  throw Error('OpenCloud media target changed');
}

const require = createRequire(new URL('frontend/package.json', root));
const { Actor, HttpAgent } = require('@icp-sdk/core/agent');
const { IDL: i } = require('@icp-sdk/core/candid');
const { Principal } = require('@icp-sdk/core/principal');
const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
const identity = identityFromPem(readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
if (identity.getPrincipal().toText() !== config.controllers.governor) throw Error('Wrong OpenCloud governor');
const agent = HttpAgent.createSync({ host: config.apiHost, identity, shouldFetchRootKey: false, shouldVerifyQuerySignatures: true, retryTimes: 0 });
const ok = (response, description) => {
  if (!('Ok' in response)) throw Error(`${description} declined${typeof response.Err === 'string' ? ': ' + response.Err : ''}`);
  return response.Ok;
};
const Result = i.Variant({ Ok: i.Null, Err: i.Text });
const store = Actor.createActor(() => i.Service({
  get_usage: i.Func([], [i.Record({ total_bytes: i.Nat64, capacity_limit_bytes: i.Nat64, accepting_uploads: i.Bool })], ['query']),
  stable_storage_status: i.Func([], [i.Record({ enabled: i.Bool, legacy_count: i.Nat, indexed_count: i.Nat, allocated_bytes: i.Nat64 })], ['query']),
  read_pending_uploads: i.Func([], [i.Variant({ Ok: i.Vec(i.Record({ id: i.Text })), Err: i.Text })], []),
  set_capacity_limit: i.Func([i.Nat64], [Result], []),
}), { agent, canisterId: id });

const bytes = i.Vec(i.Nat8);
const envType = i.Vec(i.Record({ name: i.Text, value: i.Text }));
const proxy = Actor.createActor(() => i.Service({
  proxy: i.Func([i.Record({ method: i.Text, args: bytes, canister_id: i.Principal, cycles: i.Nat })], [i.Variant({
    Ok: i.Record({ result: bytes }), Err: i.Variant({ CallFailed: i.Record({ reason: i.Text }),
      InsufficientCycles: i.Record({ available: i.Nat, required: i.Nat }), UnauthorizedUser: i.Null }),
  })], []),
}), { agent, canisterId: operator });
const canister = { canister_id: Principal.fromText(id) };
const canisterType = i.Record({ canister_id: i.Principal });
async function management(method, type, payload, outputs = []) {
  const result = ok(await proxy.proxy({ method, args: new Uint8Array(i.encode([type], [payload])),
    canister_id: Principal.managementCanister(), cycles: 0n }), method);
  return i.decode(outputs, Uint8Array.from(result.result))[0];
}
const statusType = i.Record({ module_hash: i.Opt(bytes), settings: i.Record({
  controllers: i.Vec(i.Principal), environment_variables: envType,
}) });
const status = () => management('canister_status', canisterType, canister, [statusType]);
const flag = 'IGNITE_MEDIA_LARGE_CAPACITY';
const targetLimit = 12n * 1024n ** 3n;
const hash = value => createHash('sha256').update(value).digest('hex');
const getHash = row => Buffer.from(row.module_hash[0] ?? []).toString('hex');
function checkGovernor(row) {
  if (![operator, config.controllers.governor].every(p => row.settings.controllers.some(c => c.toText() === p))) {
    throw Error('OpenCloud media controller verification failed');
  }
}
async function readStore() {
  const [usage, storage] = await Promise.all([store.get_usage(), store.stable_storage_status()]);
  if (!storage.enabled || storage.legacy_count !== 0n) throw Error('Store is not fully on stable media');
  return { usage, storage };
}
const report = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v);
const initial = await readStore();
const before = await status();
checkGovernor(before);
const observedHash = getHash(before);
const beforeEnv = new Map(before.settings.environment_variables.map(row => [row.name, row.value]));
console.log(report({ environment, group, id, moduleHash: observedHash, largeModeSetting: beforeEnv.get(flag) === '1', ...initial }));

if (mode === 'raise' && initial.usage.capacity_limit_bytes < targetLimit) {
  const first = await store.set_capacity_limit(targetLimit);
  if (!('Ok' in first)) {
    if (!first.Err.includes('capacity cannot exceed 2 GiB')) throw Error('Capacity change declined: ' + first.Err);
    if (!artifact) throw Error('This running module needs large-capacity mode and an exact-module reload artifact');
    const gz = readFileSync(new URL(`artifacts/media_blob_store.wasm.gz`, new URL(artifact + '/', root)));
    const wasm = gunzipSync(gz);
    if (hash(wasm) !== observedHash) throw Error('Reload artifact does not match the running module');
    if (ok(await store.read_pending_uploads(), 'Pending upload check').length) throw Error('Let pending uploads finish before reload');

    const env = new Map(beforeEnv);
    env.set(flag, '1');
    const nextEnvironment = Array.from(env, ([name, value]) => ({ name, value }));
    if (beforeEnv.get(flag) !== '1') {
      await management('update_settings', i.Record({ canister_id: i.Principal, settings: i.Record({ environment_variables: i.Opt(envType) }) }),
        { ...canister, settings: { environment_variables: [nextEnvironment] } });
    }

    const verifySettings = async () => {
      const current = await status();
      checkGovernor(current);
      const actual = new Map(current.settings.environment_variables.map(row => [row.name, row.value]));
      const previousControllers = before.settings.controllers.map(c => c.toText()).sort().join(',');
      if (getHash(current) !== observedHash || actual.size !== env.size ||
          Array.from(env).some(([name, value]) => actual.get(name) !== value) ||
          current.settings.controllers.map(c => c.toText()).sort().join(',') !== previousControllers) {
        throw Error('Media module, controllers or environment settings changed unexpectedly');
      }
    };
    await verifySettings();

    const chunks = [];
    for (let start = 0; start < wasm.length; start += 1_000_000) {
      const chunk = wasm.subarray(start, start + 1_000_000);
      const result = await management('upload_chunk', i.Record({ canister_id: i.Principal, chunk: bytes }),
        { ...canister, chunk }, [i.Record({ hash: bytes })]);
      if (Buffer.from(result.hash).toString('hex') !== hash(chunk)) throw Error('Upload chunk hash mismatch');
      chunks.push({ hash: result.hash });
    }
    await verifySettings();
    if (ok(await store.read_pending_uploads(), 'Pending upload check').length) throw Error('Let pending uploads finish before reload');
    const upgrade = i.Record({ skip_pre_upgrade: i.Opt(i.Bool), wasm_memory_persistence: i.Opt(i.Variant({ keep: i.Null, replace: i.Null })) });
    await management('install_chunked_code', i.Record({ mode: i.Variant({ upgrade: i.Opt(upgrade) }),
      target_canister: i.Principal, store_canister: i.Opt(i.Principal), chunk_hashes_list: i.Vec(i.Record({ hash: bytes })),
      wasm_module_hash: bytes, arg: bytes, sender_canister_version: i.Opt(i.Nat64) }), {
      mode: { upgrade: [{ skip_pre_upgrade: [false], wasm_memory_persistence: [{ keep: null }] }] },
      target_canister: canister.canister_id, store_canister: [], chunk_hashes_list: chunks,
      wasm_module_hash: Buffer.from(observedHash, 'hex'), arg: new Uint8Array(i.encode([], [])), sender_canister_version: [],
    });
    await verifySettings();
    ok(await store.set_capacity_limit(targetLimit), 'Set media capacity');
  }
  const after = await readStore();
  if (after.usage.capacity_limit_bytes !== targetLimit || after.usage.total_bytes !== initial.usage.total_bytes ||
    after.storage.indexed_count !== initial.storage.indexed_count || !after.usage.accepting_uploads) {
    throw Error('Media store readback differs from the expected cap or original inventory');
  }
  console.log(report({ environment, group, id, ...after }));
}
