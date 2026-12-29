import assert from "node:assert/strict";
import { contact } from "../../supabase/functions/ignite-marketplace/contact.mjs";

const env = {
  SUPABASE_URL: "https://yabcfiuntwqjwvschnji.supabase.co",
  IGNITE_MAIL_RELEASE: "cqb7g-hyaaa-aaac5-aaera-cai",
  RESEND_API_KEY: "fixture",
  ICP_EMAIL_FROM: "test@example.org",
};
const ticket = "a".repeat(32);
const job = { id: "7", code: "b".repeat(32), address: "owner@example.org" };
const sent = [];
function deliver(jobs, config = env) {
  return contact(new Request("https://example.org", {
    method: "POST", headers: {"content-type":"text/plain"}, body: ticket,
  }), key => config[key], async () => jobs, async (_, options) => {
    sent.push(JSON.parse(options.body));
    return Response.json({ id: "fixture" });
  });
}
assert.equal(await deliver([], {}), 503);
assert.equal(await deliver([]), 403);
assert.equal(await deliver([{ ...job, id: "7?redirect" }]), 422);
assert.equal(await deliver([job]), 204);
assert.equal(sent.length, 1);
assert.deepEqual(sent[0].to, [job.address]);
assert.ok(sent[0].text.includes("https://igniteclubhq.com/business#verify=7." + job.code));
assert.ok(sent[0].text.includes("\n\n" + job.code + "\n\n"));
assert.ok(!sent[0].text.includes(ticket));
