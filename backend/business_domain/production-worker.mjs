// Server only. "check" is read-only with respect to payments. No test fallback.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { Principal } from "@icp-sdk/core/principal";
import Stripe from "stripe";
import { workerIdl } from "./worker-idl.mjs";
import { listener, scheduler } from "./dev-worker.mjs";
import {
  checkAccounts,
  destinations,
  requireSeller,
} from "./connect-accounts.mjs";
import { productionPayments } from "./package-checkout.mjs";

export async function refreshDestinations(actor, stripe, accounts) {
  const ready = [];
  for (const [club, id] of accounts) {
    try {
      const seller = await stripe.accounts.retrieve(id);
      requireSeller(seller, id, club);
      ready.push([club, id]);
    } catch {
      continue;
    }
  }
  await actor.attest_destinations(ready);
  return accounts.size - ready.length;
}
// Match the approved live platform, even when the supplied key is a valid live key.
export async function verifyPlatform(stripe) {
  const platform = await stripe.accounts.retrieve();
  if (
    platform.id !== "acct_1T2kh6D2HIRCsShe" ||
    platform.charges_enabled !== true ||
    (await stripe.balance.retrieve()).livemode !== true
  )
    throw Error("Live Ignite platform required");
}
export async function start(env, mode, id) {
  if (!["check", "serve", "refund"].includes(mode)) throw Error();
  const canisterId = Principal.fromText(env.IGNITE_MARKETPLACE_CANISTER);
  if (canisterId.toText() !== "cqb7g-hyaaa-aaac5-aaera-cai")
    throw Error("Wrong marketplace");
  const accounts = destinations(env.IGNITE_CONNECT_ACCOUNTS);
  const key = env.STRIPE_SECRET_KEY;
  const identity = Ed25519KeyIdentity.fromJSON(
    await readFile(env.IGNITE_MARKETPLACE_IDENTITY_FILE, "utf8"),
  );
  const agent = await HttpAgent.create({
    host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net",
    identity,
  });
  const actor = Actor.createActor(workerIdl, { agent, canisterId });
  const worker = productionPayments({
    Stripe,
    actor,
    key,
    accounts,
    namespace: "prod-" + canisterId.toText(),
    returnUrl: "https://igniteclubhq.com/business",
    webhookSecret: env.IGNITE_MARKETPLACE_WEBHOOK_SECRET,
  });
  if (!(await actor.marketplace_status()).production) throw Error();
  await actor.sandbox_queue();
  const stripe = new Stripe(key);
  await verifyPlatform(stripe);
  if (mode === "check") {
    await checkAccounts(stripe, accounts, true);
    console.log(
      "Production ledger, worker grant and configured destinations verified. Webhook delivery requires independent verification.",
    );
    return;
  }
  if (env.IGNITE_MARKETPLACE_RELEASE !== canisterId.toText()) throw Error();

  if (mode === "refund") {
    if (!/^[1-9][0-9]{0,5}$/.test(id)) throw Error();
    return worker.refundApproved(BigInt(id));
  }
  const server = listener(worker, "/marketplace/connect");
  server.on("error", () => {
    console.error("Marketplace listener failed");
    process.exitCode = 1;
  });
  server.listen(8788, "127.0.0.1", () => {
    const tick = scheduler(
      {
        async sweep() {
          try {
            if (await refreshDestinations(actor, stripe, accounts))
              console.error("Some club destinations unavailable");
          } catch {
            console.error("Destination refresh failed");
          }
          return worker.sweep();
        },
      },
      () => console.error("Marketplace reconciliation requires review"),
    );
    const timer = setInterval(tick, 60000);
    server.once("close", () => clearInterval(timer));
    void tick();
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  start(process.env, process.argv[2] ?? "check", process.argv[3]).catch(() => {
    console.error(
      "Marketplace worker stopped. Check operator configuration and account readiness.",
    );
    process.exitCode = 1;
  });
