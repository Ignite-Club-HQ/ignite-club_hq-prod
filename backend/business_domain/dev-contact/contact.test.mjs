import test from "node:test";
import assert from "node:assert/strict";
import {contact} from "./contact.mjs";

const env = name => ({
  SUPABASE_URL: "https://ecsdwrarzfexssxtrymj.supabase.co",
  RESEND_API_KEY: "simulated",
  ICP_EMAIL_FROM: "test@example.invalid",
})[name];
const ticket = "a".repeat(32);
const req = body => new Request("https://example.invalid", {
  method:"POST", headers:{"content-type":"text/plain"}, body,
});
test("reject missing configuration, user-supplied messages and stale tickets", async () => {
  const never = () => assert.fail("no external calls");
  assert.equal(await contact(req(ticket),()=>undefined,never,never),503);
  assert.equal(await contact(req("contact@example.invalid"),env,never,never),400);
  assert.equal(await contact(req(ticket),env,async()=>[],never),403);
});
test("send only the job returned by the pinned resolver and retry idempotently", async () => {
  const job = {id:"1",address:"owner@example.invalid",code:"b".repeat(32)};
  const keys=[];
  const resolve = async t => {assert.equal(t,ticket); return [job]};
  const send = async (url,options) => {
    assert.equal(url,"https://api.resend.com/emails");
    const msg=JSON.parse(options.body);
    assert.deepEqual(msg.to,[job.address]);
    assert.ok(msg.text.includes("https://cchi7-liaaa-aaac5-aaesa-cai.icp.net/business/preview/sponsor/#verify=1." + job.code));
    assert.ok(!msg.text.includes(ticket));
    keys.push(options.headers["Idempotency-Key"]);
    return keys.length===1 ? new Response(null,{status:503}) : Response.json({id:"test"});
  };
  assert.equal(await contact(req(ticket),env,resolve,send),204);
  assert.equal(keys.length,2);
  assert.equal(keys[0],keys[1]);
});
test("uses the configured Dev welcome sender when ICP sender is absent", async () => {
  const get = name => name === "ICP_EMAIL_FROM" ? undefined :
    name === "WELCOME_EMAIL_FROM" ? "dev@example.invalid" : env(name);
  const resolve = async () => [{id:"1", address:"owner@example.invalid",code:"b".repeat(32)}];
  const result = await contact(req(ticket),get,resolve,async (_,options) => {
    assert.equal(JSON.parse(options.body).from,"dev@example.invalid");
    return Response.json({id:"test"});
  });
  assert.equal(result,204);
});
test("logs only the status and a fixed error category", async () => {
  const warnings = [];
  const previous = console.warn;
  try {
    console.warn = (...args) => warnings.push(args);
    const resolve = async () => [{id:"1", address:"owner@example.invalid",code:"b".repeat(32)}];
    const send = async () => Response.json({message:"domain example.invalid is not verified, owner@example.invalid"},{status:403});
    assert.equal(await contact(req(ticket),env,resolve,send),503);
    assert.deepEqual(warnings,[["Dev business mail",403,"unverified-domain"]]);
  } finally { console.warn = previous; }
});

test("Dev reminders require two gates, resolve the address and deduplicate ticket retries", async () => {
  const address = "test@example.invalid";
  const config = n => ({IGNITE_DEV_REQUEST_REMINDERS:"1",IGNITE_DEV_REMINDER_RECIPIENT:address})[n] ?? env(n);
  const job = {key:"4-2",late:false,address};
  const body = "c".repeat(64);
  const never = () => assert.fail("unexpected delivery");
  assert.equal(await contact(req(body),env,never,never),503);
  assert.equal(await contact(req(body),config,async()=>[],never),403);
  assert.equal(await contact(req(body),config,async()=>[{...job,address:"other@example.invalid"}],never),403);
  const keys = [];
  for (const [ticket,late] of [[body,false],["d".repeat(64),false],[body,true]]) {
    assert.equal(await contact(req(ticket),config,async()=>[{...job,late}],async (_,opts)=>{
      keys.push(opts.headers["Idempotency-Key"]);
      const message=JSON.parse(opts.body);
      assert.deepEqual(message.to,[address]);
      assert.equal(message.subject.includes("past"),late);
      assert(!message.text.includes(ticket) && !message.text.includes(job.key));
      return Response.json({id:"fake"});
    }),204);
  }
  assert.equal(keys[0],keys[1]);
  assert.notEqual(keys[0],keys[2]);
});
