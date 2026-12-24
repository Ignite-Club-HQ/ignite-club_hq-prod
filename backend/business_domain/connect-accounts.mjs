import Stripe from "stripe";
import { pathToFileURL } from "node:url";

// Trusted mapping only. Never infer payout rights from a name or Stripe metadata alone.
export function destinations(json) {
  const input = JSON.parse(json);
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Invalid mapping");
  const map = new Map(Object.entries(input));
  if (!map.size || new Set(map.values()).size !== map.size)
    throw Error("Missing or shared destination");
  for (const [club, id] of map) {
    if (
      !club.trim() ||
      club !== club.trim() ||
      typeof id !== "string" ||
      !/^acct_[a-zA-Z0-9]+$/.test(id)
    )
      throw Error("Invalid mapping");
  }
  return map;
}
export function requireSeller(seller, id, club) {
  if (
    seller.id !== id ||
    seller.metadata?.platform !== "ignite" ||
    seller.metadata?.club_id !== club ||
    seller.details_submitted !== true ||
    seller.charges_enabled !== true ||
    seller.payouts_enabled !== true ||
    seller.capabilities?.card_payments !== "active"
  )
    throw Error("Connected account not ready or club mismatch");
}
export async function checkAccounts(stripe, map, live) {
  if ((await stripe.balance.retrieve()).livemode !== live)
    throw Error("Stripe mode mismatch");
  for (const [club, id] of map)
    requireSeller(await stripe.accounts.retrieve(id), id, club);
  return map.size;
}
// No checkout, worker, canister, webhook registration or write operations in this command.
async function checkExisting(env) {
  const key = env.STRIPE_SECRET_KEY;
  if (!/^(sk|rk)_live_[a-zA-Z0-9]+$/.test(key) || !env.IGNITE_CONNECT_ACCOUNTS)
    throw Error();
  const count = await checkAccounts(
    new Stripe(key),
    destinations(env.IGNITE_CONNECT_ACCOUNTS),
    true,
  );
  console.log("Verified existing Ignite Connect destinations:", count);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  checkExisting(process.env).catch(() => {
    console.error(
      "Connect check failed. Verify server access, reviewed mapping, mode and account readiness.",
    );
    process.exitCode = 1;
  });
