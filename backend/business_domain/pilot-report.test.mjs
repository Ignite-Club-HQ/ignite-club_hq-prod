import test from "node:test";
import assert from "node:assert/strict";
import { pilotReport } from "./pilot-report.mjs";
const row = {
  business: "private",
  campaign: "untrusted",
  receipt: [{ acquired: true, club: "club-private" }],
};
const paid = {
  id: 1n,
  revision: 2n,
  state: "Paid",
  gross: 100000n,
  fee: 10000n,
  refunded: 0n,
  feeReturned: 0n,
};
const page = (rows) => async (offset) =>
  rows.slice(Number(offset), Number(offset) + 50);
const actor = {
  marketplace_status: async () => ({ production: false }),
  referral_report: page([
    { ...row, campaign: "pilot" },
    ...Array(49).fill(row),
    { ...row, receipt: [{ acquired: true, club: "another" }] },
  ]),
  settlement_log: page([
    ...Array(50).fill(paid),
    { ...paid, state: "Disputed" },
    { ...paid, id: 2n, state: "Expired" },
    { ...paid, id: 2n, revision: 4n },
  ]),
};
test("deduplicates across pages, excludes disputed fees and hides unapproved labels", async () => {
  const result = await pilotReport(actor, {
    campaigns: ["pilot"],
    activeClubs: ["club-private", "another"],
    totalCostCents: 20000n,
  });
  assert.equal(result.referrals.nominations, 51);
  assert.equal(result.referrals.introducers, 1);
  assert.equal(result.referrals.active, 2);
  assert.equal(result.campaigns[0].active, 1);
  assert.equal(result.costPerActiveClubCents, 10000n);
  assert.equal(result.sandbox.paidFeeCents, 10000n);
  assert.equal(result.sandbox.paidGrossCents, 100000n);
  assert.equal(result.sandbox.needsReview, 1);
  assert.equal(result.sandbox.expired, 1);
  assert.doesNotMatch(
    JSON.stringify(result, (_, v) => (typeof v === "bigint" ? String(v) : v)),
    /private|untrusted|another/,
  );
});
test("missing activation evidence cannot imply active clubs or zero CAC", async () => {
  const r = await pilotReport(actor);
  assert.equal(r.referrals.active, null);
  assert.equal(r.costPerActiveClubCents, null);
  assert.equal(
    (await pilotReport(actor, { activeClubs: [], totalCostCents: 0n }))
      .costPerActiveClubCents,
    null,
  );
  await assert.rejects(pilotReport(actor, { totalCostCents: -1n }));
});
test("snapshot serialises AUD cents and leaves identifiers and campaign labels behind", async () => {
  const { pilotSnapshot } = await import("./pilot-report.mjs");
  const json = await pilotSnapshot(actor, {
    campaigns: ["pilot"],
    activeClubs: ["club-private"],
  });
  const snapshot = JSON.parse(json);
  assert.equal(snapshot.format, "ignite-sandbox-v1");
  assert.equal(snapshot.sandbox.paidFeeCents, "10000");
  assert.equal(snapshot.referrals.active, 1);
  assert.doesNotMatch(json, /private|untrusted|another|pilot/);
});

test("rejects production before reading a pilot ledger", async () => {
  await assert.rejects(
    pilotReport({ marketplace_status: async () => ({ production: true }) }),
    /production data/,
  );
});
