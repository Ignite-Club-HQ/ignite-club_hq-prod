import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Actor, HttpAgent, CanisterStatus } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { Secp256k1KeyIdentity } from "@icp-sdk/core/identity/secp256k1";
import { identityFromPem } from "../../../scripts/prod-connection-check.mjs";
import config from "../../../deploy/opencloud/prod.json" with {type:"json"};

const target = Principal.fromText("cqb7g-hyaaa-aaac5-aaera-cai");
const reviewed = "2999cb95b2d725d33d9eb81027136030ee7a4663fb38ceee28bf4f7570b2ec33";
// Public principal from the provisioning step of run 51770645504, verified by the worker.
const worker = Principal.fromText("vbl3m-a5tg7-rswzx-rseh2-lx7kb-grn6p-qawrr-wt4ob-wb7da-6vqus-2qe");
const idl = ({IDL:I}) => I.Service({
  marketplace_status:I.Func([], [I.Record({production:I.Bool,open:I.Bool})], []),
  is_live:I.Func([], [I.Bool], ["query"]),
  commission_marketplace:I.Func([I.Principal], [], []),
});
export async function commission(actor, moduleHash, controllers, signer) {
  if (moduleHash !== reviewed || signer !== config.controllers.governor ||
      !controllers.includes(signer) || controllers.includes(worker.toText()) ||
      worker.isAnonymous() || worker.toText() === "aaaaa-aa") throw Error("Binding mismatch");
  const before = await actor.marketplace_status();
  if (before.production !== false || before.open !== false || await actor.is_live() !== false)
    throw Error("Not closed and uncommissioned");
  await actor.commission_marketplace(worker);
  const after = await actor.marketplace_status();
  if (after.production !== true || after.open !== false || await actor.is_live() !== false)
    throw Error("Readback failed");
}
async function run() {
  if (process.env.GITHUB_REF !== "refs/heads/prod" ||
      process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      process.env.GITHUB_RUN_ATTEMPT !== "1" ||
      process.env.CONFIRM !== "COMMISSION CLOSED MARKETPLACE")
    throw Error("Manual production run required");
  const identity = identityFromPem(readFileSync(process.env.GOVERNOR_PEM_FILE,"utf8"),
    {Ed25519KeyIdentity,Secp256k1KeyIdentity});
  const agent = await HttpAgent.create({identity,host:"https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net",retryTimes:0});
  const status = await CanisterStatus.request({agent,canisterId:target,paths:["controllers","module_hash"]});
  await commission(Actor.createActor(idl,{agent,canisterId:target}),status.get("module_hash"),
    status.get("controllers").map(p=>p.toText()),identity.getPrincipal().toText());
  console.log("Commission confirmed. Production true, open false, live false.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run().catch(() => {
    console.error("Stop. Check certified state and ledger status before any further action.");
    process.exitCode=1;
  });
