import {commission} from "./runtime/commission-closed.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import config from "../../deploy/opencloud/prod.json" with {type:"json"};
const hash="2999cb95b2d725d33d9eb81027136030ee7a4663fb38ceee28bf4f7570b2ec33";
const governor=config.controllers.governor;
test("closed commissioning is bound to the reviewed release and never replays",async()=>{
  let count=0, live=false, open=false;
  const actor={
    marketplace_status:async()=>({production:count>0,open}),
    is_live:async()=>live,
    commission_marketplace:async p=>{assert.equal(p.toText(),"vbl3m-a5tg7-rswzx-rseh2-lx7kb-grn6p-qawrr-wt4ob-wb7da-6vqus-2qe");count++;},
  };
  const call=()=>commission(actor,hash,[governor],governor);
  await assert.rejects(commission(actor,"wrong",[governor],governor));
  await assert.rejects(commission(actor,hash,[],governor));
  await assert.rejects(commission(actor,hash,["other"],"other"));
  await assert.rejects(commission(actor,hash,[governor,"vbl3m-a5tg7-rswzx-rseh2-lx7kb-grn6p-qawrr-wt4ob-wb7da-6vqus-2qe"],governor));
  live=true; await assert.rejects(call()); live=false;
  open=true; await assert.rejects(call()); open=false;
  assert.equal(count,0);
  await call();
  await assert.rejects(call());
  assert.equal(count,1);
});
