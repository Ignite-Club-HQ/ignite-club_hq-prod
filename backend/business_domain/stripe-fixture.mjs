// Synthetic provider with genuine Stripe SDK webhook signing and verification.
// The SDK instance is used only for its local webhook utilities.
import SDK from "stripe";
import { sandboxPayments } from "./package-checkout.mjs";
export function fixture(actor, clock, {club = "old", revision = 4, base = 10005, feeOverride, legacy = false} = {}) {
  const account = "acct_dev",
    key = "sk_test_mock",
    webhookSecret = "whsec_offline_fixture";
  const webhooks = new SDK(key).webhooks;
  const platformSecret = "whsec_platformfixture";
  const commission = feeOverride ?? Math.floor((base + 5) / 10);
  const total = legacy ? base : base + commission;
  const charge = {
    ...(!legacy && { transfer:"tr_fixture", transfer_data:{destination:account} }),
    id: "ch_test",
    livemode: false,
    paid: true,
    payment_intent: "pi_1",
    currency: "aud",
    amount: total,
    amount_refunded: 0,
    application_fee: commission ? "fee_1" : null,
    disputed: false,
  };
  const fee = {
    id: "fee_1",
    livemode: false,
    account,
    charge: charge.id,
    amount: commission,
    currency: "aud",
    amount_refunded: 0,
  };
  const ref = "dev-1-" + revision;
  const session = {
    id: "cs_test_a",
    url: "https://checkout.stripe.com/c/pay/cs_test_a",
    livemode: false,
    mode: "payment",
    client_reference_id: ref,
    payment_status: "unpaid",
    status: "open",
    amount_total: total,
    currency: "aud",
    payment_intent: {
      ...(!legacy && {transfer_data:{destination:account}}),
      id: "pi_1",
      livemode: false,
      status: "succeeded",
      currency: "aud",
      amount_received: total,
      application_fee_amount: commission || null,
      metadata: { package: ref },
      latest_charge: charge,
    },
  };
  const requests = [];
  const seller = {
    metadata: { platform: "ignite", club_id: club },
    id: account,
    charges_enabled: true,
    payouts_enabled: true,
    details_submitted: true,
    capabilities: { card_payments: "active", transfers:"active" },
  };
  class Stripe {
    webhooks = webhooks;
    accounts = { retrieve: async () => seller };
    checkout = {
      sessions: {
        create: async (body, options) => {
          requests.push({ body, options });
          return session;
        },
        retrieve: async () => session,
      },
    };
    applicationFees = { retrieve: async () => fee };
    refunds = {
      create: async (body, options) => {
        requests.push({ body, options });
        charge.amount_refunded = charge.amount;
        fee.amount_refunded = fee.amount;
      },
    };
  }
  const config = {
    actor,
    clock,
    Stripe,
    key,
    webhookSecret, platformSecret,
    accounts: new Map([[club, account]]),
    namespace: "dev",
    returnUrl: "https://example.invalid/business/preview",
  };
  const worker = sandboxPayments(config);
  function event(overrides = {}) {
    const payload = JSON.stringify({
      object: "event",
      type: "checkout.session.completed",
      ...(legacy && {account}),
      livemode: false,
      data: { object: session },
      ...overrides,
    });
    const header = webhooks.generateTestHeaderString({
      payload,
      secret: legacy ? webhookSecret : platformSecret,
    });
    return worker.webhook(Buffer.from(payload), header, !legacy);
  }
  return { config, event, worker, session, charge, fee, requests, seller };
}
