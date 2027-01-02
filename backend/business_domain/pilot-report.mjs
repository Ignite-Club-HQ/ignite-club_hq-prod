// Server-side only. Use a controller actor with authenticated update calls.
export const reportIdl = ({ IDL: I }) => {
  const n = I.Nat,
    t = I.Text;
  const page = (fields) => I.Func([n], [I.Vec(I.Record(fields))], []);
  return I.Service({
    marketplace_status: I.Func(
      [],
      [I.Record({ production: I.Bool, open: I.Bool })],
      [],
    ),
    referral_report: page({
      key: n,
      business: t,
      campaign: t,
      receipt: I.Opt(I.Record({ club: t, acquired: I.Bool })),
    }),
    settlement_log: page({
      id: n,
      revision: n,
      state: t,
      gross: n,
      fee: n,
      refunded: n,
      feeReturned: n,
    }),
  });
};

async function pages(read, consume) {
  for (let offset = 0n; ; offset += 50n) {
    const rows = await read(offset);
    for (const r of rows) consume(r);
    if (rows.length < 50) return;
  }
}
function group() {
  return {
    nominations: 0,
    accepted: 0,
    businesses: new Set(),
    introducers: new Set(),
    acquired: 0,
    active: 0,
  };
}
function summarize(g) {
  return {
    ...g,
    businesses: g.businesses.size,
    introducers: g.introducers.size,
  };
}
export async function pilotReport(
  actor,
  { campaigns = [], activeClubs, totalCostCents } = {},
) {
  if ((await actor.marketplace_status()).production)
    throw new Error("Sandbox reports cannot use production data");
  if (
    totalCostCents !== undefined &&
    (typeof totalCostCents !== "bigint" || totalCostCents < 0n)
  )
    throw Error("Expected nonnegative AUD cents");
  const active = activeClubs === undefined ? null : new Set(activeClubs);
  const groups = new Map(campaigns.map((code) => [code, group()]));
  const all = group(),
    other = group(),
    seen = new Set();
  await pages(
    (offset) => actor.referral_report(offset),
    (r) => {
      const receipt = r.receipt[0];
      const acquired = receipt?.acquired && !seen.has(receipt.club);
      if (acquired) seen.add(receipt.club);
      for (const g of [all, groups.get(r.campaign) ?? other]) {
        g.nominations++;
        g.businesses.add(r.business);
        if (receipt) g.accepted++;
        if (acquired) {
          g.acquired++;
          if (active?.has(receipt.club)) {
            g.active++;
            g.introducers.add(r.business);
          }
        }
      }
    },
  );
  function summary(g) {
    const counts = summarize(g);
    return active ? counts : { ...counts, active: null, introducers: null };
  }
  const latest = new Map();
  await pages(
    (offset) => actor.settlement_log(offset),
    (r) => latest.set(r.id + ":" + r.revision, r),
  );
  const sandbox = {
    reservations: latest.size,
    expired: 0,
    paid: 0,
    refunded: 0,
    needsReview: 0,
    pending: 0,
    paidGrossCents: 0n,
    clubShareCents: 0n,
    paidFeeCents: 0n,
    returnedCents: 0n,
    returnedFeeCents: 0n,
  };
  for (const r of latest.values()) {
    sandbox.returnedCents += r.refunded;
    sandbox.returnedFeeCents += r.feeReturned;
    switch (r.state) {
      case "Paid":
        sandbox.paid++;
        sandbox.paidGrossCents += r.gross;
        sandbox.clubShareCents += r.gross - r.fee;
        sandbox.paidFeeCents += r.fee;
        break;
      case "Expired":
        sandbox.expired++;
        break;
      case "Refunded":
        sandbox.refunded++;
        break;
      case "Open":
      case "Creating":
      case "Reserved":
        sandbox.pending++;
        break;
      default:
        sandbox.needsReview++;
    }
  }
  const count = BigInt(all.active);
  return {
    referrals: summary(all),
    campaigns: Array.from(groups, ([campaign, g]) => ({
      campaign,
      ...summary(g),
    })),
    unclassified: summary(other),
    costPerActiveClubCents:
      count && totalCostCents !== undefined
        ? (totalCostCents + count / 2n) / count
        : null,
    sandbox,
  };
}

// Explicit projection keeps raw identifiers and free-form labels out of the UI.
export async function pilotSnapshot(actor, options) {
  const { referrals, sandbox, costPerActiveClubCents } = await pilotReport(
    actor,
    options,
  );
  return JSON.stringify(
    {
      format: "ignite-sandbox-v1",
      generated: new Date().toISOString(),
      referrals,
      sandbox,
      costPerActiveClubCents,
    },
    (_, value) => (typeof value === "bigint" ? value.toString() : value),
  );
}
