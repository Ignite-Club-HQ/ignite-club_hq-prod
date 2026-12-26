import test from "node:test";
import assert from "node:assert/strict";
import {transition} from "./runtime/package-release.mjs";
const principal=s=>({toText:()=>s});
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
