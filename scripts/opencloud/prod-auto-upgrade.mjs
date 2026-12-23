import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { identityFromPem } from '../prod-connection-check.mjs';
import { reconciliationPlan, MANAGEMENT_PROXY } from './dev-auto.mjs';
import { validateMappings } from './deployment.mjs';
import { clubIdentityBinding, missingProdCutoverSettings, verifyProdEmailRouting, verifyProdThreadBindings } from './prod-dm-cutover-policy.mjs';
import { spawnSync } from 'node:child_process';
const [beforeRef, afterRef, work] = process.argv.slice(2);

const config = JSON.parse(fs.readFileSync('deploy/opencloud/prod.json'));
const peer = JSON.parse(fs.readFileSync('deploy/opencloud/dev.json'));
if(process.env.GITHUB_REF_NAME!=='prod'||config.environment!=='opencloud-prod'||config.applicationKey!=='ignite_prod_v2'||config.operatorId!==MANAGEMENT_PROXY) throw Error('Wrong PROD target');
const rows=validateMappings(config,peer);
if(rows.length!==32||rows.some(r=>!r.id))throw Error('Incomplete PROD inventory');
if(process.env.OPENCLOUD_PROD_AUTO_DEPLOY!=='true')throw Error('Automatic deployment disabled');
const m = JSON.parse(fs.readFileSync(path.join(work,'manifest.json')));
if(m.environment!=='opencloud-prod'||m.applicationKey!=='ignite_prod_v2'||m.canisters.length!==32||m.engine.operatorId!==MANAGEMENT_PROXY) throw Error('Wrong manifest');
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

if (!/^[a-f0-9]{40}$/.test(beforeRef) || !/^[a-f0-9]{40}$/.test(afterRef) || /^0+$/.test(beforeRef) ||
  afterRef !== process.env.GITHUB_SHA) throw Error('Explicit commit range required');
const diff=spawnSync('git',['diff','--name-only',beforeRef,afterRef],{encoding:'utf8'});
if(diff.status!==0)throw Error('Cannot determine changes');

await verifyProdEmailRouting(config.supabase.url, process.env.PROD_SUPABASE_PUBLISHABLE_KEY);
console.log('Bridgewater and Basket Range PROD email routing verified');
const repairs = new Map();
const threadVetKeys = config.activation?.threadVetKeys === true;
const relevantServices = ['identity_access', 'club_domain', 'messaging_domain', 'pii_access_control'];
if (threadVetKeys) relevantServices.push('notification_queue');
const relevant = rows.filter(row => relevantServices.includes(row.service));
if (relevant.length !== (threadVetKeys ? 9 : 7)) throw Error('Incomplete PROD messaging and private-name settings inventory');
for (const row of relevant) {
 const live = await status(row.id); verifyControllers(live);
 if (live.module_hash.length !== 1) throw Error('Missing installed module ' + row.name);
 const environment = live.settings.environment_variables;
 const vars = new Map(environment.map(v => [v.name, v.value]));
 if (vars.size !== environment.length) throw Error('Duplicate PROD environment setting ' + row.name);
 const patch = missingProdCutoverSettings(row, config, vars);
 if (Object.keys(patch).length) repairs.set(row.id, patch);
}
const clubLinks = rows.filter(row => row.service === 'club_domain').map(row => ({
 name: row.name,
 messaging: config.groups.find(group => group.id === row.scope).canisterIds.messaging_domain,
 actor: Actor.createActor(() => I.Service({
  read_group_opening_configuration: I.Func([], [I.Vec(I.Tuple(I.Text, I.Text))], []),
  link_display_identity_authority: I.Func([P], [I.Variant({Ok:I.Null,Err:I.Text})], []),
  get_app_config: I.Func([I.Text], [I.Opt(I.Text)], ['query']),
  set_app_config: I.Func([I.Text, I.Text], [I.Variant({Ok:I.Null,Err:I.Text})], []),
  read_club_website_payment_active: I.Func([I.Text], [I.Variant({Ok:I.Bool,Err:I.Text})], []),
 }), {agent, canisterId: row.id}),
}));
const advertisingPaymentsKey = 'commercial_ads_payments_canister';
const paymentCanister = config.advertisingPaymentsCanister;
if (typeof paymentCanister !== 'string' || paymentCanister === 'aaaaa-aa' ||
  pid(paymentCanister).isAnonymous() || pid(paymentCanister).toText() !== paymentCanister || clubLinks.length !== 2) {
 throw Error('Invalid production advertising payment authority or group inventory');
}

