import { sandboxPayments } from "./package-checkout.mjs";
import assert from "node:assert/strict";
import test from "node:test";
test("club receives a direct package charge, fee is deducted and only matching test receipts settle", async () => {
  let request, opts, receipt;
  const id = 7n;
  const session = {
    id: "cs_test_token",
    livemode: false,
    mode: "payment",
    client_reference_id: "dev-7",
    payment_status: "paid",
    amount_total: 10005,
    currency: "aud",
    payment_intent: {
      livemode: false,
      status: "succeeded",
      currency: "aud",
      amount_received: 10005,
      application_fee_amount: 1001,
      metadata: { package: "dev-7" },
    },
  };
  class Stripe {
    checkout = {
      sessions: {
        create: async (r, o) => {
          request = r;
          opts = o;
          return session;
        },
        retrieve: async (s, query, options) => {
          assert.equal(options.stripeAccount, "acct_dev");
          return session;
        },
      },
    };
  }
  const config = {
    Stripe,
    key: "sk_test_mock",
    namespace: "dev",
    returnUrl: "https://example.invalid/business/preview",
    accounts: new Map([["club", "acct_dev"]]),
    actor: {
      sandbox_order: async () => ({
        listing: {
          club: "club",
          id,
          fee: 1001n,
          offer: { title: "Club event", gross: 10005n },
        },
        reference: [],
      }),
      sandbox_receipt: async (...args) => {
        receipt = args;
      },
    },
  };
  assert.throws(() => sandboxPayments({ ...config, key: "sk_live_mock" }));
  await assert.rejects(
    sandboxPayments({ ...config, accounts: new Map() }).create(id),
  );
  const worker = sandboxPayments(config);
  await worker.create(id);
  assert.equal(request.mode, "payment");
  assert.equal(request.line_items[0].price_data.unit_amount, 10005);
  assert.equal(request.payment_intent_data.application_fee_amount, 1001);
  assert.deepEqual(opts, {
    stripeAccount: "acct_dev",
    idempotencyKey: "dev-7",
  });
  await assert.rejects(worker.reconcile(id, "cs_live_token"));
  session.payment_intent.application_fee_amount = 0;
  await assert.rejects(worker.reconcile(id, session.id));
  assert.equal(receipt, undefined);
  session.payment_intent.application_fee_amount = 1001;
  await worker.reconcile(id, session.id);
  assert.deepEqual(receipt, [7n, session.id, 10005n, 1001n]);
});
