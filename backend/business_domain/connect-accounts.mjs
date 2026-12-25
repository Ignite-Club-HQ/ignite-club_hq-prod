import Stripe from "stripe";
import { pathToFileURL } from "node:url";

import { destinations, requireSeller } from "./connect-policy.mjs";
export { destinations, requireSeller };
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
