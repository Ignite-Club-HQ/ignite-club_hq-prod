import test from "node:test";
import assert from "node:assert/strict";
import { check } from "./runtime/check-commissioning.mjs";
import endpoint from "./runtime/connect-endpoint.json" with { type: "json" };

test("commissioning requires pinned authorities, production ledger and closed routes", async () => {
  const principal = text => ({toText: () => text});
  const config = {
    identityService: principal("fyeax-jqaaa-aaac5-aaeaq-cai"),
    clubs: ["fndr2-iyaaa-aaac5-aaeda-cai","ggvhz-oaaaa-aaac5-aaejq-cai"].map(principal),
    mailConfigured: true,
  };
  const mode = {production: true, open: false};
  const routes = {check:401, contact:503, connect:503};
  let live = false;
  const run = () => check({deployment_status: async () => config},
    {marketplace_status: async () => mode, is_live: async () => live},
    async route => routes[route]);
  assert.ok(Object.values(await run()).every(Boolean));
  mode.production = false;
  assert.equal((await run()).commissioned, false);
  config.clubs.pop();
  config.identityService = principal("other");
  routes.connect = 204;
  live = true;
  const result = await run();
  for (const flag of ["identityPinned","clubAuthoritiesPinned","connectUnavailable","closed"])
    assert.equal(result[flag], false);
  live = false;
  mode.open = true;
  assert.equal((await run()).closed, false);
});

test("dedicated Connect endpoint excludes subscription and platform events", () => {
  assert.equal(endpoint.connect, true);
  assert.equal(endpoint.url, "https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/ignite-marketplace/connect");
  for (const event of ["checkout.session.completed","checkout.session.expired",
    "charge.refunded","charge.dispute.created","charge.dispute.closed"])
    assert.ok(endpoint.enabled_events.includes(event));
  for (const event of endpoint.enabled_events)
    assert.match(event, /^(checkout\.session\.(completed|expired)|charge\.(refunded|dispute\.[a-z_]+))$/);
});
