import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { identityFromPem } from '../prod-connection-check.mjs';
import { guard, MANAGEMENT_PROXY } from './dev-auto.mjs';
import { CHAT_TARGETS, CHAT_IDENTITY, activateChat, verifyState } from './dev-chat-activation-policy.mjs';

const [mode, work] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync('deploy/opencloud/dev.json'));
const peer = JSON.parse(fs.readFileSync('deploy/opencloud/prod.json'));
const rows = guard({ config, peer, branch: process.env.GITHUB_REF_NAME });
assert.equal(config.shared.identity_access, CHAT_IDENTITY);
const targets = rows.filter(r => r.service === 'messaging_domain');
assert.deepEqual(targets.map(r => r.id).sort(), [...CHAT_TARGETS].sort());
const require = createRequire(path.resolve('frontend/package.json'));
const { HttpAgent, Actor } = require('@icp-sdk/core/agent');
const { IDL: I } = require('@icp-sdk/core/candid');
const { Principal } = require('@icp-sdk/core/principal');
const { Ed25519KeyIdentity } = require('@icp-sdk/core/identity');
const { Secp256k1KeyIdentity } = require('@icp-sdk/core/identity/secp256k1');
const identity = identityFromPem(fs.readFileSync(process.env.GOVERNOR_PEM_FILE, 'utf8'), { Ed25519KeyIdentity, Secp256k1KeyIdentity });
assert.equal(identity.getPrincipal().toText(), config.controllers.governor, 'Wrong DEV governor');
const agent = await HttpAgent.create({ host: config.apiHost, identity, shouldFetchRootKey: false });
const B = I.Vec(I.Nat8), P = I.Principal, E = I.Vec(I.Record({ name: I.Text, value: I.Text }));
const proxy = Actor.createActor(() => I.Service({ proxy: I.Func([I.Record({ method: I.Text, args: B, canister_id: P, cycles: I.Nat })], [I.Variant({ Ok: I.Record({ result: B }), Err: I.Variant({ CallFailed: I.Record({ reason: I.Text }), InsufficientCycles: I.Record({ available: I.Nat, required: I.Nat }), UnauthorizedUser: I.Null }) })], []) }), { agent, canisterId: MANAGEMENT_PROXY });
const pid = text => Principal.fromText(text);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const call = async (method, type, arg, returns = []) => {
  try {
    const result = await proxy.proxy({ method, args: new Uint8Array(I.encode([type], [arg])), canister_id: pid('aaaaa-aa'), cycles: 0n });
    if (!('Ok' in result)) throw Error('refused');
    return I.decode(returns, Uint8Array.from(result.Ok.result));
  } catch {
    throw Error(`${method} refused or reply unknown; stop and run check before any retry`);
  }
};
const manifest = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json')));
assert.equal(manifest.environment, 'opencloud-dev');
assert.equal(manifest.applicationKey, 'ignite_dev_v2');
assert.equal(manifest.canisters.length, 32);
const artifacts = new Map();
for (const target of targets) {
  const row = manifest.canisters.find(r => r.id === target.id && r.service === target.service);
  assert.ok(row && row.upgradePersistence === 'keep', 'Missing reviewed messaging artifact');
  assert.equal(row.initArgs, `(principal "${config.controllers.governor}")`, 'Unexpected messaging upgrade argument');
  const file = path.resolve(work, row.wasm);
  assert.ok(file.startsWith(path.resolve(work) + path.sep), 'Artifact path escaped work directory');
  const compressed = fs.readFileSync(file), wasm = gunzipSync(compressed);
  assert.equal(hash(compressed), row.wasmSha256);
  assert.equal(hash(wasm), row.moduleSha256);
  artifacts.set(target.id, { row, wasm });
}
const Target = I.Record({ canister_id: P });
const Status = I.Record({ module_hash: I.Opt(B), settings: I.Record({ controllers: I.Vec(P), environment_variables: E, wasm_memory_limit: I.Nat }) });
const expectedControllers = [MANAGEMENT_PROXY, config.controllers.owner, config.controllers.connectedIdentity, config.controllers.governor].sort();
const inspect = async target => {
  const [state] = await call('canister_status', Target, { canister_id: pid(target.id) }, [Status]);
  const controllers = state.settings.controllers.map(p => p.toText()).sort();
  assert.deepEqual(controllers, expectedControllers, 'Controller mismatch');
  const moduleHash = Buffer.from(state.module_hash[0] ?? []).toString('hex');
  assert.equal(moduleHash, artifacts.get(target.id).row.moduleSha256, 'Installed code differs from reviewed artifact; no reload allowed');
  return { moduleHash, controllers, env: state.settings.environment_variables, memoryLimit: state.settings.wasm_memory_limit };
};
const configure = (target, env) => call('update_settings', I.Record({ canister_id: P, settings: I.Record({ environment_variables: I.Opt(E) }) }), { canister_id: pid(target.id), settings: { environment_variables: [env] } });
const reload = async (target, expected) => {
  const { wasm, row } = artifacts.get(target.id), chunks = [];
  await call('clear_chunk_store', Target, { canister_id: pid(target.id) });
  for (let offset = 0; offset < wasm.length; offset += 1000000) {
    const chunk = wasm.subarray(offset, offset + 1000000);
    const [result] = await call('upload_chunk', I.Record({ canister_id: P, chunk: B }), { canister_id: pid(target.id), chunk }, [I.Record({ hash: B })]);
    assert.equal(Buffer.from(result.hash).toString('hex'), hash(chunk), 'Chunk hash mismatch');
    chunks.push({ hash: result.hash });
  }
  verifyState(await inspect(target), expected, 'Target changed during upload');
  const Upgrade = I.Record({ skip_pre_upgrade: I.Opt(I.Bool), wasm_memory_persistence: I.Opt(I.Variant({ keep: I.Null, replace: I.Null })) });
  await call('install_chunked_code', I.Record({ mode: I.Variant({ upgrade: I.Opt(Upgrade) }), target_canister: P, store_canister: I.Opt(P), chunk_hashes_list: I.Vec(I.Record({ hash: B })), wasm_module_hash: B, arg: B, sender_canister_version: I.Opt(I.Nat64) }), {
    mode: { upgrade: [{ skip_pre_upgrade: [false], wasm_memory_persistence: [{ keep: null }] }] }, target_canister: pid(target.id), store_canister: [], chunk_hashes_list: chunks, wasm_module_hash: Buffer.from(row.moduleSha256, 'hex'), arg: new Uint8Array(I.encode([P], [pid(config.controllers.governor)])), sender_canister_version: [],
  });
};
await activateChat({ mode, confirmation: process.env.CONFIRMATION, targets, inspect, configure, reload, report: (target, status, state) => {
  const flags = state.env.filter(v => ['IGNITE_DEV_PRIVATE_CHAT_PILOT', 'IGNITE_DEV_PRIVATE_CHAT_ALL_ACCOUNTS'].includes(v.name));
  const text = `${target.name}: ${status}; module=${state.moduleHash}; chatFlagsEnabled=${flags.filter(v => v.value === '1').length}/2\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
} });