import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { resolveLocalAuthMode } from "@/lab/localRuntimeMode";
import { acrossLists } from "@/live/featureScopes";
import { withFeatureBackend } from "@/live/featureRouter";
import { listLiveCompetitionCards } from "@/live/features/competitions";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { useClubTeamsForNews, useTeamNamesByIds, type ClubNewsRow } from "./useClubNews";

export function useNewsAudienceNames(posts: readonly ClubNewsRow[]) {
  const { user } = useAuth();
  const icp = isFeatureRoutedToIcp("competitions");
  const local = resolveLocalAuthMode(window.location.search, true);
  const teamPosts = posts.filter(post => post.target_team_ids?.length);
  const teamClubs = new Set(teamPosts.map(post => post.club_id));
  const clubHint = teamClubs.size === 1 ? teamPosts[0].club_id : null;
  const teamIds = teamPosts.flatMap(post => post.target_team_ids ?? []);
  const { data: clubTeams = [] } = useClubTeamsForNews(clubHint);
  const { data: targetedTeams = [] } = useTeamNamesByIds(teamIds, clubHint);
  const teams = new Map<string, string>([...clubTeams, ...targetedTeams].map(team => [team.id, team.name]));

  const competitionIds = [...new Set(posts.flatMap(post => post.target_competition_id ? [post.target_competition_id] : []))].sort();
  const { data: competitionRows = [] } = useQuery({
    queryKey: ["news-competition-names", user?.id, icp, competitionIds],
    enabled: !!user?.id && !local && competitionIds.length > 0,
    staleTime: 5 * 60_000,
    queryFn: () => withFeatureBackend<Array<{ id: string; name: string }>>("competitions", {
      supabase: async () => {
        const { data, error } = await supabase.from("competitions").select("id, name").in("id", competitionIds);
        if (error) throw error;
        return data ?? [];
      },
      icp: async ctx => (await listLiveCompetitionCards(ctx))
        .filter(item => competitionIds.includes(item.id))
        .map(({ id, name }) => ({ id, name })),
    }, acrossLists),
  });
  const competitions = new Map<string, string>(competitionRows.map(item => [item.id, item.name]));
  return { teams, competitions };
}
