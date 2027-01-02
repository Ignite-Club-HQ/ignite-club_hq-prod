import { sweepMarketplace } from "./onboarding.mjs";
import postgres from "postgres";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import Stripe from "stripe";
import { workerIdl } from "./worker-idl.mjs";
import { destinations } from "./connect-policy.mjs";
import { verifyPlatform } from "./platform.mjs";
import { productionPayments } from "./package-checkout.mjs";
import { contact } from "./contact.mjs";

const id = "cqb7g-hyaaa-aaac5-aaera-cai";
const host = "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net";
const reply = (status) => new Response(null, { status });
const dev = "https://ecsdwrarzfexssxtrymj.supabase.co";
const prod = "https://yabcfiuntwqjwvschnji.supabase.co";

// The caller never chooses the host or DB. Only a digest lives in the private table.
async function consume(get, job, ticket) {
  const sql = postgres(get("SUPABASE_DB_URL"), {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    ssl: "require",
    onnotice: () => {},
  });
  try {
    // Only a database operator can issue a diagnostic ticket. Bind both
    // the confirmed user and current email, so address changes invalidate it.
    if (job === "mail-test") {
      const rows = await sql`delete from ignite_marketplace.tickets t using auth.users u
        where t.digest = extensions.digest(${ticket}::text, 'sha256')
        and t.expires > clock_timestamp()
        and t.job = 'mail-test:' || u.id::text || ':' ||
          encode(extensions.digest(lower(u.email), 'sha256'),'hex')
        and u.email_confirmed_at is not null and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= clock_timestamp())
        and lower(u.email) like '%@igniteclubhq.app'
        returning lower(u.email) as address, encode(t.digest,'hex') as ref`;
      return rows[0];
    }
    const rows = await sql`delete from ignite_marketplace.tickets
      where digest = extensions.digest(${ticket}::text, 'sha256')
      and job = ${job} and expires > clock_timestamp() returning job`;
    return rows.length === 1;
  } finally {
    await sql.end({ timeout: 1 });
  }
}
async function service(json, idl) {
  const identity = Ed25519KeyIdentity.fromJSON(json);
  const agent = await HttpAgent.create({ identity, host });
  return Actor.createActor(idl, { agent, canisterId: id });
}
async function signedBody(req, stripe, secret, platform) {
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
  if (!event.livemode || Boolean(event.account) === platform) throw Error();
  return { raw, sig };
}
import { provision, secretName, validSecret } from "./commission.mjs";
async function withVault(get, operation) {
  const sql = postgres(get("SUPABASE_DB_URL"), {
    max:1, prepare:false, connect_timeout:5, ssl:"require", onnotice:()=>{},
  });
  try {
    return await operation({
      async read() {
        const [row] = await sql`select decrypted_secret from vault.decrypted_secrets where name = ${secretName}`;
        return row ? JSON.parse(row.decrypted_secret) : null;
      },
      async write(value) {
        await sql`select vault.create_secret(${JSON.stringify(value)}::text, ${secretName}::text)`;
      }
    });
  } finally { await sql.end({timeout:1}); }
}
export async function handle(req, get, claim = consume) {
  if (req.method !== "POST") return reply(405);
  const action = new URL(req.url).pathname.split("/").pop();
  if (!["check", "connect", "destination", "contact", "sweep", "mail-test", "preflight", "commission"].includes(action))
    return reply(404);
  const project = get("SUPABASE_URL");
  if (project !== dev && project !== prod) return reply(403);
  try {
    if (action === "contact") return reply(await contact(req, get));
    if (action !== "connect" && action !== "destination") {
      const ticket = req.headers.get("x-ignite-ticket") || "";
      if (!/^[0-9a-f]{64}$/.test(ticket)) return reply(401);
      if (action === "mail-test") {
        if (project !== prod) return reply(403);
        const target = await claim(get, action, ticket);
        if (!target || !/^[a-z0-9._+-]{1,64}@igniteclubhq[.]app$/.test(target.address)
            || !/^[0-9a-f]{64}$/.test(target.ref)) return reply(401);
        const key = get("RESEND_API_KEY"), from = get("ICP_EMAIL_FROM");
        if (!key || !from) return reply(503);
        const result = await fetch("https://api.resend.com/emails", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
          headers: {
            Authorization: "Bearer " + key,
            "Content-Type": "application/json",
            "Idempotency-Key": "mail-test-" + target.ref,
          },
          body: JSON.stringify({
            from, to: [target.address],
            subject: "Ignite marketplace email delivery test",
            text: "This is a one-time delivery test from Ignite Club HQ. No account was changed. No action is required.",
          }),
        });
        return reply(result.ok ? 204 : 502);
      }
      if (!(await claim(get, action, ticket)))
        return reply(401);
      if (action === "check") return reply(204);
    }
    // Dev may exercise authentication and scheduling only, even if a live secret is misconfigured.
    if (project !== prod) return reply(503);
    const setup = action === "preflight" || action === "commission";
    const release = get("IGNITE_MARKETPLACE_RELEASE");
    if (release && release !== id) return reply(503);
    if (setup && (get("IGNITE_MARKETPLACE_WEBHOOK_SECRET") || release)) return reply(409);
    const key = get("STRIPE_SECRET_KEY");
    if (!/^(sk|rk)_live_[a-zA-Z0-9]+$/.test(key)) return reply(503);
    const stripe = new Stripe(key);
    if (setup) {
      const signer = get("IGNITE_MARKETPLACE_IDENTITY_JSON");
      if (!signer) return reply(424);
      const actor = await service(signer, workerIdl);
      return reply(await withVault(get, store=>provision(stripe, actor, store, action==="commission")));
    }
    const saved = release ? null : await withVault(get, store=>store.read());
    const webhookSecret = release ? get("IGNITE_MARKETPLACE_WEBHOOK_SECRET") : saved?.secret;
    if (!validSecret(webhookSecret)) return reply(503);
    let payload;
    const platformSecret = get("IGNITE_DESTINATION_WEBHOOK_SECRET");
    const platform = action === "destination";
    if (platform && (!validSecret(platformSecret) || platformSecret === webhookSecret)) return reply(503);
    if (action === "connect" || platform) {
      try {
        payload = await signedBody(req, stripe, platform ? platformSecret : webhookSecret, platform);
      } catch {
        return reply(400);
      }
    }
    if (!/^whsec_[A-Za-z0-9]+$/.test(webhookSecret)) return reply(503);
    const accounts = destinations(get("IGNITE_CONNECT_ACCOUNTS") ?? (saved ? "{}" : undefined));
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
      webhookSecret, platformSecret,
    });
    await verifyPlatform(stripe);
    if (payload) await worker.webhook(payload.raw, payload.sig, platform);
    else {
      const status = await actor.marketplace_status();
      if (!status.production || !status.open) return reply(503);
      return reply(await sweepMarketplace(actor, stripe, accounts, worker, get("IGNITE_CONNECT_ONBOARDING")));
    }
    return reply(204);
  } catch {
    return reply(503);
  }
}
