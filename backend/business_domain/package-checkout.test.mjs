import { sandboxPayments } from "./package-checkout.mjs";
import { fixture } from "./stripe-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
function setup() {
  const state = {
    state: "Reserved",
    session: "",
    id: 1n,
    account: "",
    revision: 4n,
    version: 1n,
  };
  const calls = [];
  const actor = {
    marketplace_status: async () => ({ production: false, open: false }),
    sandbox_order: async () => ({
      listing: {
        club: "old",
        id: 1n,
        revision: 4n,
        fee: 1001n,
        offer: { title: "Club event", gross: 10005n },
      },
      created: 0n,
      reference: [],
    }),
    sandbox_status: async () => ({ ...state }),
    begin_checkout: async () => {},
    bind_checkout: async (id, rev, session) =>
      Object.assign(state, { state: "Open", session, account: "acct_dev" }),
    expire_checkout: async (...args) => calls.push(args),
    sandbox_receipt: async (...args) => calls.push(args),
    reconcile_adjustment: async (...args) => calls.push(args),
  };
  return { ...fixture(actor, () => 1000), state, calls };
}
test("test account readiness and direct charge with exact fee", async () => {
  const { config, worker, seller, requests } = setup();
  assert.throws(() => sandboxPayments({ ...config, key: "sk_live_mock" }));
  await assert.rejects(
    sandboxPayments({ ...config, accounts: new Map() }).create(1n),
  );
  seller.payouts_enabled = false;
  await assert.rejects(worker.create(1n));
  assert.equal(requests.length, 0);
  seller.payouts_enabled = true;
  await worker.create(1n);
  const [{ body, options }] = requests;
  assert.equal(body.mode, "payment");
  assert.equal(body.line_items[0].price_data.unit_amount, 10005);
  assert.equal(body.payment_intent_data.application_fee_amount, 1001);
  assert.deepEqual(options, {
    stripeAccount: "acct_dev",
    idempotencyKey: "dev-1-4",
  });
});
test("signature, session, connected account, test mode and actual fee are required", async () => {
  const { worker, event, session, fee, calls } = setup();
  await worker.create(1n);
  await assert.rejects(worker.webhook(Buffer.from("{}"), "bad"));
  await assert.rejects(event({ livemode: true }));
  await assert.rejects(event({ account: "acct_elsewhere" }));
  session.status = "complete";
  session.payment_status = "paid";
  session.id = "cs_test_wrong";
  await assert.rejects(event());
  session.id = "cs_test_a";
  fee.amount = 0;
  await assert.rejects(event());
  assert.equal(calls.length, 0);
  fee.amount = 1001;
  await event();
  assert.deepEqual(calls[0], [1n, "cs_test_a", 10005n, 1001n]);
});
test("provider expiry releases only unpaid checkout", async () => {
  const { worker, event, session, calls } = setup();
  await worker.create(1n);
  await event();
  assert.equal(calls.length, 0);
  session.status = "expired";
  await event({ type: "checkout.session.expired" });
  assert.deepEqual(calls, [[1n, 4n, "cs_test_a"]]);
});

import { checkAccounts, destinations } from "./connect-accounts.mjs";
test("existing Connect checks only read mode and approved accounts", async () => {
  const { seller, worker, requests } = setup();
  const map = destinations('{"old":"acct_dev"}');
  const stripe = {
    balance: { retrieve: async () => ({ livemode: true }) },
    accounts: { retrieve: async () => seller },
  };
  assert.equal(await checkAccounts(stripe, map, true), 1);
  await assert.rejects(checkAccounts(stripe, map, false));
  assert.throws(() => destinations('{"old":"acct_dev","other":"acct_dev"}'));
  for (const metadata of [
    undefined,
    { club_id: "other", platform: "ignite" },
    { club_id: "old", platform: "other" },
  ]) {
    seller.metadata = metadata;
    await assert.rejects(checkAccounts(stripe, map, true));
    await assert.rejects(worker.create(1n));
  }
  assert.equal(requests.length, 0);
});

import { productionPayments } from "./package-checkout.mjs";
test("dedicated production worker rejects sandbox configuration, ledger, checkout and event", async () => {
  const { config, session, requests, worker, charge, fee, calls, event } =
    setup();
  const live = {
    ...config,
    namespace: "prod-mock",
    returnUrl: "https://igniteclubhq.com/business",
  };
  assert.throws(() => productionPayments(live));
  live.key = "sk_live_synthetic";
  const production = productionPayments(live);
  await assert.rejects(production.create(1n), /Ledger mode/);
  assert.equal(requests.length, 0);
  config.actor.marketplace_status = async () => ({
    production: true,
    open: true,
  });
  await assert.rejects(worker.create(1n), /Ledger mode/);
  await assert.rejects(production.create(1n), /Invalid checkout session/);
  session.livemode = true;
  session.id = "cs_live_synthetic";
  session.url = "https://checkout.stripe.com/c/pay/" + session.id;
  await production.create(1n);
  assert.equal(requests.at(-1).body.mode, "payment");
  assert.equal(
    requests.at(-1).body.payment_intent_data.application_fee_amount,
    1001,
  );
  session.status = "complete";
  session.payment_status = "paid";
  session.client_reference_id = session.payment_intent.metadata.package =
    "prod-mock-1-4";
  session.payment_intent.livemode = charge.livemode = fee.livemode = true;
  await production.reconcile(1n);
  assert.deepEqual(calls[0], [1n, "cs_live_synthetic", 10005n, 1001n]);
  await assert.rejects(event({ livemode: true }));
});
import { refreshDestinations } from "./production-worker.mjs";
test("withdraws a destination from the catalogue when Stripe no longer permits charges", async () => {
  const { seller } = setup();
  const updates = [];
  const actor = { attest_destinations: async (rows) => updates.push(rows) };
  const stripe = { accounts: { retrieve: async () => seller } };
  const mapping = new Map([["old", seller.id]]);
  assert.equal(await refreshDestinations(actor, stripe, mapping), 0);
  seller.charges_enabled = false;
  assert.equal(await refreshDestinations(actor, stripe, mapping), 1);
  assert.deepEqual(updates, [[["old", seller.id]], []]);
});

import { verifyPlatform } from "./production-worker.mjs";
test("rejects another platform even with active live charges", async () => {
  const acct = { id: "acct_wrong", charges_enabled: true };
  const stripe = {
    accounts: { retrieve: async () => acct },
    balance: { retrieve: async () => ({ livemode: true }) },
  };
  await assert.rejects(verifyPlatform(stripe));
  acct.id = "acct_1T2kh6D2HIRCsShe";
  await verifyPlatform(stripe);
  stripe.balance.retrieve = async () => ({ livemode: false });
  await assert.rejects(verifyPlatform(stripe));
});
