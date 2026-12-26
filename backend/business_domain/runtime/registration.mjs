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

const previous="ce29d3592616b4759ecb0dee69f7dbba7a11b18fd1f2001ab10d9573e8637da0";
const release="3242ffd9d459e8059b7881b9975b1e13437120245323cf1a687a0ce9312971bd";
const target=Principal.fromText("cqb7g-hyaaa-aaac5-aaera-cai");
const api="https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/ignite-marketplace/";
const B=I.Vec(I.Nat8), P=I.Principal;
const idl=()=>I.Service({
  published_packages:I.Func([],[I.Vec(I.Reserved)],["query"]),
  registration_only:I.Func([],[I.Bool],["query"]),
  is_live:I.Func([],[I.Bool],["query"]),
  marketplace_status:I.Func([],[I.Record({production:I.Bool,open:I.Bool})],[]),
  deployment_status:I.Func([],[I.Record({identityService:P,clubs:I.Vec(P),mailConfigured:I.Bool})],["query"]),
  start_registration:I.Func([],[],[]),
  configure:I.Func([I.Bool,I.Vec(P)],[],[])
});
async function upgrade(agent) {
  const wasm=readFileSync(process.env.RUNNER_TEMP+"/registration.wasm.gz");
  if(createHash("sha256").update(wasm).digest("hex")!==release) throw Error("Artifact mismatch");
  const proxy=Actor.createActor(()=>I.Service({proxy:I.Func([
    I.Record({method:I.Text,args:B,canister_id:P,cycles:I.Nat})
  ],[I.Variant({Ok:I.Record({result:B}),Err:I.Reserved})],[])}),
    {agent,canisterId:"s53an-5aaaa-aaac5-aaaaa-cai"});
  const flags=I.Record({skip_pre_upgrade:I.Opt(I.Bool),wasm_memory_persistence:I.Opt(I.Variant({keep:I.Null,replace:I.Null}))});
  const install=I.Record({mode:I.Variant({upgrade:I.Opt(flags)}),canister_id:P,wasm_module:B,arg:B,sender_canister_version:I.Opt(I.Nat64)});
  const arg=I.encode([P,P],[Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai"),Principal.anonymous()]);
  const args=I.encode([install],[{mode:{upgrade:[{skip_pre_upgrade:[false],wasm_memory_persistence:[{keep:null}]}]},
    canister_id:target,wasm_module:wasm,arg:new Uint8Array(arg),sender_canister_version:[]}]);
  const result=await proxy.proxy({method:"install_code",canister_id:Principal.fromText("aaaaa-aa"),args:new Uint8Array(args),cycles:0n});
  if(!("Ok" in result)) throw Error("Proxy refused upgrade");
}
async function check(actor) {
  const status=await actor.marketplace_status();
  if(status.production!==true || status.open!==false || await actor.is_live()!==false)
    throw Error("Payment gate mismatch");
  const d=await actor.deployment_status();
  if(!d.mailConfigured || d.identityService.toText()!=="fyeax-jqaaa-aaac5-aaeaq-cai" ||
     d.clubs.map(p=>p.toText()).join(",")!=="fndr2-iyaaa-aaac5-aaeda-cai,ggvhz-oaaaa-aaac5-aaejq-cai")
    throw Error("Authority mismatch");
}
export async function transition(action,actor,verify,install,probe) {
  if(action==="ARM VERIFIED PACKAGES") {
    await verify(release);
    await check(actor);
    if(!await actor.registration_only() || (await actor.published_packages()).length ||
       await probe("contact")!==400 || await probe("connect")!==400 ||
       await probe("sweep")!==401) throw Error("Package preflight blocked");
    // Only this one-way transition is permitted. Never open a paused marketplace.
    await actor.configure(false,[]);
    try {
      await actor.configure(true,[]);
      await verify(release);
      const state=await actor.marketplace_status();
      if(!state.production || !state.open || !await actor.is_live() ||
         await actor.registration_only() || (await actor.published_packages()).length)
        throw Error("Unexpected initial package state");
    } catch(error) {
      // The starting ledger is empty. Restore registration if activation fails.
      await actor.configure(false,[]);
      await actor.start_registration();
      throw error;
    }
    console.log("Verified package mode active with empty catalogue");
    return;
  }
  if(!["UPGRADE CLOSED","OPEN REGISTRATION ONLY","PAUSE REGISTRATION"].includes(action)) throw Error("Invalid action");
  const opening=action==="OPEN REGISTRATION ONLY";
  const upgrading=action==="UPGRADE CLOSED";
  await verify(upgrading?previous:release);
  const preserve=upgrading && await actor.registration_only();
  if(action==="PAUSE REGISTRATION") {
    await actor.configure(false,[]);
  } else {
    await check(actor);
    if(await probe("connect")!==503) throw Error("Stripe gate mismatch");
    if(upgrading) {
      if(preserve && await probe("contact")!==400) throw Error("Mail gate mismatch");
      await install();
    }
    else {
      if(await actor.registration_only()!==false || await probe("contact")!==400) throw Error("Mail gate mismatch");
      await actor.start_registration();
    }
  }
  await verify(release);
  await check(actor);
  if(preserve) {
    // Registration is transient. Restore it only after the new module and gates are verified.
    if(await actor.registration_only()!==false || await probe("connect")!==503 ||
       await probe("contact")!==400) throw Error("Registration restore blocked");
    await actor.start_registration();
    await verify(release);
    await check(actor);
  }
  if(await actor.registration_only()!==(opening || preserve)) throw Error("Unexpected registration state");
  console.log("Verified registration only:",opening || preserve,"Checkout closed.");
}
async function run(){
  const env=process.env;
  if(env.GITHUB_REF!=="refs/heads/prod" || env.GITHUB_EVENT_NAME!=="workflow_dispatch" ||
     env.GITHUB_RUN_ATTEMPT!=="1") throw Error("Manual production run required");
  const identity=identityFromPem(readFileSync(env.GOVERNOR_PEM_FILE,"utf8"),{Ed25519KeyIdentity,Secp256k1KeyIdentity});
  const signer=identity.getPrincipal().toText();
  if(signer!==config.controllers.governor) throw Error("Wrong governor");
  const agent=await HttpAgent.create({identity,host:"https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net",retryTimes:0});
  const call=agent.call.bind(agent);
  agent.call=(c,o,i)=>call(c,{...o,callSync:false},i);
  const verify=async hash=>{
    const status=await CanisterStatus.request({agent,canisterId:target,paths:["controllers","module_hash"]});
    if(status.get("module_hash")!==hash || !status.get("controllers").some(p=>p.toText()===signer))
      throw Error("Certified bindings changed");
  };
  await transition(env.CONFIRM,Actor.createActor(idl,{agent,canisterId:target}),verify,()=>upgrade(agent),
    async route=>(await fetch(api+route,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000)})).status);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  run().catch(e=>{console.error("Check certified state before retry.",e.name, String(e.message).slice(0,110));process.exitCode=1;});
