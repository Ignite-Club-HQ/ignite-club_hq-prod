import test from "node:test";
import assert from "node:assert/strict";
import { deliverPending } from "./mail-worker.mjs";
const env = {
  IGNITE_MAIL_RELEASE: "cqb7g-hyaaa-aaac5-aaera-cai",
  RESEND_API_KEY: "synthetic",
  ICP_EMAIL_FROM: "test@example.invalid",
};
test("mail delivery consumes an authorised code and uses its exact recipient", async () => {
  let code,
    sent = 0;
  const actor = {
    pending_codes: async () => ["1"],
    issue_code: async (id, value) => {
      assert.equal(id, "1");
      code = value;
      return "owner@example.invalid";
    },
  };
  await deliverPending(actor, env, async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(url, "https://api.resend.com/emails");
    assert.deepEqual(body.to, ["owner@example.invalid"]);
    assert.match(code, /^[a-f0-9]{32}$/);
    assert.ok(body.text.includes(code));
    sent++;
    return { ok: true, json: async () => ({ id: "synthetic" }) };
  });
  assert.equal(sent, 1);
});
test("no secret or wrong deployment prevents claims, failures never replay", async () => {
  let claims = 0;
  const actor = {
    pending_codes: async () => ["1"],
    issue_code: async () => {
      claims++;
      return "owner@example.invalid";
    },
  };
  await assert.rejects(deliverPending(actor, { ...env, RESEND_API_KEY: "" }));
  await assert.rejects(
    deliverPending(actor, { ...env, IGNITE_MAIL_RELEASE: "other" }),
  );
  assert.equal(claims, 0);
  await assert.rejects(
    deliverPending(actor, env, async () => {
      throw Error("private");
    }),
    /Check mail/,
  );
  assert.equal(claims, 1);
});
