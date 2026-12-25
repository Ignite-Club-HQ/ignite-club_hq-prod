import test from "node:test";
import assert from "node:assert/strict";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { provision, verifyInventory } from "./runtime/provision.mjs";
const entry = {slug:"fixture",version:1,verify_jwt:false,ezbr_sha256:"a".repeat(64),status:"ACTIVE"};
test("rejects unknown code, incomplete metadata and deployment drift", () => {
  for (const change of [{ezbr_sha256:null},{version:2},{verify_jwt:true},{slug:"other"},{status:"INACTIVE"}])
    assert.throws(() => verifyInventory([entry],[{...entry,...change}]));
  assert.throws(() => verifyInventory([entry],[entry,entry]));
  assert.throws(() => verifyInventory([],[]));
  assert.throws(() => verifyInventory([{...entry,ezbr_sha256:null}],[{...entry,ezbr_sha256:null}]));
});
const env = {PROD_REF:"yabcfiuntwqjwvschnji", SUPABASE_ACCESS_TOKEN:"fixture",
  GITHUB_REF:"refs/heads/prod", GITHUB_EVENT_NAME:"workflow_dispatch"};
test("refuses wrong target, existing worker and active settlement", async () => {
  let writes = 0;
  for (const extra of ["IGNITE_MARKETPLACE_RELEASE","IGNITE_MARKETPLACE_IDENTITY_JSON"]) {
    await assert.rejects(provision(env, async (_,opts) => {
      if (opts.method !== "GET") writes++;
      return Response.json([{name:"STRIPE_SECRET_KEY"},{name:extra}]);
    }), /Unsafe/);
  }
  await assert.rejects(provision({...env,PROD_REF:"dev"}, () => writes++), /Wrong/);
  assert.equal(writes,0);
});
test("one worker only, public principal matches the stored identity", async () => {
  const rows = [{name:"STRIPE_SECRET_KEY"}];
  let expected;
  const result = await provision(env, async (url,opts) => {
    assert.equal(opts.redirect,"error");
    if (url.endsWith("/functions")) return Response.json([entry]);
    if (opts.method === "GET") return Response.json(rows);
    const body = JSON.parse(opts.body);
    assert.equal(body.length,1);
    assert.equal(body[0].name,"IGNITE_MARKETPLACE_IDENTITY_JSON");
    expected = Ed25519KeyIdentity.fromJSON(body[0].value).getPrincipal().toText();
    rows.push({name:body[0].name});
    return new Response();
  }, [entry]);
  assert.equal(result,expected);
  assert.equal(rows.length,2);
});
