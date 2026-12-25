import assert from "node:assert/strict";
import test from "node:test";
import Stripe from "stripe";
import { listener, scheduler, missing } from "./dev-worker.mjs";
import { fixture } from "./stripe-fixture.mjs";
test("DEV configuration is required", () =>
  assert.equal(missing({}).length, 6));
test("raw Connect event over loopback", async (t) => {
  const { worker, config } = fixture({});
  const server = listener(worker);
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port + "/dev/connect";
  const payload = JSON.stringify(
    {
      type: "account.updated",
      account: "acct_dev",
      livemode: false,
      data: { object: {} },
    },
    null,
    2,
  );
  const sig = new Stripe(config.key).webhooks.generateTestHeaderString({
    payload,
    secret: config.webhookSecret,
  });
  const post = async (body, path = url) =>
    (
      await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": sig,
        },
        body,
      })
    ).status;
  assert.equal(await post(payload), 204);
  assert.equal(await post(payload), 204);
  assert.equal(await post(payload + " "), 400);
  assert.equal(await post(payload, url + "/refund"), 404);
  assert.equal(await post("a".repeat(262145)), 413);
  worker.webhook = async () => {
    throw Error("sensitive");
  };
  assert.equal(await post(payload), 503);
});
test("skip overlapping sweeps and retry after failure", async () => {
  let calls = 0;
  const logs = [];
  const tick = scheduler(
    {
      async sweep() {
        if (++calls === 1) throw Error("private");
        return [5n];
      },
    },
    (x) => logs.push(x),
  );
  await Promise.all([tick(), tick()]);
  await tick();
  assert.equal(calls, 2);
  assert.deepEqual(logs, [
    "DEV sweep failed",
    "DEV reconciliation failures: 1",
  ]);
});
