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
  const run=action=>transition(action,actor,async hash=>assert.equal(hash.startsWith("3242ffd9"),upgraded),
    async()=>{upgraded=true;active=false},async route=>route==="contact"?mail:connect);
  const start="OPEN REGISTRATION ONLY";
  await assert.rejects(run(start));
  await assert.rejects(run("OPEN CHECKOUT"));
  active=true;
  await assert.rejects(run("UPGRADE CLOSED"),/Mail gate/);
  mail=400;
  await run("UPGRADE CLOSED");
  assert.equal(active,true);
  await run("PAUSE REGISTRATION");
  mail=503;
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

test("a changed payment gate after upgrade prevents automatic registration restore",async()=>{
  let installed=false,started=false;
  const actor={
    marketplace_status:async()=>({production:true,open:false}),is_live:async()=>false,
    deployment_status:async()=>({mailConfigured:true,identityService:principal("fyeax-jqaaa-aaac5-aaeaq-cai"),
      clubs:["fndr2-iyaaa-aaac5-aaeda-cai","ggvhz-oaaaa-aaac5-aaejq-cai"].map(principal)}),
    registration_only:async()=>!installed,start_registration:async()=>{started=true},
  };
  await assert.rejects(transition("UPGRADE CLOSED",actor,async()=>{},async()=>{installed=true},
    async route=>route==="contact"?400:installed?204:503),/restore blocked/);
  assert.equal(installed,true);
  assert.equal(started,false);
});

test("package switch requires registration and functional worker gates, rolls back on failed verification",async()=>{
  let live=false,registration=true,connect=503,drift=true;
  const actor={
    marketplace_status:async()=>({production:true,open:live&&!drift}),is_live:async()=>live,
    deployment_status:async()=>({mailConfigured:true,identityService:principal("fyeax-jqaaa-aaac5-aaeaq-cai"),
      clubs:["fndr2-iyaaa-aaac5-aaeda-cai","ggvhz-oaaaa-aaac5-aaejq-cai"].map(principal)}),
    registration_only:async()=>registration,start_registration:async()=>{registration=true},
    published_packages:async()=>[],configure:async(value,preview)=>{
      assert.deepEqual(preview,[]);assert.ok(!value||!registration);live=value;registration=false;
    }
  };
  const run=()=>transition("ARM VERIFIED PACKAGES",actor,async()=>{},async()=>assert.fail(),
    async path=>path==="connect"?connect:path==="contact"?400:401);
  await assert.rejects(run()); assert.ok(registration&&!live);
  connect=400;
  await assert.rejects(run()); assert.ok(registration&&!live);
  drift=false;
  await run(); assert.ok(!registration&&live);
  await assert.rejects(run()); assert.ok(live);
});
