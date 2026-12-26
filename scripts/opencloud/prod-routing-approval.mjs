
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { identityFromPem } from '../prod-connection-check.mjs';
import { validate } from './deployment.mjs';
import { groupApprovalConfiguration } from '../../frontend/src/live/groupApproval.ts';
import { verifyRemovalWiring, ADMISSION_DOMAINS, admissionSwitchPatch, mergeEnvironment } from '../../frontend/src/live/groupRemovalWiring.ts';
import {basePlan} from './base-admission.mjs';
const mode=process.argv[2];
if(mode==='open-base' && (process.env.CONFIRMATION!=='OPEN OPENCLOUD PROD BASE' ||
   process.env.GITHUB_EVENT_NAME!=='workflow_dispatch' || process.env.GITHUB_RUN_ATTEMPT!=='1'))
  throw Error('Explicit manual production opening required');
if (!['check','approve','open-base','repair-bindings','repair-admission','repair-test-demo-club'].includes(mode)) throw Error('Explicit mode required');
if (mode==='repair-test-demo-club' && process.env.CONFIRMATION!=='RESTORE IGNITE TEST DEMO CLUB') throw Error('Explicit test club repair confirmation required');
const config = JSON.parse(fs.readFileSync('deploy/opencloud/prod.json'));
const peer = JSON.parse(fs.readFileSync('deploy/opencloud/dev.json'));
if(process.env.GITHUB_REF_NAME!=='prod'||config.environment!=='opencloud-prod'||config.applicationKey!=='ignite_prod_v2'||config.apiHost!=='https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net')throw Error('Wrong PROD target');
const MANAGEMENT_PROXY=config.operatorId;
const rows=validate({...config,supabase:{...config.supabase,publishableKey:config.supabase.publishableKey||'sb_publishable_OFFLINE_INSTALL_VALIDATION'}},peer);
const require = createRequire(path.resolve('frontend/package.json'));
const {HttpAgent,Actor}=require('@icp-sdk/core/agent');
const {IDL:I}=require('@icp-sdk/core/candid');
const {Principal}=require('@icp-sdk/core/principal');
const {Ed25519KeyIdentity}=require('@icp-sdk/core/identity');
const {Secp256k1KeyIdentity}=require('@icp-sdk/core/identity/secp256k1');
const identity=identityFromPem(fs.readFileSync(process.env.GOVERNOR_PEM_FILE,'utf8'),{Ed25519KeyIdentity,Secp256k1KeyIdentity});
if(identity.getPrincipal().toText()!==config.controllers.governor) throw Error('Wrong governor');
const agent=await HttpAgent.create({host:config.apiHost,identity,shouldFetchRootKey:false});
const B=I.Vec(I.Nat8), P=I.Principal, E=I.Vec(I.Record({name:I.Text,value:I.Text}));
const proxy=Actor.createActor(()=>I.Service({proxy:I.Func([I.Record({method:I.Text,args:B,canister_id:P,cycles:I.Nat})],[I.Variant({Ok:I.Record({result:B}),Err:I.Variant({CallFailed:I.Record({reason:I.Text}),InsufficientCycles:I.Record({available:I.Nat,required:I.Nat}),UnauthorizedUser:I.Null})})],[])}),{agent,canisterId:MANAGEMENT_PROXY});
const pid = text => Principal.fromText(text);
const call=async(method,type,arg,returns=[])=>{const r=await proxy.proxy({method,args:new Uint8Array(I.encode([type],[arg])),canister_id:pid('aaaaa-aa'),cycles:0n});if(!('Ok' in r))throw Error('Proxy refused '+method);return I.decode(returns,Uint8Array.from(r.Ok.result));};
const Target=I.Record({canister_id:P});
const Status=I.Record({module_hash:I.Opt(B),settings:I.Record({controllers:I.Vec(P),environment_variables:E,wasm_memory_limit:I.Nat})});
const status=async id=>(await call('canister_status',Target,{canister_id:pid(id)},[Status]))[0];
const hash=b=>createHash('sha256').update(b).digest('hex');
const expectedControllers=[MANAGEMENT_PROXY,config.controllers.owner,config.controllers.connectedIdentity,config.controllers.governor].sort();
const verifyControllers=s=>{if(JSON.stringify(s.settings.controllers.map(p=>p.toText()).sort())!==JSON.stringify(expectedControllers))throw Error('Controller mismatch');};

