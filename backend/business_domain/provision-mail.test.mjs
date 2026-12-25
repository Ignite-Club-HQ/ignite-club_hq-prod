import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { provision } from "./provision-mail.mjs";
const base = [{name:"RESEND_API_KEY"}, {name:"ICP_EMAIL_FROM"}];
test("refuses missing sender settings, existing identities and active mail", async () => {
  for (const list of [[], ...["IGNITE_MAIL_IDENTITY_JSON","IGNITE_MAIL_RELEASE"].map(name => [...base,{name}])]) {
    let writes = 0;
    await assert.rejects(provision("fake", async (_,opts) => {
      if (opts.method) writes++;
      return Response.json(list);
    }));
    assert.equal(writes,0);
  }
});
test("writes only the mail identity and checks storage before binding", async () => {
  for (const match of [true,false]) {
    let principal;
    const list = [...base];
    const result = provision("fake",async (url,opts) => {
      assert.equal(url,"https://api.supabase.com/v1/projects/yabcfiuntwqjwvschnji/secrets");
      assert.equal(opts.redirect,"error");
      if (!opts.method) return Response.json(list);
      const entries = JSON.parse(opts.body);
      assert.deepEqual(entries.map(e => e.name),["IGNITE_MAIL_IDENTITY_JSON"]);
      const [{name,value}] = entries;
      principal = Ed25519KeyIdentity.fromJSON(value).getPrincipal().toText();
      list.push({name,value: match ? createHash("sha256").update(value).digest("hex") : "mismatch"});
      return new Response(null,{status:201});
    });
    if (match) assert.equal(await result,principal);
    else await assert.rejects(result,/Unverified/);
  }
});
