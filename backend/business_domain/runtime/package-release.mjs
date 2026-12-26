import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {Actor,HttpAgent,CanisterStatus} from "@icp-sdk/core/agent";
import {Principal} from "@icp-sdk/core/principal";
import {IDL as I} from "@icp-sdk/core/candid";
import {Ed25519KeyIdentity} from "@icp-sdk/core/identity";
import {Secp256k1KeyIdentity} from "@icp-sdk/core/identity/secp256k1";
import {identityFromPem} from "../../../scripts/prod-connection-check.mjs";
import config from "../../../deploy/opencloud/prod.json" with {type:"json"};

const release="3242ffd9d459e8059b7881b9975b1e13437120245323cf1a687a0ce9312971bd";
const target=Principal.fromText("cqb7g-hyaaa-aaac5-aaera-cai");
const api="https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/ignite-marketplace/";
const P=I.Principal;
const idl=()=>I.Service({
  published_packages:I.Func([],[I.Vec(I.Reserved)],["query"]),
  registration_only:I.Func([],[I.Bool],["query"]),
  is_live:I.Func([],[I.Bool],["query"]),
  marketplace_status:I.Func([],[I.Record({production:I.Bool,open:I.Bool})],[]),
  deployment_status:I.Func([],[I.Record({identityService:P,clubs:I.Vec(P),mailConfigured:I.Bool})],["query"]),
  start_registration:I.Func([],[],[]),
  configure:I.Func([I.Bool,I.Vec(P)],[],[])
});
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
  throw Error("Invalid release");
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
  await transition(env.CONFIRM,Actor.createActor(idl,{agent,canisterId:target}),verify,null,
    async route=>(await fetch(api+route,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000)})).status);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  run().catch(e=>{console.error("Check certified state before retry.",e.name, String(e.message).slice(0,110));process.exitCode=1;});
