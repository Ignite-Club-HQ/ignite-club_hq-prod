import { requireSeller } from "./connect-policy.mjs";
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