async function checkAdvertisingPaymentSettings({actor, name}) {
 const [source, legacy, current] = await Promise.all([
  actor.get_app_config(advertisingPaymentsKey),
  actor.get_app_config('commercial_ads_enabled_v1'),
  actor.get_app_config('commercial_ads_enabled_v2'),
 ]);
 if (source.length && source[0] !== paymentCanister) throw Error('Conflicting advertising payment authority on ' + name);
 if (!source.length && [legacy, current].some(([value]) => value !== undefined && value !== 'false')) {
  throw Error('Keep both commercial ad controls off before binding the payment authority on ' + name);
 }
 return source.length > 0;
}

const advertisingPaymentBindings = await Promise.all(clubLinks.map(checkAdvertisingPaymentSettings));
const verifyAdvertisingPaymentRoutes = advertisingPaymentBindings.includes(false) ||
 diff.stdout.split(/\r?\n/).includes('deploy/opencloud/prod.json');
for (const {actor, messaging} of clubLinks) {
 const wiring = await actor.read_group_opening_configuration();
 clubIdentityBinding(wiring, config.shared.identity_access);
 if (threadVetKeys) verifyProdThreadBindings(wiring, { messaging_domain: messaging });
}
const threadLinks = threadVetKeys ? rows.filter(row => ['messaging_domain', 'notification_queue'].includes(row.service)).map(row => {
 const ids = config.groups.find(group => group.id === row.scope).canisterIds;
 const links = row.service === 'notification_queue' ? { messaging_domain: ids.messaging_domain } : {
  club_domain: ids.club_domain, competition_domain: ids.competition_domain, notification_queue: ids.notification_queue,
 };
 return { name: row.name, links, actor: Actor.createActor(() => I.Service({
  read_group_opening_configuration: I.Func([], [I.Vec(I.Tuple(I.Text, I.Text))], []),
 }), {agent, canisterId: row.id}) };
}) : [];
for (const {actor, links} of threadLinks) verifyProdThreadBindings(await actor.read_group_opening_configuration(), links);

// Reconcile the entire release, including services missed by earlier failed pushes.
const planned=reconciliationPlan(rows,null).targets;

