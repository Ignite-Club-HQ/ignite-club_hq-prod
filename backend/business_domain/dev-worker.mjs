import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { Principal } from "@icp-sdk/core/principal";
import Stripe from "stripe";
import { workerIdl } from "./worker-idl.mjs";
import { sandboxPayments } from "./package-checkout.mjs";

export function listener(worker) {
  return createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      const finish = (code) => {
        res.writeHead(code, { "Cache-Control": "no-store" });
        res.end();
      };
      if (req.method !== "POST" || req.url !== "/dev/connect")
        return finish(404);
      const sig = req.headers["stripe-signature"];
      if (
        !sig ||
        req.headers["content-type"]?.split(";")[0] !== "application/json"
      )
        return finish(400);
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 262144) return finish(413);
          chunks.push(chunk);
        }
        await worker.webhook(Buffer.concat(chunks), sig);
        finish(204);
      } catch (e) {
        finish(
          e instanceof Stripe.errors.StripeSignatureVerificationError
            ? 400
            : 503,
        );
      }
    },
  );
}

export function scheduler(worker, report) {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    try {
      const failed = await worker.sweep();
      if (failed.length)
        report("DEV reconciliation failures: " + failed.length);
    } catch {
      report("DEV sweep failed");
    } finally {
      busy = false;
    }
  };
}

const required = [
  "CANISTER",
  "IDENTITY_FILE",
  "STRIPE_KEY",
  "CONNECT_SECRET",
  "ACCOUNTS",
  "RETURN_URL",
];
export function missing(env) {
  return required.map((k) => "IGNITE_DEV_" + k).filter((k) => !env[k]?.trim());
}
async function main(env, mode) {
  const absent = missing(env);
  if (absent.length) {
    console.error("Missing DEV settings:", absent.join(", "));
    process.exitCode = 1;
    return;
  }
  if (!["check", "serve"].includes(mode)) throw Error();
  const canisterId = Principal.fromText(env.IGNITE_DEV_CANISTER);
  const identity = Ed25519KeyIdentity.fromJSON(
    await readFile(env.IGNITE_DEV_IDENTITY_FILE, "utf8"),
  );
  const accounts = new Map(Object.entries(JSON.parse(env.IGNITE_DEV_ACCOUNTS)));
  if (
    !accounts.size ||
    [...accounts].some(
      ([id, a]) =>
        !id.trim() || typeof a !== "string" || !/^acct_[A-Za-z0-9]+$/.test(a),
    )
  )
    throw Error();
  const url = new URL(env.IGNITE_DEV_RETURN_URL);
  if (
    url.pathname !== "/business/preview" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error();
  const agent = await HttpAgent.create({
    host: "https://icp-api.io",
    identity,
    shouldSyncTime: false,
  });
  const actor = Actor.createActor(workerIdl, { agent, canisterId });
  const key = env.IGNITE_DEV_STRIPE_KEY;
  const worker = sandboxPayments({
    Stripe,
    actor,
    key,
    accounts,
    namespace: "dev-" + canisterId.toText(),
    returnUrl: url.href,
    webhookSecret: env.IGNITE_DEV_CONNECT_SECRET,
  });
  const stripe = new Stripe(key);
  if ((await stripe.balance.retrieve()).livemode !== false) throw Error();
  for (const id of new Set(accounts.values())) {
    const account = await stripe.accounts.retrieve(id);
    if (
      account.id !== id ||
      !account.details_submitted ||
      !account.charges_enabled ||
      !account.payouts_enabled ||
      account.capabilities?.card_payments !== "active"
    )
      throw Error();
  }
  if (await actor.is_live()) throw Error();
  await actor.sandbox_queue();
  console.log("DEV account readiness and worker access checks passed");
  if (mode === "check") return;
  const server = listener(worker);
  server.on("error", () => {
    console.error("DEV listener failed");
    process.exitCode = 1;
  });
  server.listen(8787, "127.0.0.1", () => {
    const tick = scheduler(worker, console.error);
    const interval = setInterval(tick, 60000);
    server.once("close", () => clearInterval(interval));
    void tick();
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.env, process.argv[2] ?? "check").catch(() => {
    console.error(
      "DEV preflight failed. Check configuration, worker grant and Stripe test accounts.",
    );
    process.exitCode = 1;
  });
