import { expect, it } from "vitest";
import { marketplaceTarget } from "./marketplaceTarget";

it("pins the preview to OpenCloud Dev and rejects cross-environment settings", () => {
  const dev = "cxazs-kaaaa-aaac5-aaerq-cai";
  expect(marketplaceTarget("opencloud-dev", "other")).toBe(dev);
  expect(marketplaceTarget("opencloud-prod", dev)).toBeUndefined();
  expect(marketplaceTarget("opencloud-prod")).toBeUndefined();
  expect(marketplaceTarget(undefined, dev)).toBeUndefined();
});