const T=I.Text,N=I.Nat64,V=I.Vec,R=I.Record;
const Domain=R({domain:T,canister:P}), DP=R({domain:T,canister:P,subnet:P});
const Group=R({id:T,target_alias:T,domains:V(Domain),accepting:I.Bool,photo_store:I.Opt(P),assigned_clubs:I.Nat32,max_clubs:I.Nat32,heap_budget_bytes:N,heap_bytes:N,cycles:N,min_cycles:N,observed_at_ns:N});
const Placement=R({group_id:T,deployment_id:T,deployment_revision:N,host:T,network_kind:T,primary_subnet:P,approved_subnets:V(P),additional_subnets_enabled:I.Bool,domains:V(DP)});
const Page=R({groups:V(Group),placements:V(Placement),revision:N,next_cursor:I.Opt(T),configuration_revision:I.Opt(N)});
const invoke=async(id,method,types,args,ret=I.Null)=>{
 const actor=Actor.createActor(()=>I.Service({[method]:I.Func(types,[I.Variant({Ok:ret,Err:T})],[])}),{agent,canisterId:id});
 const out=await actor[method](...args);if(!('Ok' in out))throw Error(method+': '+out.Err);console.log(method+' OK');return out.Ok;
};
const router=config.shared.shard_router,id=config.shared.identity_access;
let page=await invoke(router,'read_group_registry_page',[T,I.Opt(N),I.Opt(T),I.Nat32],['opencloud-prod',[],[],64],Page);
if(page.next_cursor.length||page.groups.length!==2||page.placements.length!==2||page.revision<4n)throw Error('Unexpected registry');
const eq=(a,b)=>a.toText()===b;
for(const [i,g] of config.groups.entries()){
 const name=i===0?'base':'g2', live=page.groups.find(x=>x.id===name),p=page.placements.find(x=>x.group_id===name);
 const domains=Object.entries(g.canisterIds).filter(([k])=>k!=='media_blob_store').concat([['secret_workload_identity',config.shared.secret_workload_identity]]);
 if(!live||!p||live.max_clubs!==g.maxClubs||live.target_alias!==config.environment||live.photo_store.length!==1||!eq(live.photo_store[0],g.canisterIds.media_blob_store)||p.deployment_revision!==1n||p.host!==config.apiHost||p.network_kind!=='cloud_engine'||p.deployment_id!==config.environment||p.additional_subnets_enabled||!eq(p.primary_subnet,config.subnetId)||p.approved_subnets.length!==1||!eq(p.approved_subnets[0],config.subnetId)||live.domains.length!==domains.length||p.domains.length!==domains.length||domains.some(([k,v])=>!live.domains.some(d=>d.domain===k&&eq(d.canister,v))||!p.domains.some(d=>d.domain===k&&eq(d.canister,v)&&eq(d.subnet,config.subnetId))))throw Error('Group mismatch '+name);
}


if(router!=='fwgn7-saaaa-aaac5-aaebq-cai'||page.configuration_revision.length!==1)throw Error('Unexpected PROD routing state');
if (mode === 'repair-test-demo-club') {
  const club = '0daae828-b3f3-4185-8ebc-22684f5c2241';
  const groupId = 'base';
  const alias = 'opencloud-prod';
  verifyControllers(await status(router));
  const Assignment = R({ club_id: T, group_id: T, revision: N });
  const restore = await invoke(router, 'restore_existing_club_assignment',
    [T, T, T, N], [club, alias, groupId, page.revision], Assignment);
  if (restore.club_id !== club || restore.group_id !== groupId ||
      restore.revision < 1n || restore.revision > page.revision + 1n) throw Error('Unexpected assignment receipt');

  const after = await invoke(router, 'read_group_registry_page', [T, I.Opt(N), I.Opt(T), I.Nat32],
    [alias, [restore.revision > page.revision ? restore.revision : page.revision], [], 64], Page);
  const actual = await invoke(router, 'read_hosted_club_assignment', [T, T, N],
    [club, alias, after.revision], Assignment);
  if (actual.club_id !== restore.club_id || actual.group_id !== restore.group_id ||
      actual.revision !== restore.revision || after.configuration_revision[0] !== page.configuration_revision[0] ||
      after.next_cursor.length || after.groups.length !== page.groups.length) throw Error('Assignment readback mismatch');
  for (const group of page.groups) {
    const current = after.groups.find(row => row.id === group.id);
    const repaired = group.id === groupId && restore.revision > page.revision;
    if (!current || current.accepting !== group.accepting ||
        current.assigned_clubs !== group.assigned_clubs + Number(repaired)) throw Error('Unexpected group admission change');
  }
  console.log('Ignite Test Demo Club assignment verified in its existing PROD group');
  process.exit(0);
}

