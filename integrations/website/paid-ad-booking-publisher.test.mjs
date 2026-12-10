import assert from "node:assert/strict";
import { test } from "node:test";
import { publishWebsiteAdBooking, WEBSITE_AD_PLACEMENTS } from "./paid-ad-booking-publisher.mjs";

const paid = {
  id: "11111111-1111-4111-8111-111111111111",
  revision: 1,
  approved: true,
  paid: true,
  revoked: false,
  placements: ["messages", "home"],
  businessName: "Community Sports Store",
  headline: "",
  artworkUrl: "https://assets.test/banner.png",
  linkUrl: "https://advertiser.test/",
  paidFromMs: 1000,
  paidUntilMs: 2000,
};

test("approved paid bookings publish only their booked placements and paid dates", async () => {
  const messages = [];
  const actor = { sync_website_ad_booking: async (...args) => (messages.push(args), { Ok: null }) };
  await publishWebsiteAdBooking([actor, actor], paid);
  const expected = [paid.id, {
    revision: 1n,
    creative: [{
      name: paid.businessName, headline: [], artwork_url: paid.artworkUrl, link_url: paid.linkUrl,
      placements: ["home", "messages"], paid_from_ms: 1000n, paid_until_ms: 2000n,
    }],
  }];
  assert.deepEqual(messages, [expected, expected]);
  assert.deepEqual(WEBSITE_AD_PLACEMENTS, ["home", "schedule", "messages"]);
});

test("unpaid, pending and revoked orders withdraw the creative", async () => {
  const messages = [];
  const actor = { sync_website_ad_booking: async (...args) => (messages.push(args), { Ok: null }) };
  for (const patch of [{ paid: false }, { approved: false }, { revoked: true }]) {
    await publishWebsiteAdBooking([actor], { ...paid, ...patch, revision: 2 });
  }
  assert.deepEqual(messages, Array(3).fill([paid.id, { revision: 2n, creative: [] }]));
});

test("unknown slots, unverifiable paid periods and partial publication fail", async () => {
  const ok = { sync_website_ad_booking: async () => ({ Ok: null }) };
  const unavailable = { sync_website_ad_booking: async () => { throw new Error("offline"); } };
  await assert.rejects(publishWebsiteAdBooking([ok], { ...paid, placements: ["chat-thread"] }), /Unknown website ad placement/);
  await assert.rejects(publishWebsiteAdBooking([ok], { ...paid, paidUntilMs: undefined }), /verified paid period/);
  await assert.rejects(publishWebsiteAdBooking([ok, unavailable], paid), /failed on 1 of 2/);
});
