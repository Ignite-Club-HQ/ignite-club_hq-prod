import test from "node:test";
import assert from "node:assert/strict";
import { contact } from "./contact.mjs";
const ticket = "a".repeat(32);
const job = {id:"1",code:"b".repeat(32),address:"owner@example.invalid"};
const env = {
  SUPABASE_URL:"https://yabcfiuntwqjwvschnji.supabase.co",
  IGNITE_MAIL_RELEASE:"cqb7g-hyaaa-aaac5-aaera-cai",
  RESEND_API_KEY:"synthetic", ICP_EMAIL_FROM:"test@example.invalid",
};
const get = key => env[key];
const req = (body=ticket) => new Request("https://example.invalid/contact",{
  method:"POST",body,headers:{"Content-Type":"text/plain"},
});
test("refuses Dev, disabled, oversized, unknown and expired capabilities",async()=>{
  const fail = () => assert.fail("unexpected call");
  for(const key of Object.keys(env))
    assert.equal(await contact(req(), k=>k===key?undefined:get(k), fail, fail),503);
  assert.equal(await contact(req(),k=>k==="SUPABASE_URL"?"https://ecsdwrarzfexssxtrymj.supabase.co":get(k),fail,fail),503);
  for(const body of [ticket+"a","",JSON.stringify(job),"x".repeat(32)])
    assert.equal(await contact(req(body), get, fail, fail),400);
  assert.equal(await contact(req(),get,async()=>[],fail),403);
  assert.equal(await contact(req(),get,async()=>[{...job,address:"bad\n@example.invalid"}],fail),422);
});
test("only sends canister values with stable provider deduplication across retries",async()=>{
  const keys = new Set();
  let attempts=0;
  const send = async (url, options) => {
    assert.equal(url,"https://api.resend.com/emails");
    const body=JSON.parse(options.body);
    assert.deepEqual(body.to,[job.address]);
    assert.ok(body.text.includes(job.code) && !body.text.includes(ticket));
    keys.add(options.headers["Idempotency-Key"]);
    if (++attempts===1) throw Error("ambiguous");
    return Response.json({id:"synthetic"});
  };
  const lookup = async t=>{assert.equal(t,ticket); return [job]};
  for(let n=0;n<2;n++) assert.equal(await contact(req(),get,lookup,send),204);
  assert.equal(attempts,3);
  assert.equal(keys.size,1);
  assert.equal(await contact(req(),get,lookup,async()=>new Response(null,{status:403})),503);
});
