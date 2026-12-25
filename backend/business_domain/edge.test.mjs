import { handle } from "./edge.mjs";
import test from "node:test";
import assert from "node:assert/strict";
const token = "m".repeat(40);
const call = async (path, headers = {}, env = {}) =>
  (
    await handle(
      new Request("https://example.invalid/ignite-marketplace/" + path, {
        method: "POST",
        headers,
        body: "{}",
      }),
      (k) =>
        k === "SUPABASE_URL"
          ? "https://yabcfiuntwqjwvschnji.supabase.co"
          : env[k],
    )
  ).status;
test("no cron access by default or with a publishable token", async () => {
  for (const action of ["sweep"]) {
    assert.equal(await call(action), 401);
    assert.equal(
      await call(
        action,
        { "x-ignite-cron": "wrong" },
        { IGNITE_CRON_TOKEN: token },
      ),
      401,
    );
    assert.equal(
      await call(
        action,
        { "x-ignite-cron": token },
        { IGNITE_CRON_TOKEN: token },
      ),
      401,
    );
  }
  assert.equal(await call("mail"), 404);
  assert.equal(await call("refund"), 404);
});
test("unsigned webhooks cannot trigger outbound calls", async () => {
  assert.equal(await call("connect"), 503);
  const config = {
    IGNITE_MARKETPLACE_RELEASE: "cqb7g-hyaaa-aaac5-aaera-cai",
    STRIPE_SECRET_KEY: "sk_live_synthetic",
    IGNITE_MARKETPLACE_WEBHOOK_SECRET: "whsec_synthetic",
  };
  assert.equal(await call("connect", {}, config), 400);
  assert.equal(
    await call("connect", { "stripe-signature": "invalid" }, config),
    400,
  );
});

test("job tickets are consumed once, scoped to the job, and Dev cannot access production", async () => {
  const base = "https://ecsdwrarzfexssxtrymj.supabase.co";
  const get = (k) => {
    assert.equal(k, "SUPABASE_URL");
    return base;
  };
  const ticket = "a".repeat(64);
  let pending = true;
  const claim = async (_, job, value) => {
    if (job !== "check" || value !== ticket || !pending) return false;
    pending = false;
    return true;
  };
  const req = (path) =>
    new Request(base + "/functions/v1/ignite-marketplace/" + path, {
      method: "POST",
      headers: { "x-ignite-ticket": ticket },
    });
  assert.equal((await handle(req("sweep"), get, claim)).status, 401);
  assert.equal((await handle(req("check"), get, claim)).status, 204);
  assert.equal((await handle(req("check"), get, claim)).status, 401);
  for (const path of ["connect", "contact", "sweep"])
    assert.equal((await handle(req(path), get, async () => true)).status, 503);
  assert.equal(
    (await handle(req("check"), () => undefined, claim)).status,
    403,
  );
});
