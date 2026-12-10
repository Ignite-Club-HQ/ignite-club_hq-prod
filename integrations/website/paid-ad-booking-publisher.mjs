// Called by the website's order service with a committed, server-verified order.
export const WEBSITE_AD_PLACEMENTS = Object.freeze(["home", "schedule", "messages"]);

export function websiteAdBookingIdl({ IDL }) {
  const creative = IDL.Record({
    name: IDL.Text,
    headline: IDL.Opt(IDL.Text),
    artwork_url: IDL.Text,
    link_url: IDL.Text,
    placements: IDL.Vec(IDL.Text),
    paid_from_ms: IDL.Nat64,
    paid_until_ms: IDL.Nat64,
  });
  const booking = IDL.Record({ revision: IDL.Nat64, creative: IDL.Opt(creative) });
  return IDL.Service({
    sync_website_ad_booking: IDL.Func([IDL.Text, booking], [IDL.Variant({ Ok: IDL.Null, Err: IDL.Text })], []),
  });
}

export async function publishWebsiteAdBooking(publishers, order) {
  if (publishers.length === 0) throw new Error("Website ad publisher targets are missing");
  const revision = BigInt(order.revision);
  if (revision <= 0n) throw new Error("A positive order revision is required");

  let creative = [];
  if (order.approved === true && order.paid === true && order.revoked === false) {
    const placements = WEBSITE_AD_PLACEMENTS.filter(placement => order.placements.includes(placement));
    if (placements.length === 0 || placements.length !== new Set(order.placements).size) {
      throw new Error("Unknown website ad placement");
    }
    const { paidFromMs, paidUntilMs } = order;
    if (!Number.isSafeInteger(paidFromMs) || !Number.isSafeInteger(paidUntilMs)
      || paidFromMs <= 0 || paidUntilMs <= paidFromMs) {
      throw new Error("A verified paid period is required");
    }
    creative = [{
      name: order.businessName,
      headline: order.headline ? [order.headline] : [],
      artwork_url: order.artworkUrl,
      link_url: order.linkUrl,
      placements,
      paid_from_ms: BigInt(paidFromMs),
      paid_until_ms: BigInt(paidUntilMs),
    }];
  }

  const results = await Promise.allSettled(publishers.map(async actor => {
    const result = await actor.sync_website_ad_booking(order.id, { revision, creative });
    if (!Object.hasOwn(result, "Ok")) throw new Error("Insights refused the order update");
  }));
  const rejected = results.filter(result => result.status === "rejected").length;
  if (rejected > 0) throw new Error(`Website ad update failed on ${rejected} of ${publishers.length} app groups`);
}
