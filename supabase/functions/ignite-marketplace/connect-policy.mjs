// Trusted mapping only. Never infer payout rights from a name or Stripe metadata alone.
export function destinations(json) {
  const input = JSON.parse(json);
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Invalid mapping");
  const map = new Map(Object.entries(input));
  if (map.size > 250 || new Set(map.values()).size !== map.size)
    throw Error("Too many or shared destinations");
  for (const [club, id] of map) {
    if (
      !club.trim() ||
      Array.from(club).length > 128 ||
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
