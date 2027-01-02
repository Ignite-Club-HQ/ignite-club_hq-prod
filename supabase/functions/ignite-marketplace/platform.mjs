import { requireSeller } from "./connect-policy.mjs";
export function awaitingDetails(seller, id, club) {
  return seller?.id === id && !seller.deleted && seller.metadata?.platform === "ignite" &&
    seller.metadata.club_id === club && seller.details_submitted === false &&
    !seller.requirements?.disabled_reason;
}

export async function refreshDestinations(actor, stripe, accounts, approvals = new Map()) {
  const ready = [];
  let pending = 0;
  for (const [club, id] of accounts) {
    try {
      const seller = await stripe.accounts.retrieve(id);
      // An approved club entering Stripe details is expected to be unready.
      // Never attest it. Missing approvals, mismatches and API failures still alert.
      const grant = approvals.get(club);
      if (grant?.account === id && typeof grant.admin === "string" && grant.admin.trim() &&
          awaitingDetails(seller, id, club)) {
        pending++;
        continue;
      }
      requireSeller(seller, id, club);
      if (seller.capabilities?.transfers !== "active") continue;
      ready.push([club, id]);
    } catch {
      continue;
    }
  }
  await actor.attest_destinations(ready);
  return accounts.size - ready.length - pending;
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
