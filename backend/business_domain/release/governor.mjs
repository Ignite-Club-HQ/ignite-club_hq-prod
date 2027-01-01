import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {Actor,HttpAgent,CanisterStatus} from "@icp-sdk/core/agent";
import {Principal} from "@icp-sdk/core/principal";
import {IDL as I} from "@icp-sdk/core/candid";
import {Ed25519KeyIdentity} from "@icp-sdk/core/identity";
import {Secp256k1KeyIdentity} from "@icp-sdk/core/identity/secp256k1";
import {identityFromPem} from "../../../scripts/prod-connection-check.mjs";
import config from "../../../deploy/opencloud/prod.json" with {type:"json"};

import assert from "node:assert/strict";
import {appendFileSync} from "node:fs";
import {hash,ledger,catalogue,endpoints,sweep,awaitRefresh} from "./evidence.mjs";
import {target as id,transition,releasePair} from "./maintenance.mjs";
import {checkpoint,inventory,snapshotClient} from "./checkpoint.mjs";
const target=Principal.fromText(id);
const engine="s53an-5aaaa-aaac5-aaaaa-cai";
const controllers="8c7ece1be4b62c4c2c51525e886d6c744dae32e32be195fe57bcc1cb1e65170f";
const journal=I.Record({id:I.Nat,revision:I.Nat,state:I.Text,updated:I.Int,gross:I.Nat,fee:I.Nat,refunded:I.Nat,feeReturned:I.Nat});
const B=I.Vec(I.Nat8), P=I.Principal;
const idl=()=>I.Service({
  registration_only:I.Func([],[I.Bool],["query"]),
  is_live:I.Func([],[I.Bool],["query"]),
  marketplace_status:I.Func([],[I.Record({production:I.Bool,open:I.Bool})],[]),
  deployment_status:I.Func([],[I.Record({identityService:P,clubs:I.Vec(P),mailConfigured:I.Bool})],["query"]),
  settlement_log:I.Func([I.Nat],[I.Vec(journal)],[]),
  published_packages:I.Func([],[I.Vec(I.Record({id:I.Nat,revision:I.Nat}))],["query"]),
  configure:I.Func([I.Bool,I.Vec(P)],[],[])
});
function management(agent,create){
  return create(()=>I.Service({proxy:I.Func([
    I.Record({method:I.Text,args:B,canister_id:P,cycles:I.Nat})
  ],[I.Variant({Ok:I.Record({result:B}),Err:I.Reserved})],[])}),
    {agent,canisterId:engine});
}
export async function capacity(agent,create=Actor.createActor.bind(Actor)){
  const args=I.encode([I.Record({canister_id:P})],[{canister_id:target}]);
  const reply=await management(agent,create).proxy({
    method:"canister_status",canister_id:Principal.managementCanister(),
    args:new Uint8Array(args),cycles:0n
  });
  assert("Ok" in reply,"Marketplace capacity unavailable");
  const status=I.Record({memory_size:I.Nat,cycles:I.Nat,idle_cycles_burned_per_day:I.Nat,
    settings:I.Record({wasm_memory_limit:I.Nat,freezing_threshold:I.Nat})});
  const [row]=I.decode([status],Uint8Array.from(reply.Ok.result));
  return {memoryBytes:String(row.memory_size),wasmLimit:String(row.settings.wasm_memory_limit),
    cycles:String(row.cycles),dailyIdleBurn:String(row.idle_cycles_burned_per_day),
    freezeSeconds:String(row.settings.freezing_threshold)};
}
export async function upgrade(agent,dir,release,create=Actor.createActor.bind(Actor),route="requests") {
  const pins=releasePair(route);
  assert.equal(release,pins.candidate);
  const wasm=readFileSync(dir+"/"+release+".wasm.gz");
  if(createHash("sha256").update(wasm).digest("hex")!==release) throw Error("Artifact mismatch");
  const proxy=management(agent,create);
  const flags=I.Record({skip_pre_upgrade:I.Opt(I.Bool),wasm_memory_persistence:I.Opt(I.Variant({keep:I.Null,replace:I.Null}))});
  const install=I.Record({mode:I.Variant({upgrade:I.Opt(flags)}),canister_id:P,wasm_module:B,arg:B,sender_canister_version:I.Opt(I.Nat64)});
  const arg=I.encode([P,P],[Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai"),Principal.anonymous()]);
  const args=I.encode([install],[{mode:{upgrade:[{skip_pre_upgrade:[false],wasm_memory_persistence:[{keep:null}]}]},
    canister_id:target,wasm_module:wasm,arg:new Uint8Array(arg),sender_canister_version:[]}]);
  const result=await proxy.proxy({method:"install_code",canister_id:Principal.fromText("aaaaa-aa"),args:new Uint8Array(args),cycles:0n});
  if(!("Ok" in result)) throw Error("Proxy refused upgrade");
}
const check="CHECK PACKAGE SIGNING";
const apply="PAUSE UPGRADE AND REOPEN VERIFIED PACKAGES";
const workflow="Ignite-Club-HQ/ignite-club_hq-prod/.github/workflows/marketplace-maintenance.yml@refs/heads/prod";
export function guard(env) {
  releasePair(env.RELEASE_ROUTE);
  assert.equal(env.GITHUB_WORKFLOW_REF,workflow);
  assert.equal(env.GITHUB_REF,"refs/heads/prod");
  assert.equal(env.GITHUB_EVENT_NAME,"workflow_dispatch");
  assert.equal(env.GITHUB_RUN_ATTEMPT,"1");
  assert.match(env.GITHUB_SHA,/^[a-f0-9]{40}$/);
  assert.equal(env.REVIEWED_SHA,env.GITHUB_SHA);
  assert.equal(env.PROD_REF,"yabcfiuntwqjwvschnji");
  assert(env.SUPABASE_ACCESS_TOKEN);
  assert([check,apply].includes(env.CONFIRM));
  if(env.CONFIRM===apply) {
    assert.equal(env.APP_READY,"true");
    assert.match(env.PREFLIGHT_RUN,/^[1-9][0-9]{5,19}$/);
  }
  return env.CONFIRM===apply;
}
export function signer(pem) {
  const identity=identityFromPem(pem,{Ed25519KeyIdentity,Secp256k1KeyIdentity});
  assert(identity.getPrincipal().toText()===config.controllers.governor,"Governor mismatch");
  return identity;
}
export function bindings(status,expected) {
  const ids=status.get("controllers").map(p=>p.toText()).sort();
  assert(ids.includes(config.controllers.governor));
  assert.equal(hash(JSON.stringify(ids)),controllers);
  assert.equal(status.get("module_hash"),expected);
}
export async function windowRun({actor,verify,install,health,fresh,refresh,record,snapshot,route="requests"},execute) {
  const pins=releasePair(route);
  const start=Date.now();
  await transition("CHECK PACKAGE SIGNING",{actor,verify,route});
  const initial=await ledger(actor);
  // Read the scheduled result before the unsigned health probe records its own 401.
  assert(await fresh(),"No recent scheduled sweep");
  await health();
  const before=await catalogue(actor);
  record("preflight",initial,before);
  if(!execute) return;
  const unchanged=async()=>assert.equal(await ledger(actor),initial,"Ledger changed");
  const io={actor,verify,route,
    upgrade:async(canister,old,next)=>{
      assert.equal(canister,id);
      assert.equal(old,pins.previous);
      assert.equal(next,pins.candidate);
      await verify(id,old);
      await unchanged();
      record("snapshot-intent",route,old,next,initial,before);
      const proof=await snapshot();
      assert.match(proof.idHash,/^[a-f0-9]{64}$/);
      assert(BigInt(proof.bytes)>0n && BigInt(proof.taken)>0n);
      record("snapshot-verified",proof);
      await verify(id,old);
      assert.deepEqual(await actor.marketplace_status(),{production:true,open:false});
      assert.equal(await actor.is_live(),false);
      assert.equal(await actor.registration_only(),false);
      await unchanged();
      assert(Date.now()-start<300000);
      record("install-intent");
      await install();
      record("install-acknowledged");
    },
    ready:async(stage,expected)=>{
      await unchanged();
      switch(stage){
        case "drained":
          assert.equal(await catalogue(actor),before);
          assert(Date.now()-start<120000);
          break;
        case "checkpoint":
          assert.equal((await actor.published_packages()).length,0);
          break;
        case "restore":
          assert.equal(expected,pins.candidate);
          await health();
          assert(Date.now()-start<300000);
          break;
        case "catalogue":
          await refresh(Date.now());
          await verify(id,pins.candidate);
          await unchanged();
          assert.equal(await catalogue(actor),before);
          break;
        default: throw Error("Unapproved phase");
      }
      return true;
    }
  };
  for(const action of ["PAUSE FOR PACKAGE UPGRADE","INSTALL WHILE CLOSED","REOPEN VERIFIED RELEASE"]){
    record("intent "+action);
    await transition(action,io);
    record("verified "+action);
  }
}
async function run(env) {
  const execute=guard(env);
  const pins=releasePair(env.RELEASE_ROUTE);
  const dir=env.RUNNER_TEMP+"/marketplace-build";
  for(const digest of [pins.previous,pins.candidate])
    assert.equal(hash(readFileSync(dir+"/"+digest+".wasm.gz")),digest);
  const identity=signer(readFileSync(env.GOVERNOR_PEM_FILE,"utf8"));
  const agent=await HttpAgent.create({identity,host:"https://"+engine+".icp.net",retryTimes:0});
  const call=agent.call.bind(agent);
  agent.call=(c,o,i)=>call(c,{...o,callSync:false},i);
  const actor=Actor.createActor(idl,{agent,canisterId:target});
  const verify=async(canister,expected)=>{
    assert.equal(canister,id);
    bindings(await CanisterStatus.request({agent,canisterId:target,paths:["controllers","module_hash"]}),expected);
  };
  const record=(phase,...checks)=>{
    const line=JSON.stringify({run:env.GITHUB_RUN_ID,sha:env.GITHUB_SHA,phase,checks,time:Date.now()});
    appendFileSync(env.RUNNER_TEMP+"/marketplace-receipt.jsonl",line+"\n",{flush:true,mode:0o600});
    console.log(line);
  };
  await verify(id,pins.previous);
  record("capacity",await capacity(agent));
  const snapshots=snapshotClient(agent);
  try {
    record("snapshot-inventory",env.RELEASE_ROUTE,(await inventory(snapshots)).length);
  } catch (error) {
    record("snapshot-inventory-failed",["RejectError","TransportError","InputError"].includes(error.name)?error.name:"unknown");
    throw error;
  }
  const token=env.SUPABASE_ACCESS_TOKEN;
  await windowRun({actor,verify,record,route:env.RELEASE_ROUTE,
    snapshot:()=>checkpoint(snapshots),install:()=>upgrade(agent,dir,pins.candidate,undefined,env.RELEASE_ROUTE),
    health:endpoints,fresh:()=>sweep(token,Date.now()-240000),refresh:after=>awaitRefresh(token,after)},execute);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  run(process.env).catch(()=>{console.error("Release stopped. Check the last receipt and certified state. Never replay an ambiguous call.");process.exitCode=1;});
