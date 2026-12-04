import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { identityFromPem } from '../prod-connection-check.mjs';
import { guard, activation, MANAGEMENT_PROXY } from './dev-auto.mjs';
import { rewardAuthoritySettings } from './dev-reward-authorities.mjs';
import { dmCutoverSettings, threadCutoverSettings } from './dev-dm-cutover-policy.mjs';
const [planFile, work] = process.argv.slice(2);

const config = JSON.parse(fs.readFileSync('deploy/opencloud/dev.json'));
const peer = JSON.parse(fs.readFileSync('deploy/opencloud/prod.json'));
const rows = guard({config,peer,branch:process.env.GITHUB_REF_NAME});
if (!activation(config).autoDeploy) throw Error('Automatic deployment disabled');
const m = JSON.parse(fs.readFileSync(path.join(work,'manifest.json')));
if(m.environment!=='opencloud-dev'||m.applicationKey!=='ignite_dev_v2'||m.canisters.length!==32||m.engine.operatorId!==MANAGEMENT_PROXY) throw Error('Wrong manifest');
const require = createRequire(path.resolve('frontend/package.json'));
const {HttpAgent,Actor}=require('@icp-sdk/core/agent');
const {IDL:I}=require('@icp-sdk/core/candid');
const {Principal}=require('@icp-sdk/core/principal');
const {Ed25519KeyIdentity}=require('@icp-sdk/core/identity');
const {Secp256k1KeyIdentity}=require('@icp-sdk/core/identity/secp256k1');
const identity=identityFromPem(fs.readFileSync(process.env.GOVERNOR_PEM_FILE,'utf8'),{Ed25519KeyIdentity,Secp256k1KeyIdentity});
if(identity.getPrincipal().toText()!==config.controllers.governor) throw Error('Wrong governor');
const agent=await HttpAgent.create({host:config.apiHost,identity,shouldFetchRootKey:false});
// Poll instead of sync replies: the SDK throws on a certified 'processing' sync status during long management calls.
{const sendCall=agent.call.bind(agent);agent.call=(c,o,i)=>sendCall(c,{...o,callSync:false},i);}
const B=I.Vec(I.Nat8), P=I.Principal, E=I.Vec(I.Record({name:I.Text,value:I.Text}));
const proxy=Actor.createActor(()=>I.Service({proxy:I.Func([I.Record({method:I.Text,args:B,canister_id:P,cycles:I.Nat})],[I.Variant({Ok:I.Record({result:B}),Err:I.Variant({CallFailed:I.Record({reason:I.Text}),InsufficientCycles:I.Record({available:I.Nat,required:I.Nat}),UnauthorizedUser:I.Null})})],[])}),{agent,canisterId:MANAGEMENT_PROXY});
const pid = text => Principal.fromText(text);
const call=async(method,type,arg,returns=[])=>{const r=await proxy.proxy({method,args:new Uint8Array(I.encode([type],[arg])),canister_id:pid('aaaaa-aa'),cycles:0n});if(!('Ok' in r))throw Error('Proxy refused '+method);return I.decode(returns,Uint8Array.from(r.Ok.result));};
const Target=I.Record({canister_id:P});
const Status=I.Record({module_hash:I.Opt(B),settings:I.Record({controllers:I.Vec(P),environment_variables:E,wasm_memory_limit:I.Nat})});
const status=async id=>(await call('canister_status',Target,{canister_id:pid(id)},[Status]))[0];
const hash=b=>createHash('sha256').update(b).digest('hex');
const expected=[MANAGEMENT_PROXY,config.controllers.owner,config.controllers.connectedIdentity,config.controllers.governor].sort();
const verifyControllers=s=>{if(JSON.stringify(s.settings.controllers.map(p=>p.toText()).sort())!==JSON.stringify(expected))throw Error('Controller mismatch');};

const plan=JSON.parse(fs.readFileSync(planFile));
const targets=plan.targets.map(t=>{
 const r=rows.find(x=>x.name===t.name&&x.id===t.id&&x.service===t.service&&x.scope===t.scope);
 const a=m.canisters.find(x=>x.name===t.name&&x.id===t.id&&x.service===t.service);
 if(!r||!a||r.service==='frontend')throw Error('Wrong target');
 const gz=fs.readFileSync(path.join(work,a.wasm)),wasm=gunzipSync(gz);
 if(hash(gz)!==a.wasmSha256||hash(wasm)!==a.moduleSha256)throw Error('Artifact mismatch '+r.name);
 const g=config.controllers.governor;let arg;
 if(a.initArgs==='()')arg=I.encode([],[]);
 else if(a.initArgs===`(principal "${g}")`)arg=I.encode([P],[pid(g)]);
 else if(a.initArgs===`(record { governor = principal "${g}" })`)arg=I.encode([I.Record({governor:P})],[{governor:pid(g)}]);
 else throw Error('Unknown constructor');
 return {...a,wasm,arg};
});
if(new Set(targets.map(t=>t.id)).size!==targets.length)throw Error('Duplicate targets');
const moduleHash=s=>Buffer.from(s.module_hash[0]??[]).toString('hex');
const settings=s=>JSON.stringify({controllers:s.settings.controllers.map(p=>p.toText()).sort(),env:s.settings.environment_variables.map(v=>[v.name,v.value]).sort(),limit:String(s.settings.wasm_memory_limit)});
const before=new Map();
for(const t of targets){const s=await status(t.id);verifyControllers(s);if(!moduleHash(s))throw Error('Empty target '+t.name);before.set(t.id,s);}
const dm = dmCutoverSettings(config);
const thread = threadCutoverSettings(config);
const rewards = rewardAuthoritySettings(config);
if ([...rewards.keys()].some(id => !targets.some(target => target.id === id))) throw Error('DEV rewards requires complete authority pairs');
if ([...dm.keys(), ...thread.keys()].some(id => !targets.some(target => target.id === id))) throw Error('DEV encryption cutover needs both complete canister groups');
if (thread.size && config.groups.some(group => ['club_domain', 'competition_domain'].some(service =>
  !targets.some(target => target.id === group.canisterIds[service])))) throw Error('DEV thread cutover needs the current roster authorities');
