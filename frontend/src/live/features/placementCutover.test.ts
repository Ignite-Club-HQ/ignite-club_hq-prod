import { expect, it, vi } from "vitest";
import { placementRows } from "./placementCutover";

const prod = "cqb7g-hyaaa-aaac5-aaera-cai";
const missing = "Canister has no update method 'active_placements'";

it("reads the old placement query only for eligible clubs on the legacy production actor", async () => {
  const actor = {active_placements: vi.fn().mockRejectedValue(Error(missing)), club_placements: vi.fn().mockResolvedValue([])};
  await placementRows(actor,"club",true,prod);
  expect(actor.club_placements).toHaveBeenCalledWith("club");
  actor.active_placements.mockResolvedValue([]);
  await placementRows(actor,"club",true,prod);
  expect(actor.club_placements).toHaveBeenCalledTimes(1);
});

it("rejects unrelated errors and never retries against the old query on Dev or for free clubs", async () => {
  const actor = {active_placements: vi.fn(), club_placements: vi.fn()};
  expect(await placementRows(actor,"club",false,prod)).toEqual([]);
  expect(actor.active_placements).not.toHaveBeenCalled();
  for (const reason of ["Access required","Timeout","has no update method get_club_subscription", missing]) {
    actor.active_placements.mockRejectedValue(Error(reason));
    await expect(placementRows(actor,"club",true,reason === missing ? "dev" : prod)).rejects.toThrow(reason);
  }
  expect(actor.club_placements).not.toHaveBeenCalled();
});
