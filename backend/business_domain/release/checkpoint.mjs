import assert from "node:assert/strict";
import {IDL as I} from "@icp-sdk/core/candid";
import {Principal} from "@icp-sdk/core/principal";
import {target} from "./maintenance.mjs";
import {hash} from "./evidence.mjs";

const bytes=I.Vec(I.Nat8);
const snapshot=I.Record({id:bytes,taken_at_timestamp:I.Nat64,total_size:I.Nat64});
const lookup=I.Record({canister_id:I.Principal});
const take=I.Record({canister_id:I.Principal,replace_snapshot:I.Opt(bytes),
  uninstall_code:I.Opt(I.Bool),sender_canister_version:I.Opt(I.Nat64)});
const subject={canister_id:Principal.fromText(target)};

// The governor can create a checkpoint but never load, delete or replace one.
async function call(proxy,method,type,input,result) {
    const reply=await proxy.proxy({method,canister_id:Principal.managementCanister(),
      args:new Uint8Array(I.encode([type],[input])),cycles:0n});
    assert(reply.Ok,"Checkpoint operation refused");
    return I.decode([result],reply.Ok.result)[0];
}
export function inventory(proxy) {
  return call(proxy,"list_canister_snapshots",lookup,subject,I.Vec(snapshot));
}
export async function checkpoint(proxy) {
  const list=()=>inventory(proxy);
  const existing=await list();
  const row=await call(proxy,"take_canister_snapshot",take,{...subject,replace_snapshot:[],
    uninstall_code:[false],sender_canister_version:[]},snapshot);
  assert(row.id.length && row.total_size>0n && row.taken_at_timestamp>0n);
  const same=x=>Buffer.from(x.id).equals(Buffer.from(row.id));
  assert(!existing.some(same),"Checkpoint ID reused");
  assert.deepEqual((await list()).filter(same),[row],"Checkpoint not confirmed");
  return {idHash:hash(row.id),bytes:String(row.total_size),taken:String(row.taken_at_timestamp)};
}
