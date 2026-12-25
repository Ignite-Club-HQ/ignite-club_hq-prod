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
      (k) => env[k],
    )
  ).status;
test("no cron access by default or with a publishable token", async () => {
  for (const action of ["mail", "sweep"]) {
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
      503,
    );
  }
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