// Shared-chat readers and scheduler must be ready before messaging enforces encrypted sends.
const upgradeOrder = service => service === 'identity_access' ? 2 : threadVetKeys && service === 'messaging_domain' ? 1 : 0;
const targets=planned.sort((a,b)=>upgradeOrder(a.service)-upgradeOrder(b.service)).map(t=>{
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
for (const target of targets) {
 const live = await status(target.id); verifyControllers(live);
 if (!moduleHash(live)) throw Error('Empty target ' + target.name);
 if (repairs.has(target.id) && target.service !== 'identity_access' && target.upgradePersistence !== 'keep') {
  throw Error('PROD settings repair requires keep persistence ' + target.name);
 }
 if (relevant.some(row => row.id === target.id)) {
  const patch = missingProdCutoverSettings(target, config, new Map(live.settings.environment_variables.map(v => [v.name, v.value])));
  if (JSON.stringify(patch) !== JSON.stringify(repairs.get(target.id) ?? {})) throw Error('PROD settings changed during preflight ' + target.name);
 }
 before.set(target.id, live);
}

const Upgrade=I.Record({skip_pre_upgrade:I.Opt(I.Bool),wasm_memory_persistence:I.Opt(I.Variant({keep:I.Null,replace:I.Null}))});
for(const t of targets){
 let old=before.get(t.id);
 const repair=repairs.get(t.id);
 if(repair){
  const live=await status(t.id);verifyControllers(live);
  if(settings(live)!==settings(old)||moduleHash(live)!==moduleHash(old))throw Error('Concurrent settings change '+t.name);
  const vars=new Map(live.settings.environment_variables.map(v=>[v.name,v.value]));
  for(const [k,v] of Object.entries(repair)){if(vars.has(k)&&vars.get(k)!==v)throw Error('Conflicting PROD settings');vars.set(k,v);}
  const env=[...vars].map(([name,value])=>({name,value}));
  await call('update_settings',I.Record({canister_id:P,settings:I.Record({environment_variables:I.Opt(E)})}),{canister_id:pid(t.id),settings:{environment_variables:[env]}});
  const after=await status(t.id);verifyControllers(after);
  const actual=new Map(after.settings.environment_variables.map(v=>[v.name,v.value]));
  if(actual.size!==vars.size||env.some(x=>actual.get(x.name)!==x.value)||moduleHash(after)!==moduleHash(old)||after.settings.wasm_memory_limit!==old.settings.wasm_memory_limit)throw Error('PROD settings readback mismatch');
  old=after;
 }
 if((!repair||t.service==='identity_access')&&moduleHash(old)===t.moduleSha256){console.log('Unchanged '+t.name);continue;}
 const check=async()=>{const s=await status(t.id);verifyControllers(s);if(settings(s)!==settings(old))throw Error('Settings changed '+t.name);return s;};
 if(moduleHash(await check())!==moduleHash(old))throw Error('Concurrent module change');
 const chunks=[];await call('clear_chunk_store',Target,{canister_id:pid(t.id)});
 for(let i=0;i<t.wasm.length;i+=1000000){const chunk=t.wasm.subarray(i,i+1000000);const [r]=await call('upload_chunk',I.Record({canister_id:P,chunk:B}),{canister_id:pid(t.id),chunk},[I.Record({hash:B})]);if(Buffer.from(r.hash).toString('hex')!==hash(chunk))throw Error('Chunk mismatch');chunks.push({hash:r.hash});}
 if(moduleHash(await check())!==moduleHash(old))throw Error('Concurrent module change');
 await call('install_chunked_code',I.Record({mode:I.Variant({upgrade:I.Opt(Upgrade)}),target_canister:P,store_canister:I.Opt(P),chunk_hashes_list:I.Vec(I.Record({hash:B})),wasm_module_hash:B,arg:B,sender_canister_version:I.Opt(I.Nat64)}),{mode:{upgrade:[{skip_pre_upgrade:[false],wasm_memory_persistence:t.upgradePersistence==='keep'?[{keep:null}]:[]}]},target_canister:pid(t.id),store_canister:[],chunk_hashes_list:chunks,wasm_module_hash:Buffer.from(t.moduleSha256,'hex'),arg:new Uint8Array(t.arg),sender_canister_version:[]});
 if(moduleHash(await check())!==t.moduleSha256)throw Error('Upgrade hash mismatch '+t.name);
 console.log('Upgraded and verified '+t.name);
}

// Set-once display-only authority. An already bound foreign service fails preflight.
for (const {name, actor, messaging} of clubLinks) {
 if (!clubIdentityBinding(await actor.read_group_opening_configuration(), config.shared.identity_access)) {
  const result = await actor.link_display_identity_authority(pid(config.shared.identity_access));
  if (!('Ok' in result)) throw Error('PROD private-name binding refused ' + name + ': ' + result.Err);
 }
 const wiring = await actor.read_group_opening_configuration();
 if (!clubIdentityBinding(wiring, config.shared.identity_access)) {
  throw Error('PROD private-name binding readback failed ' + name);
 }
 if (threadVetKeys) verifyProdThreadBindings(wiring, { messaging_domain: messaging });
 console.log('Private-name club identity verified ' + name);
}

for (const {name, actor, links} of threadLinks) {
 verifyProdThreadBindings(await actor.read_group_opening_configuration(), links);
 console.log('Encrypted thread authorities verified ' + name);
}

for (const group of clubLinks) {
 if (!await checkAdvertisingPaymentSettings(group)) {
  const result = await group.actor.set_app_config(advertisingPaymentsKey, paymentCanister);
  if (!('Ok' in result)) throw Error('Advertising payment binding refused on ' + group.name);
 }
 if (!await checkAdvertisingPaymentSettings(group)) throw Error('Advertising payment binding readback failed on ' + group.name);
 if (verifyAdvertisingPaymentRoutes) {
  const route = await group.actor.read_club_website_payment_active('');
  if (!('Ok' in route) || route.Ok !== false) throw Error('Advertising payment route failed verification on ' + group.name);
 }
 console.log('Advertising payment authority verified on ' + group.name);
}
