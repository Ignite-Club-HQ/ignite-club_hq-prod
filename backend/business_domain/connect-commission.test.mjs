import test from "node:test";
import assert from "node:assert/strict";
import {provision} from "../../supabase/functions/ignite-marketplace/commission.mjs";
import config from "./runtime/connect-endpoint.json" with { type:"json" };
const actor={marketplace_status:async()=>({production:true,open:false}),sandbox_queue:async()=>[]};
test("preflight, create once, verify persisted, reject orphan and mismatched platform",async()=>{
  let saved, creates=0;
  const items=[];
  const store={read:async()=>saved,write:async v=>{saved=v}};
  const stripe={
    accounts:{retrieve:async()=>({id:"acct_1T2kh6D2HIRCsShe",charges_enabled:true})},
    balance:{retrieve:async()=>({livemode:true})},
    webhookEndpoints:{list:async()=>({data:items,has_more:false}), create:async input=>{
      assert.deepEqual(input,config);assert.equal(input.connect,true);
      creates++;
      const endpoint={...input,id:"we_demo",status:"enabled",livemode:true};
      items.push(endpoint);return {...endpoint,secret:"whsec_"+"x".repeat(32)};
    }}
  };
  assert.equal(await provision(stripe,actor,store,false),202);
  assert.equal(creates,0);
  assert.equal(await provision(stripe,actor,store,true),204);
  assert.equal(await provision(stripe,actor,store,true),204);
  saved=null;
  assert.equal(await provision(stripe,actor,store,true),409);
  assert.equal(creates,1);
  stripe.balance.retrieve=async()=>({livemode:false});
  await assert.rejects(provision(stripe,actor,store,true));
});
test("refuse open or nonproduction actor, or a nonempty ledger",async()=>{
  for (const mode of [{production:true,open:true},{production:false,open:false}])
    assert.equal(await provision({}, {marketplace_status:async()=>mode},{},true),409);
  assert.equal(await provision({}, {...actor,sandbox_queue:async()=>[1n]},{},true),409);
});
