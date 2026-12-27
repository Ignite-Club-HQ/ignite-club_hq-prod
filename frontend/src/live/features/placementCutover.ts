import type { Placement } from "./marketplace";

// The app can publish before the standalone marketplace upgrade.
export async function placementRows(
  actor: {
    active_placements(club: string): Promise<Placement[]>;
    club_placements(club: string): Promise<Placement[]>;
  },
  club: string,
  eligible: boolean,
  target: string | undefined,
) {
  if (!eligible) return [];
  try {
    return await actor.active_placements(club);
  } catch (error) {
    if (
      target !== "cqb7g-hyaaa-aaac5-aaera-cai" ||
      !/has no update method\s+['"`]?active_placements\b/i.test(String(error))
    ) throw error;
    return actor.club_placements(club);
  }
}