const statuses=new Map();
const evidence=[];
for(const r of rows.filter(r=>r.service!=='frontend')){
 const s=await status(r.id);verifyControllers(s);
 if(s.module_hash.length!==1||s.module_hash[0].length!==32)throw Error('Missing module '+r.name);
 statuses.set(r.id,s.settings.environment_variables);
 evidence.push({id:r.id,moduleHash:Buffer.from(s.module_hash[0]).toString('hex')});
}
const bindingPlans=[];
for(const g of page.groups){
 const club=g.domains.find(d=>d.domain==='club_domain').canister.toText();
 const env=new Map(statuses.get(club).map(e=>[e.name,e.value]));
 const desired={IGNITE_NEW_CLUB_PLACEMENT_ROUTER:router,IGNITE_NEW_CLUB_PLACEMENT_GROUP:g.id,IGNITE_NEW_CLUB_PLACEMENT_TARGET:'opencloud-prod'};
 const mismatches=Object.keys(desired).filter(k=>env.get(k)!==desired[k]);
 for(const k of mismatches) console.log(g.id+' '+k+': '+(env.has(k)?'different':'missing'));
 if(mismatches.length) bindingPlans.push({club,desired,env});
}
if(mode==='repair-bindings'){
 const canonical=entries=>JSON.stringify([...entries].sort(([a],[b])=>a.localeCompare(b)));
 for(const p of bindingPlans){
  if(!['fndr2-iyaaa-aaac5-aaeda-cai','ggvhz-oaaaa-aaac5-aaejq-cai'].includes(p.club))throw Error('Unexpected repair target');
  const before=await status(p.club);verifyControllers(before);
  const current=new Map(before.settings.environment_variables.map(e=>[e.name,e.value]));
  if(canonical(current)!==canonical(p.env))throw Error('Settings changed; retry');
  for(const [k,v] of Object.entries(p.desired))current.set(k,v);
  await call('update_settings',I.Record({canister_id:P,settings:I.Record({environment_variables:I.Opt(E)})}),{canister_id:pid(p.club),settings:{environment_variables:[[...current].map(([name,value])=>({name,value}))]}});
  const after=await status(p.club);verifyControllers(after);
  if(canonical(after.settings.environment_variables.map(e=>[e.name,e.value]))!==canonical(current)||hash(before.module_hash[0])!==hash(after.module_hash[0]))throw Error('Settings readback mismatch');
  console.log('Creator bindings verified '+p.club);
 }
 process.exit(0);
}
if(bindingPlans.length)throw Error('Creator binding mismatch; explicit repair required');
const admissionTargets=page.groups.flatMap(g=>[...ADMISSION_DOMAINS.map(d=>g.domains.find(x=>x.domain===d)?.canister.toText()),g.photo_store[0].toText()]);
if(admissionTargets.length!==24||new Set(admissionTargets).size!==24||admissionTargets.some(cid=>!statuses.has(cid)))throw Error('Unexpected admission inventory');
const canonicalEnv=rows=>JSON.stringify(rows.map(e=>[e.name,e.value]).sort(([a],[b])=>a.localeCompare(b)));
const admissionPlans=admissionTargets.map(cid=>{
 const env=statuses.get(cid), map=new Map(env.map(e=>[e.name,e.value]));
 if(map.size!==env.length)throw Error('Duplicate environment keys');
 if(map.has('IGNITE_ACCOUNT_SERVICE_IDENTITY')&&map.get('IGNITE_ACCOUNT_SERVICE_IDENTITY')!==id)throw Error('Foreign account authority '+cid);
 const patch=admissionSwitchPatch(env,true);
 const desired=mergeEnvironment(env,{...patch.set,IGNITE_ACCOUNT_SERVICE_IDENTITY:id},patch.remove);
 return {cid,env,desired};
}).filter(p=>canonicalEnv(p.env)!==canonicalEnv(p.desired));
if(mode==='repair-admission'){
 for(const p of admissionPlans){
  const before=await status(p.cid);verifyControllers(before);
  if(canonicalEnv(before.settings.environment_variables)!==canonicalEnv(p.env))throw Error('Settings changed; retry');
  await call('update_settings',I.Record({canister_id:P,settings:I.Record({environment_variables:I.Opt(E)})}),{canister_id:pid(p.cid),settings:{environment_variables:[p.desired]}});
  const after=await status(p.cid);verifyControllers(after);
  if(canonicalEnv(after.settings.environment_variables)!==canonicalEnv(p.desired)||hash(before.module_hash[0])!==hash(after.module_hash[0]))throw Error('Admission readback mismatch');
  console.log('Admission settings verified '+p.cid);
 }
 console.log('Admission settings repair complete; rerun routing-check');
 process.exit(0);
}
if(admissionPlans.length)throw Error('PROD admission settings require explicit repair: '+admissionPlans.length);
const wiring=await verifyRemovalWiring({revision:page.revision,groups:page.groups.map(g=>({id:g.id,targetAlias:g.target_alias,photoStore:g.photo_store[0].toText(),domains:g.domains.map(d=>({domain:d.domain,canisterId:d.canister.toText()}))}))},id,async cid=>{if(!statuses.has(cid))throw Error('Unknown service');return statuses.get(cid);},Date.now());
if(!wiring.evidence)throw Error(wiring.problems.join('; '));
if(mode==='open-base'){
 const Mem=R({heap_bytes:I.Nat});
 let heap=0n,cycles=null;
 for(const canister of Object.values(config.groups[0].canisterIds)){
   const service=Actor.createActor(()=>I.Service({memory_stats:I.Func([],[Mem],['query']),cycles_balance:I.Func([],[I.Nat],['query'])}),{agent,canisterId:canister});
   const [mem,balance]=await Promise.all([service.memory_stats(),service.cycles_balance()]);
   if(mem.heap_bytes>heap)heap=mem.heap_bytes;
   if(cycles===null||balance<cycles)cycles=balance;
 }
 const desired=basePlan(page,config,heap,cycles);
 const expected=groupApprovalConfiguration(page.groups.map(g=>g.id==='base'?desired:g),page.placements);
 const current=page.groups.find(g=>g.id==='base');
 const health=await invoke(router,'record_group_health',[T,N,N,N],['base',heap,cycles,page.revision],N);
 if(health!==page.revision)throw Error('Unexpected health revision');
 const revision=current.accepting?page.revision:await invoke(router,'register_group',[Group,N],[desired,page.revision],N);
 if(revision!==page.revision+(current.accepting?0n:1n))throw Error('Unexpected group revision');
 const updated=await invoke(router,'read_group_registry_page',[T,I.Opt(N),I.Opt(T),I.Nat32],['opencloud-prod',[revision],[],64],Page);
 if(updated.next_cursor.length || updated.configuration_revision.length!==1 ||
    groupApprovalConfiguration(updated.groups,updated.placements)!==expected)throw Error('Group opening readback mismatch');
 page=updated;
 console.log('Verified base open, reserve closed, peak heap bytes '+heap);
}
const approvedConfiguration=groupApprovalConfiguration(page.groups,page.placements);
const final=await invoke(router,'read_group_registry_page',[T,I.Opt(N),I.Opt(T),I.Nat32],['opencloud-prod',[page.revision],[],64],Page);
if(final.next_cursor.length||final.configuration_revision[0]!==page.configuration_revision[0]||groupApprovalConfiguration(final.groups,final.placements)!==approvedConfiguration)throw Error('Registry changed');
const approval={target_alias:'opencloud-prod',configuration_revision:page.configuration_revision[0],approved_configuration_sha256:hash(approvedConfiguration),removal_wiring_group_ids:page.groups.map(g=>g.id).sort(),removal_checked_at_ms:BigInt(wiring.evidence.checkedAtMs),evidence_sha256:hash(JSON.stringify({approvedConfiguration,evidence,wiring:wiring.evidence},(_,v)=>typeof v==='bigint'?String(v):v))};
const Approval=R({target_alias:T,configuration_revision:N,approved_configuration_sha256:T,removal_wiring_group_ids:V(T),removal_checked_at_ms:N,evidence_sha256:T});
console.log('Verified configuration '+approval.approved_configuration_sha256);
if(mode==='check')process.exit(0);
await invoke(router,'record_routing_approval',[Approval,N],[approval,approval.configuration_revision],Approval);
const stored=await invoke(router,'read_routing_approval',[T],['opencloud-prod'],I.Opt(Approval));
if(stored.length!==1||stored[0].configuration_revision!==approval.configuration_revision||stored[0].approved_configuration_sha256!==approval.approved_configuration_sha256||stored[0].evidence_sha256!==approval.evidence_sha256)throw Error('Approval readback mismatch');
const publicPage=await invoke(router,'read_public_group_targets',[T,I.Opt(N),I.Opt(T),I.Nat32],['opencloud-prod',[approval.configuration_revision],[],64],R({groups:V(R({id:T,domains:V(Domain)})),configuration_revision:N,next_cursor:I.Opt(T)}));
if(publicPage.next_cursor.length||publicPage.groups.length!==2)throw Error('Public discovery incomplete');
console.log('OpenCloud PROD routing approved and discovery verified');