const EnvUpdate = I.Record({ canister_id: P, settings: I.Record({ environment_variables: I.Opt(E) }) });
const Upgrade=I.Record({skip_pre_upgrade:I.Opt(I.Bool),wasm_memory_persistence:I.Opt(I.Variant({keep:I.Null,replace:I.Null}))});
for(const t of targets){
 let old=before.get(t.id);
 const desired = dm.has(t.id) || thread.has(t.id) || rewards.has(t.id) ? { ...dm.get(t.id), ...thread.get(t.id), ...rewards.get(t.id) } : null;
 let settingsChanged = false;
 if (desired) {
  const live = await status(t.id);
  verifyControllers(live);
  if (settings(live) !== settings(old) || moduleHash(live) !== moduleHash(old)) throw Error('Concurrent DEV DM settings change ' + t.name);
  const env = new Map(live.settings.environment_variables.map(v => [v.name, v.value]));
  if (env.get('IGNITE_ACCOUNT_ADMISSION_RELEASE') !== '1' || env.get('IGNITE_ACCOUNT_SERVICE_IDENTITY') !== config.shared.identity_access) {
    throw Error('DEV DM requires the existing admission authority ' + t.name);
  }
  for (const [name, value] of Object.entries(desired)) {
    if (env.has(name) && env.get(name) !== value) throw Error('Conflicting DEV DM authority ' + t.name);
    if (!env.has(name)) { env.set(name, value); settingsChanged = true; }
  }
  if (dm.has(t.id)) for (const name of ['IGNITE_DEV_PRIVATE_CHAT_PILOT', 'IGNITE_DEV_PRIVATE_CHAT_ALL_ACCOUNTS']) {
    settingsChanged = env.delete(name) || settingsChanged;
  }
  if (settingsChanged) {
    const environment = Array.from(env, ([name, value]) => ({ name, value }));
    await call('update_settings', EnvUpdate, { canister_id: pid(t.id), settings: { environment_variables: [environment] } });
    const after = await status(t.id);
    verifyControllers(after);
    const actual = new Map(after.settings.environment_variables.map(v => [v.name, v.value]));
    if (moduleHash(after) !== moduleHash(live) || after.settings.wasm_memory_limit !== live.settings.wasm_memory_limit ||
      actual.size !== env.size || environment.some(v => actual.get(v.name) !== v.value)) throw Error('DEV DM settings readback mismatch');
    old = after;
  }
 }
 if(!settingsChanged && moduleHash(old)===t.moduleSha256){console.log('Unchanged '+t.name);continue;}
 const check=async()=>{const s=await status(t.id);verifyControllers(s);if(settings(s)!==settings(old))throw Error('Settings changed '+t.name);return s;};
 if(moduleHash(await check())!==moduleHash(old))throw Error('Concurrent module change');
 const chunks=[];await call('clear_chunk_store',Target,{canister_id:pid(t.id)});
 for(let i=0;i<t.wasm.length;i+=1000000){const chunk=t.wasm.subarray(i,i+1000000);const [r]=await call('upload_chunk',I.Record({canister_id:P,chunk:B}),{canister_id:pid(t.id),chunk},[I.Record({hash:B})]);if(Buffer.from(r.hash).toString('hex')!==hash(chunk))throw Error('Chunk mismatch');chunks.push({hash:r.hash});}
 if(moduleHash(await check())!==moduleHash(old))throw Error('Concurrent module change');
 await call('install_chunked_code',I.Record({mode:I.Variant({upgrade:I.Opt(Upgrade)}),target_canister:P,store_canister:I.Opt(P),chunk_hashes_list:I.Vec(I.Record({hash:B})),wasm_module_hash:B,arg:B,sender_canister_version:I.Opt(I.Nat64)}),{mode:{upgrade:[{skip_pre_upgrade:[false],wasm_memory_persistence:t.upgradePersistence==='keep'?[{keep:null}]:[]}]},target_canister:pid(t.id),store_canister:[],chunk_hashes_list:chunks,wasm_module_hash:Buffer.from(t.moduleSha256,'hex'),arg:new Uint8Array(t.arg),sender_canister_version:[]});
 if(moduleHash(await check())!==t.moduleSha256)throw Error('Upgrade hash mismatch '+t.name);
 console.log('Upgraded and verified '+t.name);
}

const { idlFactory: messagingIdl } = await import('../../frontend/src/lab/bindings/messaging_domain/declarations/messaging_domain.did.js');
for (const target of targets.filter(row => row.service === 'messaging_domain' && dm.has(row.id))) {
  const installed = await status(target.id);
  verifyControllers(installed);
  if (moduleHash(installed) !== target.moduleSha256) throw Error('DEV DM retirement requires the verified release module');
  const actor = Actor.createActor(messagingIdl, { agent, canisterId: pid(target.id) });
  const result = await actor.retire_dev_dm_mls();
  if (!('Ok' in result)) throw Error('DEV DM retirement was refused ' + target.name);
  console.log('DEV DM retirement confirmed ' + target.name);
}
