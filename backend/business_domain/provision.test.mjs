import test from "node:test";
import assert from "node:assert/strict";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { provision } from "./runtime/provision.mjs";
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
  const result = await provision(env, async (_,opts) => {
    assert.equal(opts.redirect,"error");
    if (opts.method === "GET") return Response.json(rows);
    const body = JSON.parse(opts.body);
    assert.equal(body.length,1);
    assert.equal(body[0].name,"IGNITE_MARKETPLACE_IDENTITY_JSON");
    expected = Ed25519KeyIdentity.fromJSON(body[0].value).getPrincipal().toText();
    rows.push({name:body[0].name});
    return new Response();
  });
  assert.equal(result,expected);
  assert.equal(rows.length,2);
});
