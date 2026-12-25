import { timingSafeEqual } from "node:crypto";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import Stripe from "stripe";
import { workerIdl } from "./worker-idl.mjs";
import { destinations } from "./connect-policy.mjs";
import { refreshDestinations, verifyPlatform } from "./platform.mjs";
import { productionPayments } from "./package-checkout.mjs";
import { deliverPending } from "./mail-delivery.mjs";

const id = "cqb7g-hyaaa-aaac5-aaera-cai";
const host = "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net";
const reply = (status) => new Response(null, { status });
const bytes = new TextEncoder();
const mailIdl = ({ IDL: I }) =>
  I.Service({
    pending_codes: I.Func([], [I.Vec(I.Text)], []),
    issue_code: I.Func([I.Text, I.Text], [I.Text], []),
  });
async function service(json, idl) {
  const identity = Ed25519KeyIdentity.fromJSON(json);
  const agent = await HttpAgent.create({ identity, host });
  return Actor.createActor(idl, { agent, canisterId: id });
}
async function signedBody(req, stripe, secret) {
  const sig = req.headers.get("stripe-signature");
  if (!sig || !secret?.startsWith("whsec_") || !req.body) throw Error();
  const data = new Uint8Array(262144);
  let n = 0;
  for await (const chunk of req.body) {
    if (n + chunk.length > data.length) throw Error();
    data.set(chunk, n);
    n += chunk.length;
  }
  const raw = data.subarray(0, n);
  const event = await stripe.webhooks.constructEventAsync(raw, sig, secret);
  if (!event.livemode || !event.account) throw Error();
  return { raw, sig };
}
export async function handle(req, get) {
  if (req.method !== "POST") return reply(405);
  const action = new URL(req.url).pathname.split("/").pop();
  if (!["connect", "mail", "sweep"].includes(action)) return reply(404);
  if (action !== "connect") {
    const expected = get("IGNITE_CRON_TOKEN");
    const token = bytes.encode(req.headers.get("x-ignite-cron") || "");
    if (
      !expected ||
      expected.length < 32 ||
      token.length !== bytes.encode(expected).length ||
      !timingSafeEqual(token, bytes.encode(expected))
    )
      return reply(401);
  }
  try {
    if (action === "mail") {
      if (get("IGNITE_MAIL_RELEASE") !== id) return reply(503);
      const actor = await service(get("IGNITE_MAIL_IDENTITY_JSON"), mailIdl);
      await deliverPending(actor, {
        IGNITE_MAIL_RELEASE: id,
        RESEND_API_KEY: get("RESEND_API_KEY"),
        ICP_EMAIL_FROM: get("ICP_EMAIL_FROM"),
      });
      return reply(204);
    }
    if (get("IGNITE_MARKETPLACE_RELEASE") !== id) return reply(503);
    const key = get("STRIPE_SECRET_KEY"),
      webhookSecret = get("IGNITE_MARKETPLACE_WEBHOOK_SECRET");
    if (!/^(sk|rk)_live_[a-zA-Z0-9]+$/.test(key)) return reply(503);
    const stripe = new Stripe(key);
    let payload;
    if (action === "connect") {
      try {
        payload = await signedBody(req, stripe, webhookSecret);
      } catch {
        return reply(400);
      }
    }
    const accounts = destinations(get("IGNITE_CONNECT_ACCOUNTS"));
    const actor = await service(
      get("IGNITE_MARKETPLACE_IDENTITY_JSON"),
      workerIdl,
    );
    const worker = productionPayments({
      Stripe,
      actor,
      key,
      accounts,
      namespace: "prod-" + id,
      returnUrl: "https://igniteclubhq.com/business",
      webhookSecret,
    });
    await verifyPlatform(stripe);
    if (payload) await worker.webhook(payload.raw, payload.sig);
    else {
      if (!(await actor.marketplace_status()).production) return reply(503);
      const offline = await refreshDestinations(actor, stripe, accounts);
      const failed = await worker.sweep();
      if (offline || failed.length) return reply(503);
    }
    return reply(204);
  } catch {
    return reply(503);
  }
}
