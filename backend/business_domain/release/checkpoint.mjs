import assert from "node:assert/strict";
import {IDL as I} from "@icp-sdk/core/candid";
import {Actor} from "@icp-sdk/core/agent";
import {Principal} from "@icp-sdk/core/principal";
import {target} from "./maintenance.mjs";
import {hash} from "./evidence.mjs";

const bytes=I.Vec(I.Nat8);
const snapshot=I.Record({id:bytes,taken_at_timestamp:I.Nat64,total_size:I.Nat64});
const lookup=I.Record({canister_id:I.Principal});
const take=I.Record({canister_id:I.Principal,replace_snapshot:I.Opt(bytes),
  uninstall_code:I.Opt(I.Bool),sender_canister_version:I.Opt(I.Nat64)});
const subject={canister_id:Principal.fromText(target)};

// Engine proxy does not relay snapshots. Route management ingress to the
// certified marketplace target, signed by its existing controller.
export function snapshotClient(agent) {
  return Actor.createActor(()=>I.Service({
    list_canister_snapshots:I.Func([lookup],[I.Vec(snapshot)],[]),
    take_canister_snapshot:I.Func([take],[snapshot],[])
  }),{agent,canisterId:Principal.managementCanister(),effectiveTarget:{canisterId:subject.canister_id}});
}
export function inventory(client) {
  return client.list_canister_snapshots(subject);
}
export async function checkpoint(client) {
  const list=()=>inventory(client);
  const existing=await list();
  const row=await client.take_canister_snapshot({...subject,replace_snapshot:[],
    uninstall_code:[false],sender_canister_version:[]});
  assert(row.id.length && row.total_size>0n && row.taken_at_timestamp>0n);
  const same=x=>Buffer.from(x.id).equals(Buffer.from(row.id));
  assert(!existing.some(same),"Checkpoint ID reused");
  assert.deepEqual((await list()).filter(same),[row],"Checkpoint not confirmed");
  return {idHash:hash(row.id),bytes:String(row.total_size),taken:String(row.taken_at_timestamp)};
}
