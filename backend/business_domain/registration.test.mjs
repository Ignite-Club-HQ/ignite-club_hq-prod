import test from "node:test";
import assert from "node:assert/strict";
import {transition} from "./runtime/registration.mjs";
const principal=s=>({toText:()=>s});
test("release separates upgrade, registration and pause and rejects payment mode",async()=>{
  let upgraded=false,active=false,open=false,mail=503,connect=503;
  const actor={
    marketplace_status:async()=>({production:true,open}),is_live:async()=>false,
    deployment_status:async()=>({mailConfigured:true,identityService:principal("fyeax-jqaaa-aaac5-aaeaq-cai"),
      clubs:["fndr2-iyaaa-aaac5-aaeda-cai","ggvhz-oaaaa-aaac5-aaejq-cai"].map(principal)}),
    registration_only:async()=>active,start_registration:async()=>{active=true},
    configure:async(live,list)=>{assert.equal(live,false);assert.deepEqual(list,[]);active=false},
  };
  const run=action=>transition(action,actor,async hash=>assert.equal(hash.startsWith("ce29d359"),upgraded),
    async()=>{upgraded=true},async route=>route==="contact"?mail:connect);
  const start="OPEN REGISTRATION ONLY";
  await assert.rejects(run(start));
  await assert.rejects(run("OPEN CHECKOUT"));
  await run("UPGRADE CLOSED");
  assert.equal(active,false);
  await assert.rejects(run("UPGRADE CLOSED"));
  await assert.rejects(run(start));
  mail=400;connect=204;
  await assert.rejects(run(start));
  connect=503;open=true;
  await assert.rejects(run(start));
  assert.equal(active,false);
  open=false;
  await run(start);
  assert.equal(active,true);
  await assert.rejects(run(start));
  await run("PAUSE REGISTRATION");
  assert.equal(active,false);
});
