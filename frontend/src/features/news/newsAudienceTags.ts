import type { ClubNewsRow } from "./useClubNews";
import type { PendingClubNews } from "./pendingClubNews";

export type NewsAudienceTag = { key: string; label: string };

export function getNewsAudienceTags(
  post: Pick<ClubNewsRow, "target_team_ids" | "target_competition_id" | "target_mini_league_id">,
  teamNames: ReadonlyMap<string, string>,
  competitionNames: ReadonlyMap<string, string>,
): NewsAudienceTag[] {
  if (post.target_competition_id) {
    return [{ key: post.target_competition_id, label: competitionNames.get(post.target_competition_id) || "Competition" }];
  }
  if (post.target_mini_league_id) return [{ key: post.target_mini_league_id, label: "Mini league" }];

  const teamIds = [...new Set((post.target_team_ids ?? []).filter(Boolean))];
  const tags = teamIds.flatMap(id => {
    const label = teamNames.get(id);
    return label ? [{ key: id, label }] : [];
  });
  const unnamed = teamIds.length - tags.length;
  if (unnamed) tags.push({ key: "unnamed-teams", label: unnamed === 1 ? "Team" : `${unnamed} teams` });
  return tags;
}

export function getPendingNewsAudienceTags(post: Pick<PendingClubNews, "draft" | "audienceLabel">): NewsAudienceTag[] {
  return post.draft.audience === "club" ? [] : [{ key: post.draft.audience, label: post.audienceLabel }];
}
