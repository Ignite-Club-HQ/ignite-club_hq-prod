import { useState, useCallback, useMemo, useEffect } from "react";
import { MINI_LEAGUES_ENABLED } from "@/lib/miniLeaguesFeature";
import { LogoImage } from "@/components/ui/logo-image";
import { useQuery } from "@tanstack/react-query";
import { withReadDeadline } from "@/live/readDeadline";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { selectCachedProfilesByIds } from "@/lib/profileCache";
import { useAuth } from "@/hooks/useAuth";
import { useUnreadMessageCounts } from "@/hooks/useUnreadMessageCounts";
import { useClubTheme } from "@/hooks/useClubTheme";
import { Users, Trophy, ChevronRight, Building2, Images } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { cacheTeams, getCachedClub } from "@/lib/clubTeamCache";
import { getSignedPhotoUrls } from "@/hooks/useSignedPhotoUrl";
import { setCachedCarousel, getCachedCarouselWithTs } from "@/lib/myTeamsCarouselCache";
import { filterDeletedTeams } from "@/lib/deletedTeamTombstones";
import { carouselReady } from "@/components/home/carouselLoadingPolicy";
import { clearMyTeamsCarouselCache } from "@/lib/invalidateTeamLists";
import { format, isToday, isTomorrow, parseISO, differenceInDays } from "date-fns";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { mergeLists, withFeatureBackend } from "@/live/featureRouter";
import type { TeamOrLeague } from "@/components/home/icpCarouselItems";
const listLiveEvents: typeof import("@/live/features/events").listLiveEvents = (async (...args: unknown[]) => ((await import("@/live/features/events")).listLiveEvents as (...a: unknown[]) => unknown)(...args)) as never;
import { useCarouselResumeRecovery } from '@/hooks/useCarouselResumeRecovery';
import { markStage } from "@/lib/perfStages";
import { timeCarouselRead } from "@/lib/carouselReadTiming";
let carouselModule: Promise<typeof import("@/components/home/icpCarouselItems")> | undefined;
const loadCarouselModule = () => carouselModule ??= import("@/components/home/icpCarouselItems");

// Render Supabase storage URLs through the image-transform endpoint at a tiny
// width so the 28×28 avatar thumbnails don't download full-resolution originals.
function toThumb(src: string, width = 96, quality = 60): string {
  if (!src) return src;
  const objectMatch = src.match(/\/storage\/v1\/object\/(public|sign|authenticated)\//);
  const renderMatch = src.match(/\/storage\/v1\/render\/image\/(public|sign)\//);
  if (!objectMatch && !renderMatch) return src;
  let transformed = src;
  if (objectMatch) {
    transformed = src.replace(
      `/storage/v1/object/${objectMatch[1]}/`,
      `/storage/v1/render/image/${objectMatch[1] === "authenticated" ? "sign" : objectMatch[1]}/`,
    );
  }
  const [base, query = ""] = transformed.split("?");
  const params = new URLSearchParams(query);
  params.delete("width"); params.delete("height"); params.delete("quality"); params.delete("resize");
  params.set("width", String(width));
  params.set("quality", String(quality));
  params.set("resize", "cover");
  return `${base}?${params.toString()}`;
}


interface NextEventInfo {
  title: string;
  dateLabel: string;
  type: string;
  eventDate: string;
}

interface DateParts {
  timeLabel: string;
  dayLabel: string;
  pill: string | null;
}

function formatShortDate(dateStr: string): string {
  const p = formatDateParts(dateStr);
  return `${p.dayLabel} ${p.timeLabel}${p.pill ? ` (${p.pill})` : ""}`;
}

function formatDateParts(dateStr: string): DateParts {
  const date = parseISO(dateStr);
  const now = new Date();
  const time = format(date, "h:mma").toLowerCase();
  const days = differenceInDays(date, now);
  if (isToday(date)) return { timeLabel: time, dayLabel: "Today", pill: "Today" };
  if (isTomorrow(date)) return { timeLabel: time, dayLabel: "Tomorrow", pill: "in 1d" };
  if (days >= 0 && days <= 6) return { timeLabel: time, dayLabel: format(date, "EEEE"), pill: `in ${days}d` };
  return { timeLabel: time, dayLabel: format(date, "EEE d MMM"), pill: null };
}


interface MemberSummary {
  count: number;
  avatars: string[];
}

function MyTeamsCarouselSkeleton() {
  return (
    <section className="space-y-2.5" aria-hidden="true">
      <h2 className="text-[17px] font-semibold px-1 tracking-tight">My Teams</h2>
      <div className="-mx-4 px-4 overflow-x-auto scrollbar-hide">
        <div className="flex gap-3 pb-1 pr-4">
          {[1, 2].map((i) => (
            <div key={i} className="shrink-0 w-[72vw] max-w-[260px] h-[132px] rounded-2xl border border-border/60 bg-card px-4 pt-3.5 pb-3 flex flex-col animate-pulse">
              <div className="flex items-start gap-3 flex-1">
                <div className="h-10 w-10 rounded-full bg-muted shrink-0" />
                <div className="min-w-0 flex-1 space-y-2 pt-1">
                  <div className="h-4 w-2/3 rounded bg-muted" />
                  <div className="h-3 w-1/2 rounded bg-muted/80" />
                </div>
              </div>
              <div className="h-7 border-t border-border/50" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const HOME_CARD_CLASS =
  "shrink-0 w-[72vw] max-w-[260px] h-[132px] cursor-pointer rounded-2xl border border-border/60 bg-card shadow-none transition-colors hover:border-border snap-start overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function CardLogo({ src, kind }: { src?: string | null; kind: "team" | "trophy" }) {
  const fallback = (
    <div className="h-10 w-10 rounded-full flex items-center justify-center shrink-0 bg-primary/10">
      {kind === "team" ? <Users className="h-5 w-5 text-primary" /> : <Trophy className="h-5 w-5 text-primary" />}
    </div>
  );
  return src ? <LogoImage src={src} className="h-10 w-10 rounded-full object-cover shrink-0" fallback={fallback} /> : fallback;
}

function TeamCard({ item, photos, photoCount, competitionName }: {
  item: TeamOrLeague;
  nextEvent?: NextEventInfo;
  photos: { id: string; url: string }[];
  photoCount?: number;
  unreadMessages?: number;
  members?: MemberSummary;
  competitionName?: string;
}) {
  const navigate = useNavigate();
  const navTarget =
    item.type === "team" ? `/teams/${item.id}` :
    item.type === "league" ? `/mini-leagues/${item.id}` :
    `/competitions/${item.id}`;
  const go = useCallback(() => navigate(navTarget), [navigate, navTarget]);
  const isCompetition = item.type === "competition";
  const hasNewPhotos = !isCompetition && (photoCount ?? photos.length) > 0 && photos.length > 0;
  const entryCount = item.competitionTeamCount;

  return (
    <div
      className={HOME_CARD_CLASS}
      role="button"
      tabIndex={0}
      aria-label={isCompetition ? `${item.name} — Competition` : `${item.name} — ${item.club_name}`}
      onClick={go}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
      }}
    >
      <div className="flex h-full flex-col px-4 pt-3.5 pb-3">
        <div className="flex items-start gap-3 min-h-0 flex-1">
          <CardLogo
            src={isCompetition ? item.logo_url : item.logo_url || item.club_logo_url}
            kind={item.type === "team" ? "team" : "trophy"}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-[15px] font-semibold leading-tight text-foreground">{item.name}</h3>
              {item.isOnTrial && (
                <Badge variant="outline" className="text-warning border-warning/60 text-[9px] px-1 py-0 h-[16px] shrink-0">Trial</Badge>
              )}
            </div>
            <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
              {isCompetition ? "Competition" : item.club_name || (item.type === "league" ? "Mini-league" : "")}
            </p>
            {!isCompetition && competitionName && (
              <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                <Trophy className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{competitionName}</span>
              </p>
            )}
          </div>
        </div>
        <div className="flex h-7 items-center justify-between gap-2 border-t border-border/50 pt-2.5">
          <span className="flex min-w-0 items-center gap-1.5 text-[12px]">
            {isCompetition ? (
              typeof entryCount === "number" && entryCount > 0 ? (
                <span className="truncate text-muted-foreground">
                  {entryCount} team entr{entryCount === 1 ? "y" : "ies"}
                </span>
              ) : null
            ) : hasNewPhotos ? (
              <span className="flex items-center gap-1.5 truncate font-medium text-primary">
                <Images className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                New photos
              </span>
            ) : null}
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

interface CarouselSnapshot {
  items: TeamOrLeague[];
  /** Teams are complete; league discovery has not yet certified its inventory. */
  leaguesPending?: boolean;
  nextEvents: Record<string, NextEventInfo>;
  teamPhotos: Record<string, { id: string; url: string }[]>;
  unreadCounts: Record<string, number>;
  teamMembers?: Record<string, MemberSummary>;
  competitionRows?: CompetitionRow[];
}

type CompetitionRow = {
  team_id: string;
  competition_id: string;
  competition_name: string;
  competition_logo_url: string | null;
  competition_sport: string | null;
};

interface MyTeamsPremiumCarouselProps {
  onReadyChange?: (ready: boolean) => void;
}

/**
 * ICP-mode items loader for the carousel: role grants + teams/clubs from the
 * club canister, mini-leagues from the mini-league canister. PlayHQ managed-
 * competition cards stay Supabase-only (approved exception).
 *
 * Reads go straight to the context the dispatcher hands us (the caller's
 * group, or each group in turn for the all-clubs view). Per-item scoped
 * re-routing was tried and made cold opens hang: every team paid its own
 * registry/assignment consensus checks before a single card could paint.
 */

type RequestIdleCallback = (callback: () => void, options?: { timeout: number }) => number;
type CancelIdleCallback = (handle: number) => void;

interface UserRoleRow {
  team_id: string | null;
  club_id: string | null;
  role: string;
}

interface TeamQueryRow {
  id: string;
  name: string;
  logo_url: string | null;
  club_id: string;
  is_pro: boolean | null;
  pro_expires_at: string | null;
}

interface MiniLeaguePlayerRow {
  mini_league_id: string | null;
}

interface AdminLeagueRow {
  id: string;
  club_id: string;
}

interface ManagedPlayhqCompetitionRow {
  id: string;
  name: string;
  logo_url: string | null;
  sport: string | null;
  organizer_club_id: string;
  clubs: { name: string | null; logo_url: string | null; sport: string | null } | { name: string | null; logo_url: string | null; sport: string | null }[] | null;
}

export function MyTeamsPremiumCarousel({ onReadyChange }: MyTeamsPremiumCarouselProps = {}) {
  const { user, initialized } = useAuth();
  const isIcp = resolveAuthBackend() === "icp";
  const navigate = useNavigate();
  const { activeClubFilter } = useClubTheme();
  const [activeCard, setActiveCard] = useState(0);
  useCarouselResumeRecovery(user?.id, activeClubFilter);

  // Hydrate from localStorage so cold opens paint real cards instantly
  const snapshotWithTs = useMemo(
    () => getCachedCarouselWithTs<CarouselSnapshot>(user?.id, activeClubFilter, { allowStale: isIcp }),
    [user?.id, activeClubFilter, isIcp]
  );
  // The team list is always fetched for every club once and filtered on
  // screen, so switching the club theme never waits on a new per-club read.
  const allClubsSnapshotWithTs = useMemo(
    () => getCachedCarouselWithTs<CarouselSnapshot>(user?.id, null, { allowStale: isIcp }),
    [user?.id, isIcp]
  );
  const snapshot = snapshotWithTs?.data ?? allClubsSnapshotWithTs?.data ?? null;
  // A saved empty list is real knowledge too (members with no teams yet):
  // without it they waited on the network every open.
  const hasSavedCards = isIcp ? Array.isArray(snapshot?.items) : !!snapshot?.items.length;


  // Defer non-critical queries (photos) until after first paint to free up the main thread
  const [deferredReady, setDeferredReady] = useState(false);
  useEffect(() => {
    const w = window as Window & {
      requestIdleCallback?: RequestIdleCallback;
      cancelIdleCallback?: CancelIdleCallback;
    };
    const ric = w.requestIdleCallback;
    if (ric) {
      const handle = ric(() => setDeferredReady(true), { timeout: 1500 });
      return () => {
        const cic = w.cancelIdleCallback;
        if (cic) cic(handle);
      };
    }
    const t = setTimeout(() => setDeferredReady(true), 800);
    return () => clearTimeout(t);
  }, []);

  // Fetch teams & leagues
  const { data: rawItems = [], isLoading, isFetching, isError, isSuccess } = useQuery({
    queryKey: ["my-teams-premium-v2", user?.id],
    meta: { persist: !isIcp },
    // Read-only: a stalled cold-start read is abandoned after its deadline and
    // asked again, instead of leaving skeleton cards until the user leaves Home.
    retry: isIcp ? false : 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 4000),
    initialData: isIcp ? allClubsSnapshotWithTs?.data?.items.filter(item => item.type === "team") : allClubsSnapshotWithTs?.data?.items,
    initialDataUpdatedAt: allClubsSnapshotWithTs?.timestamp,
    queryFn: async ({ signal }) => {
      if (!user) return [];
      const activeClubFilter: string | null = null;

      if (isIcp) {
        return timeCarouselRead('teams', () => withReadDeadline(withFeatureBackend("membership", {
          // Unreachable: this branch only runs when ICP mode is active.
          supabase: async () => [] as TeamOrLeague[],
          icp: async (ctx) => (await loadCarouselModule()).fetchIcpCarouselItems(ctx, null, { includeTrial: false, inventory: "teams" }),
        }, { memberGroups: true, merge: mergeLists }), "My teams", 30_000, signal));
      }

      const { data: roles, error: rolesError } = await supabase
        .from("user_roles")
        .select("team_id, club_id, role")
        .eq("user_id", user.id);

      if (rolesError) throw rolesError;
      if (!roles) return [];

      const teamIds = [...new Set(roles.filter(r => r.team_id).map(r => r.team_id))] as string[];
      const leagueAdminClubIds = roles
        .filter(r => r.club_id && r.role === "league_admin")
        .map(r => r.club_id) as string[];
      const managedCompetitionClubIds = [...new Set(
        roles
          .filter(r => r.club_id && ["club_admin", "league_admin", "app_admin"].includes(r.role))
          .map(r => r.club_id),
      )] as string[];
      // Parallel: teams, player-league memberships, and league-admin clubs all depend only on `roles`
      const [teamsRes, playerLeaguesRes, adminLeaguesRes, managedPlayhqCompsRes] = await Promise.all([
        teamIds.length > 0
          ? supabase
              .from("teams")
              .select("id, name, logo_url, club_id, is_pro, pro_expires_at")
              .in("id", teamIds)
              .is("deleted_at", null)
          : Promise.resolve({ data: [] as TeamQueryRow[] }),
        supabase
          .from("mini_league_players")
          .select("mini_league_id")
          .eq("parent_user_id", user.id),
        leagueAdminClubIds.length > 0
          ? supabase
              .from("mini_leagues")
              .select("id, club_id")
              .in("club_id", leagueAdminClubIds)
          : Promise.resolve({ data: [] as AdminLeagueRow[] }),
        managedCompetitionClubIds.length > 0
          ? supabase
              .from("competitions")
              .select("id, name, logo_url, sport, organizer_club_id, clubs:organizer_club_id(name, logo_url, sport)")
              .eq("source", "playhq")
              .eq("status", "active")
              .in("organizer_club_id", managedCompetitionClubIds)
          : Promise.resolve({ data: [] as ManagedPlayhqCompetitionRow[] }),
      ]);

      const result: TeamOrLeague[] = [];
      const teams = teamsRes.data;
      if (teams && teams.length > 0) {
        cacheTeams(teams.map(t => ({
          id: t.id, name: t.name, logo_url: t.logo_url, club_id: t.club_id, level_age: null,
        })));

        // Resolve any missing club metadata (cache hit avoids the join)
        const neededClubIds = [...new Set(teams.map(t => t.club_id).filter(Boolean) as string[])];
        const missingClubIds = neededClubIds.filter(id => !getCachedClub(id));
        if (missingClubIds.length > 0) {
          const { data: clubsData } = await supabase
            .from("clubs")
            .select("id, name, logo_url, sport, is_pro")
            .in("id", missingClubIds);
          if (clubsData) {
            const { cacheClubs } = await import("@/lib/clubTeamCache");
            cacheClubs(clubsData);
          }
        }

        for (const team of teams) {
          if (activeClubFilter && team.club_id !== activeClubFilter) continue;
          const teamRoles = roles.filter(r => r.team_id === team.id);
          const clubRoles = roles.filter(r => r.club_id === team.club_id);
          const canManage = teamRoles.some(r => ['coach', 'team_admin'].includes(r.role)) ||
            clubRoles.some(r => ['club_admin', 'app_admin'].includes(r.role));
          const cachedClub = getCachedClub(team.club_id);
          result.push({
            id: team.id, name: team.name, logo_url: team.logo_url,
            club_logo_url: cachedClub?.logo_url || null,
            type: "team",
            club_name: cachedClub?.name || "", sport: cachedClub?.sport || null,
            club_id: team.club_id, canManage,
            isOnTrial: !!(team.is_pro && team.pro_expires_at),
          });
        }
      }

      // Mini leagues — combine player + league-admin memberships, then fetch full rows
      const leagueIds = new Set((playerLeaguesRes.data as MiniLeaguePlayerRow[] | null)?.map((p) => p.mini_league_id).filter(Boolean) || []);
      (adminLeaguesRes.data as AdminLeagueRow[] | null)?.forEach((l) => leagueIds.add(l.id));

      if (leagueIds.size > 0) {
        const { data: leagues } = await supabase
          .from("mini_leagues")
          .select("id, name, club_id, clubs!club_id(name, sport, logo_url)")
          .in("id", Array.from(leagueIds));

        if (leagues) {
          for (const league of leagues) {
            if (activeClubFilter && league.club_id !== activeClubFilter) continue;
            const canManage = leagueAdminClubIds.includes(league.club_id);
            const cachedClub = getCachedClub(league.club_id);
            result.push({
              id: league.id, name: league.name, logo_url: null,
              club_logo_url: cachedClub?.logo_url || league.clubs?.logo_url || null,
              type: "league",
              club_name: cachedClub?.name || league.clubs?.name || "",
              sport: cachedClub?.sport || league.clubs?.sport || null,
              club_id: league.club_id, canManage,
            });
          }
        }
      }

      if (managedPlayhqCompsRes.data && managedPlayhqCompsRes.data.length > 0) {
        for (const comp of managedPlayhqCompsRes.data as ManagedPlayhqCompetitionRow[]) {
          const organizer = Array.isArray(comp.clubs) ? comp.clubs[0] : comp.clubs;
          // Only show a managed PlayHQ competition under the club that
          // actually organises it — never bleed it into other clubs the
          // user is a member of via the header club filter.
          if (activeClubFilter && comp.organizer_club_id !== activeClubFilter) continue;
          result.push({
            id: comp.id,
            name: comp.name,
            logo_url: comp.logo_url || null,
            club_logo_url: organizer?.logo_url || null,
            type: "competition",
            club_name: organizer?.name || "PlayHQ",
            sport: comp.sport || organizer?.sport || null,
            club_id: comp.organizer_club_id,
            canManage: true,
            competitionTeamsLabel: "Managed competition",
          });
        }
      }

      // Initial sort (without event dates — final activity sort happens in render once nextEvents resolves)
      return result.sort((a, b) => {
        if (a.canManage && !b.canManage) return -1;
        if (!a.canManage && b.canManage) return 1;
        if (a.type === "team" && b.type === "league") return -1;
        if (a.type === "league" && b.type === "team") return 1;
        return a.name.localeCompare(b.name);
      });
    },
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
    placeholderData: isIcp ? undefined : (prev) => prev,
    refetchOnMount: isIcp ? "always" : true,
  });

  // Player-only leagues are independent of club membership; retain a complete
  // all-group discovery without making team reads visit unrelated groups.
  const leagueInventory = useQuery({
    queryKey: ["my-leagues-premium-v2", user?.id],
    meta: { persist: false },
    enabled: isIcp && !!user,
    initialData: isIcp && !allClubsSnapshotWithTs?.data?.leaguesPending ? allClubsSnapshotWithTs?.data?.items.filter(item => item.type === "league") : undefined,
    initialDataUpdatedAt: allClubsSnapshotWithTs?.timestamp,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: "always",
    retry: false,
    queryFn: ({ signal }) => timeCarouselRead('leagues', () => withReadDeadline(withFeatureBackend("competitions", {
      supabase: async () => [] as TeamOrLeague[],
      icp: async ctx => (await loadCarouselModule()).fetchIcpCarouselItems(ctx, null, { includeTrial: false, inventory: "leagues" }),
    }, { everyGroup: true, merge: mergeLists }), "My competitions", 30_000, signal)),
  });

  // Tombstoned teams (deleted via team or club delete) must never render,
  // no matter which cache produced the row.
  const items = useMemo(() => filterDeletedTeams(isIcp ? [...rawItems, ...(Array.isArray(leagueInventory.data) ? leagueInventory.data : [])] : rawItems), [rawItems, isIcp, leagueInventory.data]);

  const scopedItems = useMemo(
    () => (activeClubFilter ? items.filter(i => i.club_id === activeClubFilter) : items),
    [items, activeClubFilter]
  );

  // A transport error is not evidence of revoked access. Successful complete
  // inventory replaces saved rows (including an empty result) below.
  useEffect(() => {
    if (!isIcp && isError) clearMyTeamsCarouselCache(user?.id);
  }, [isIcp, isError, user?.id]);

  // Fetch next events
  const teamIds = scopedItems.filter(i => i.type === "team").map(i => i.id);
  const leagueItemIds = scopedItems.filter(i => i.type === "league").map(i => i.id);

  // Optional badge reads must not hold the primary inventory behind a slow
  // subscription service. These are display-only, never entitlement gates.
  const { data: trialFlags = {}, isFetched: trialsFetched } = useQuery({
    queryKey: ["team-trials-premium", user?.id, teamIds],
    meta: { persist: false },
    queryFn: async () => withFeatureBackend("membership", {
      supabase: async () => ({} as Record<string, boolean>),
      icp: async ctx => {
        const { getLiveTeamSubscription } = await import("@/live/features/club");
        const { readMembershipInScope } = await import("@/live/membershipRouting");
        const rows = await Promise.all(teamIds.map(async teamId => {
          const subscription = await readMembershipInScope(ctx, { teamId }, s => getLiveTeamSubscription(s, teamId));
          return [teamId, !!(subscription?.is_pro && subscription.trial_ends_at_ms?.length)] as const;
        }));
        return Object.fromEntries(rows);
      },
    }, { shared: "person" }),
    enabled: isIcp && !!user && teamIds.length > 0 && deferredReady,
    staleTime: 5 * 60 * 1000,
  });

  const { data: nextEvents = snapshot?.nextEvents ?? {}, isFetched: eventsFetched } = useQuery({
    queryKey: ["team-next-events-premium", user?.id, teamIds, leagueItemIds],
    queryFn: async () => {
      const now = new Date().toISOString();
      const map: Record<string, NextEventInfo> = {};

      const extractOpponent = (title: string): string | null => {
        // Match " v " or " vs " (case-insensitive). Take the right-hand side.
        const m = title.match(/\s+vs?\.?\s+(.+)$/i);
        return m ? m[1].trim() : null;
      };
      const buildLabel = (type: string | null, opponent: string | null, title: string, isBye: boolean) => {
        if (type === "training") return "Training";
        if (type === "social") return "Social";
        if ((type === "game" || type === "mini_league") && isBye) return "BYE — no match";
        const opp = opponent || extractOpponent(title);
        if ((type === "game" || type === "mini_league") && opp) return `Game v ${opp}`;
        if (type === "game" || type === "mini_league") return "Game";
        return title;
      };

      // ICP mode: next event per team from the events canister, plus next
      // upcoming session per mini-league from the mini-league canister.
      if (isIcp) {
        return withFeatureBackend("events", {
          // Unreachable: this branch only runs when ICP mode is active.
          supabase: async () => map,
          icp: async (ctx) => {
            const nowMs = Date.now();
            await Promise.all(
              teamIds.map(async (teamId) => {
                try {
                  const events = (await (await import("@/live/contentRouting")).readContentInScope(ctx, "events", { teamId }, (s) => listLiveEvents(s, null, teamId))) as any[];
                  const next = events
                    .filter((e) => !e.deleted && !e.cancelled && Number(e.starts_at_ms) >= nowMs)
                    .sort((a, b) => Number(a.starts_at_ms) - Number(b.starts_at_ms))[0];
                if (next) {
                    const start = new Date(Number(next.starts_at_ms));
                    map[teamId] = {
                      title: buildLabel(next.event_type, null, next.title, false),
                      dateLabel: formatShortDate(start.toISOString()),
                      type: next.event_type,
                      eventDate: start.toISOString(),
                    };
                  }
                } catch { /* team vanished */ }
              }),
            );
            await Promise.all(
              leagueItemIds.map(async (leagueId) => {
                try {
                  const { listLiveSessions } = await import("@/live/features/miniLeagues");
                  const sessions = (await (await import("@/live/contentRouting")).readContentInScope(ctx, "mini_leagues", { miniLeagueId: leagueId }, (s) => listLiveSessions(s, leagueId))) as any[];
                  const next = sessions
                    .filter((s) => s.status !== "cancelled" && s.status !== "deleted")
                    .map((s) => ({ s, when: new Date(`${s.session_date}T${s.start_time}`) }))
                    .filter((e) => !Number.isNaN(e.when.getTime()) && e.when.getTime() >= nowMs)
                    .sort((a, b) => a.when.getTime() - b.when.getTime())[0];
                  if (next) {
                    map[leagueId] = {
                      title: "Match",
                      dateLabel: formatShortDate(next.when.toISOString()),
                      type: "mini_league",
                      eventDate: next.when.toISOString(),
                    };
                  }
                } catch { /* league not visible */ }
              }),
            );
            return map;
          },
        }, { shared: "person" }); // each team/league is read from its own group above
      }

      // PER-SCOPE FAN-OUT: one `.in(...)` query with a global limit lets a
      // busy team's fixture list consume the whole window and starve quieter
      // teams of their "next event" label. Bound each team individually.
      if (teamIds.length > 0) {
        const results = await Promise.all(
          teamIds.map((teamId) =>
            supabase
              .from("events")
              .select("team_id, title, type, opponent, event_date, is_bye")
              .eq("team_id", teamId)
              .gte("event_date", now)
              .eq("is_cancelled", false)
              .order("event_date", { ascending: true })
              .limit(1)
          )
        );
        const data = results.flatMap((r) => r.data || []);
        {
          for (const event of data) {
            if (event.team_id && !map[event.team_id]) {
              map[event.team_id] = {
                title: buildLabel(event.type, event.opponent, event.title, !!event.is_bye),
                dateLabel: formatShortDate(event.event_date),
                type: event.type,
                eventDate: event.event_date,
              };
            }
          }
        }
      }

      if (leagueItemIds.length > 0) {
        const results = await Promise.all(
          leagueItemIds.map((leagueId) =>
            supabase
              .from("events")
              .select("mini_league_id, title, type, opponent, event_date, is_bye")
              .eq("mini_league_id", leagueId)
              .gte("event_date", now)
              .eq("is_cancelled", false)
              .order("event_date", { ascending: true })
              .limit(1)
          )
        );
        const data = results.flatMap((r) => r.data || []);
        {
          for (const event of data) {
            if (event.mini_league_id && !map[event.mini_league_id]) {
              map[event.mini_league_id] = {
                title: buildLabel(event.type, event.opponent, event.title, !!event.is_bye),
                dateLabel: formatShortDate(event.event_date),
                type: event.type,
                eventDate: event.event_date,
              };
            }
          }
        }
      }

      return map;
    },
    enabled: !!user && scopedItems.length > 0 && (isIcp || deferredReady),
    staleTime: 5 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  // Fetch recent photos per team (3 thumbnails) + total photo count per team.
  const { data: teamPhotos = snapshot?.teamPhotos ?? {} } = useQuery({
    queryKey: ["team-photos-premium", teamIds],
    queryFn: async () => {
      if (teamIds.length === 0) return {};
      const map: Record<string, { id: string; url: string }[]> = {};

      const { data } = await supabase
        .from("photos")
        .select("id, team_id, file_url, image_url")
        .in("team_id", teamIds)
        .eq("show_in_feed", true)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(teamIds.length * 3);

      if (data) {
        const rawUrls: string[] = [];
        const entries: { teamId: string; id: string; rawUrl: string }[] = [];
        for (const photo of data) {
          if (!photo.team_id) continue;
          const url = photo.file_url || photo.image_url;
          if (!url) continue;
          if (!map[photo.team_id]) map[photo.team_id] = [];
          if (entries.filter((e) => e.teamId === photo.team_id).length >= 3) continue;
          entries.push({ teamId: photo.team_id, id: photo.id, rawUrl: url });
          rawUrls.push(url);
        }

        const signed = await getSignedPhotoUrls(rawUrls);
        for (const entry of entries) {
          const resolved = signed[entry.rawUrl];
          if (!resolved) {
            // Private URL that failed signing — skip rather than expose raw URL.
            if (entry.rawUrl.includes("/storage/v1/object/")) continue;
            map[entry.teamId].push({ id: entry.id, url: entry.rawUrl });
            continue;
          }
          map[entry.teamId].push({ id: entry.id, url: resolved });
        }
      }

      return map;
    },
    // Media bytes stay on Supabase by design; photo thumbnails skip in ICP mode.
    enabled: teamIds.length > 0 && deferredReady && !isIcp,
    staleTime: 5 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  // Count of NEW photos per team (uploaded in the last 7 days) so the card
  // label reflects fresh activity rather than the full gallery size.
  const { data: teamPhotoCounts = {} as Record<string, number> } = useQuery({
    queryKey: ["team-photo-counts-premium-new", teamIds],
    queryFn: async () => {
      if (teamIds.length === 0) return {} as Record<string, number>;
      const counts: Record<string, number> = {};
      const sinceIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data } = await supabase
        .from("photos")
        .select("team_id")
        .in("team_id", teamIds)
        .eq("show_in_feed", true)
        .is("deleted_at", null)
        .gte("created_at", sinceIso)
        .limit(2000);
      if (data) {
        for (const row of data as { team_id: string | null }[]) {
          if (!row.team_id) continue;
          counts[row.team_id] = (counts[row.team_id] || 0) + 1;
        }
      }
      return counts;
    },
    // Media bytes stay on Supabase by design; photo counts skip in ICP mode.
    enabled: teamIds.length > 0 && deferredReady && !isIcp,
    staleTime: 5 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  // Fetch active competition rows per team via security-definer RPC so all
  // team members (not just admins) can see which competitions their team is
  // entered in — RLS on competition_entries would otherwise hide it.
  const { data: competitionRows = snapshot?.competitionRows ?? [], isFetched: competitionsFetched } = useQuery({
    queryKey: ["team-competitions-premium-v3", teamIds, isIcp, user?.id],
    queryFn: async () => {
      if (teamIds.length === 0) return [] as CompetitionRow[];

      if (isIcp) {
        return withFeatureBackend("competitions", {
          // Unreachable: this branch only runs when ICP mode is active.
          supabase: async () => [] as CompetitionRow[],
          icp: async (ctx) => {
            const { listLiveEntriesByTeam, listLiveCompetitions } = await import("@/live/features/competitions");
            const rows: CompetitionRow[] = [];
            const compsByClub = new Map<string, any[]>();
            await Promise.all(
              teamIds.map(async (teamId) => {
                try {
                  const entries = (await (await import("@/live/contentRouting")).readContentInScope(ctx, "competitions", { teamId }, (s) => listLiveEntriesByTeam(s, teamId))) as any[];
                  for (const entry of entries || []) {
                    if (!entry?.competition_id || entry.status !== "active") continue;
                    let comps = compsByClub.get(entry.club_id);
                    if (!comps) {
                      try {
                        comps = (await (await import("@/live/contentRouting")).readContentInScope(ctx, "competitions", { clubId: entry.club_id }, (s) => listLiveCompetitions(s, entry.club_id))) as any[];
                      } catch {
                        comps = [];
                      }
                      compsByClub.set(entry.club_id, comps);
                    }
                    const comp = comps.find((c) => c.id === entry.competition_id);
                    if (!comp) continue;
                    rows.push({
                      team_id: teamId,
                      competition_id: comp.id,
                      competition_name: comp.name,
                      competition_logo_url: null,
                      competition_sport: null,
                    });
                  }
                } catch { /* team not visible */ }
              }),
            );
            return rows;
          },
        }, { shared: "person" }); // each team/club is read from its own group above
      }

      const { data, error } = await supabase.rpc("get_team_competition_names", {
        _team_ids: teamIds,
      });
      if (error) return [] as CompetitionRow[];
      return (data || []) as CompetitionRow[];
    },
    enabled: !!user && teamIds.length > 0 && (isIcp || deferredReady),
    staleTime: 10 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  // Per-team competition name (small inline label on team cards).
  const competitionNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const row of competitionRows) {
      if (row.team_id && row.competition_name && !map[row.team_id]) {
        map[row.team_id] = row.competition_name;
      }
    }
    return map;
  }, [competitionRows]);

  // Unique competition cards: one per competition, with a comma-separated
  // list of the user's teams entered in that competition.
  const competitionItems = useMemo<TeamOrLeague[]>(() => {
    if (competitionRows.length === 0) return [];
    const byComp = new Map<string, { row: CompetitionRow; teamNames: string[] }>();
    const teamNameById = new Map(items.filter(i => i.type === "team").map(i => [i.id, i.name] as const));
    for (const row of competitionRows) {
      if (!row.competition_id) continue;
      const existing = byComp.get(row.competition_id);
      const teamName = teamNameById.get(row.team_id);
      if (existing) {
        if (teamName && !existing.teamNames.includes(teamName)) existing.teamNames.push(teamName);
      } else {
        byComp.set(row.competition_id, { row, teamNames: teamName ? [teamName] : [] });
      }
    }
    return Array.from(byComp.values()).map(({ row, teamNames }) => ({
      id: row.competition_id,
      name: row.competition_name,
      logo_url: row.competition_logo_url,
      club_logo_url: null,
      type: "competition" as const,
      club_name: "",
      sport: row.competition_sport,
      club_id: "",
      canManage: false,
      competitionTeamsLabel: teamNames.join(", "),
      competitionTeamCount: teamNames.length,
    }));
  }, [competitionRows, items]);




  // Messages inbox (notifications.is_read=false) so the team card and inbox
  // never disagree. Shared via useUnreadMessageCounts so the RPC is deduped
  // with MessagesPage + BottomNav.
  const { data: unreadCounts = snapshot?.unreadCounts ?? {}, isFetched: unreadFetched } = useUnreadMessageCounts(user?.id, {
    enabled: teamIds.length > 0,
    placeholderData: (prev) => prev,
    select: (counts) => {
      const map: Record<string, number> = {};
      for (const id of teamIds) {
        const n = counts.teams[id] ?? 0;
        if (n > 0) map[id] = n;
      }
      return map;
    },
  });

  // Fetch members + avatars per team for the social fallback footer state.
  // Deferred until idle so it never delays the first paint.
  const { data: teamMembers = snapshot?.teamMembers ?? {} } = useQuery({
    queryKey: ["team-members-premium", teamIds],
    queryFn: async () => {
      if (teamIds.length === 0) return {};
      const { data: roles } = await supabase
        .from("user_roles")
        .select("team_id, user_id")
        .in("team_id", teamIds);
      if (!roles) return {};

      const byTeam: Record<string, Set<string>> = {};
      for (const r of roles) {
        if (!r.team_id || !r.user_id) continue;
        if (!byTeam[r.team_id]) byTeam[r.team_id] = new Set();
        byTeam[r.team_id].add(r.user_id);
      }

      const allUserIds = Array.from(new Set(roles.map(r => r.user_id).filter(Boolean) as string[]));
      const profileMap = new Map<string, string | null>();
      if (allUserIds.length > 0) {
        const { data: profiles } = await selectCachedProfilesByIds(allUserIds);
        for (const p of profiles || []) profileMap.set(p.id, p.avatar_url);
      }

      // Sign avatar URLs in one batch
      const rawAvatarUrls = new Set<string>();
      for (const url of profileMap.values()) if (url) rawAvatarUrls.add(url);
      const signed = rawAvatarUrls.size > 0
        ? await getSignedPhotoUrls(Array.from(rawAvatarUrls))
        : {};

      const map: Record<string, MemberSummary> = {};
      for (const teamId of teamIds) {
        const userIds = Array.from(byTeam[teamId] || []);
        const avatars: string[] = [];
        for (const uid of userIds) {
          const raw = profileMap.get(uid);
          if (!raw) continue;
          const resolved = signed[raw];
          if (!resolved) {
            // Private avatar URL that couldn't be signed — skip rather than
            // hand the raw private URL to the <img>.
            if (raw.includes("/storage/v1/object/")) continue;
            avatars.push(raw);
          } else {
            avatars.push(resolved);
          }
          if (avatars.length >= 3) break;
        }
        map[teamId] = { count: userIds.length, avatars };
      }
      return map;
    },
    // Member counts/avatars read Supabase profiles + media bytes; skip in ICP mode.
    enabled: teamIds.length > 0 && deferredReady && !isIcp,
    staleTime: 10 * 60 * 1000,
    placeholderData: (prev) => prev,
  });

  // Trust a successfully refetched (possibly empty) list over the localStorage
  // snapshot: only fall back to the snapshot until the first fetch settles.
  // Without this, a genuinely deleted team keeps re-appearing from the
  // last-known-good snapshot forever.
  const [hasSettledFetch, setHasSettledFetch] = useState(false);
  useEffect(() => setHasSettledFetch(false), [user?.id, activeClubFilter]);
  useEffect(() => {
    if (!isIcp && !isLoading && !isFetching && !isError) setHasSettledFetch(true);
  }, [isLoading, isFetching, isError, isIcp]);

  const inventoryReady = isSuccess && leagueInventory.isSuccess;
  const completeFirstLoad = carouselReady(hasSavedCards || (isIcp && hasSettledFetch), isSuccess, [
    scopedItems.length === 0 || eventsFetched,
    teamIds.length === 0 || competitionsFetched,
    teamIds.length === 0 || unreadFetched,
    teamIds.length === 0 || trialsFetched,
  ]);
  // A failed read must end the wait: before, any refused or timed-out ICP
  // read left members (especially those with no teams) on skeletons forever.
  const icpReadsFailed = isIcp && !isFetching && isError;
  // Cards show only team name/club/badges now, so on ICP paint them once the
  // team list itself is in; trial/competition/unread extras fill in after.
  // Waiting for every per-team side read made the slowest one hold the row.
  const showSkeleton = isIcp ? (!initialized || (!completeFirstLoad && !isSuccess && !hasSavedCards && !icpReadsFailed)) : ((!initialized || isLoading || (isFetching && scopedItems.length === 0)) && !snapshot && scopedItems.length === 0);
  const snapshotItems = filterDeletedTeams(
    activeClubFilter
      ? (snapshot?.items ?? []).filter(i => i.club_id === activeClubFilter)
      : (snapshot?.items ?? []),
  );
  const displayItems = isIcp
    ? (inventoryReady ? scopedItems.filter(item => item.type !== 'league' || hasSavedCards || eventsFetched) : [
      ...scopedItems.filter(item => item.type !== 'league' || hasSavedCards || eventsFetched),
      ...snapshotItems.filter(item => !scopedItems.some(fresh => fresh.type === item.type && fresh.id === item.id)
        && (item.type === "team" ? !isSuccess : !leagueInventory.isSuccess)),
    ])
    : scopedItems.length > 0 ? scopedItems : (hasSettledFetch ? [] : snapshotItems);

  useEffect(() => {
    if (isIcp && completeFirstLoad && isSuccess && !isFetching) {
      setHasSettledFetch(true);
      markStage('carousel_loaded');
    }
  }, [isIcp, completeFirstLoad, isSuccess, isFetching]);

  useEffect(() => {
    // These values are initialized on every render, including skeleton/empty
    // returns. The sorted card arrays below are not created on those paths.
    if (!showSkeleton && displayItems.length > 0) markStage("first_team_card");
  });

  // Persist snapshot for instant cold-start on next visit
  useEffect(() => {
    if (!user?.id || isError || (isIcp && (!isSuccess || isFetching || !completeFirstLoad))) return;
    // Do not turn newly arrived, still-enriching leagues into saved complete
    // cards. Preserve only their previous complete snapshot until settled.
    const persistItems = (rows: TeamOrLeague[]) => rows.filter(item => !isIcp || item.type !== 'league' || eventsFetched
      || snapshotItems.some(saved => saved.type === 'league' && saved.id === item.id));
    if (!isIcp && scopedItems.length === 0) return;
    setCachedCarousel<CarouselSnapshot>(user.id, activeClubFilter, {
      items: persistItems(scopedItems).map(item => isIcp && item.type === "team" ? { ...item, isOnTrial: trialFlags[item.id] ?? item.isOnTrial } : item),
      leaguesPending: isIcp && (!leagueInventory.isSuccess || (leagueItemIds.length > 0 && !eventsFetched)),
      nextEvents,
      teamPhotos,
      unreadCounts,
      teamMembers,
      competitionRows,
    });
    // The inventory query always covers every club. Save its canonical key
    // even when a club theme is selected so a remount can hydrate the query,
    // rather than leaving it pending with only a per-club render fallback.
    if (activeClubFilter) setCachedCarousel<CarouselSnapshot>(user.id, null, {
      items: persistItems(items).map(item => isIcp && item.type === "team" ? { ...item, isOnTrial: trialFlags[item.id] ?? item.isOnTrial } : item),
      leaguesPending: isIcp && (!leagueInventory.isSuccess || (leagueItemIds.length > 0 && !eventsFetched)),
      nextEvents, teamPhotos, unreadCounts, teamMembers, competitionRows,
    });
  }, [user?.id, activeClubFilter, items, scopedItems, nextEvents, teamPhotos, unreadCounts, teamMembers, competitionRows, trialFlags, isFetching, isError, isIcp, isSuccess, leagueInventory.isSuccess, completeFirstLoad, eventsFetched]);

  // Section is "ready" only once the primary teams query has actually settled
  // (i.e. not its first load and not a background refetch with no items yet).
  // Snapshot keeps the skeleton hidden for instant paint, but we must NOT
  // signal ready off the snapshot alone — otherwise My Teams reports ready
  // immediately while Next Up is still waiting on its first hero, and they
  // visibly desync on native cold opens.
  const dataSettled = initialized && (scopedItems.length > 0 || (!isLoading && !isFetching) || isError);
  const sectionReady = isIcp ? initialized && (completeFirstLoad || icpReadsFailed) : dataSettled || (!!snapshot && !isLoading);

  useEffect(() => {
    onReadyChange?.(sectionReady);
    // No false-reset on cleanup: it caused needless ready toggles when the
    // effect re-ran, which delayed the unified Home reveal.
  }, [onReadyChange, sectionReady]);

  if (showSkeleton) {
    return <MyTeamsCarouselSkeleton />;
  }


  const showCreateClub = !activeClubFilter;

  // Fall back to the last-known-good snapshot when the fresh query transiently
  // resolves to `[]` — e.g. on app resume after inactivity, when a refetch can
  // race a stale auth token or a momentary RLS hiccup and return zero rows.
  // Without this fallback the carousel vanishes until relaunch. The snapshot
  // write effect already refuses to overwrite the cache with an empty list,
  // so this only ever shows genuinely stale-but-real data during the blip.
  // Snapshot rows are scoped to the same club filter key, but re-filter anyway.
  // Empty state: onboarding with clear paths
  if (displayItems.length === 0) {
    return null;
  }

  const createClubCard = showCreateClub ? (
    <Card
      className="w-[72vw] max-w-[260px] h-[132px] rounded-2xl snap-start cursor-pointer border border-dashed border-primary/30 bg-card/50 hover:border-primary/60 hover:bg-accent/30 transition-all shrink-0"
      onClick={() => navigate("/clubs", { state: { fromCreateClub: true } })}
    >
      <CardContent className="p-4 flex flex-col items-center justify-center gap-2 h-full text-center">
        <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center">
          <Building2 className="h-5 w-5 text-primary" />
        </div>
        <p className="text-sm font-medium">Create a Club</p>
        <p className="text-[11px] text-muted-foreground leading-tight">Start a new organisation</p>
      </CardContent>
    </Card>
  ) : null;

  const renderedCompetitionItems = [
    ...competitionItems,
    ...displayItems.filter((item) =>
      item.type === "competition" && !competitionItems.some((c) => c.id === item.id),
    ),
  ];

  // Re-sort by upcoming activity once nextEvents resolves (without re-fetching)
  const sortedItems = displayItems.filter((item) => item.type !== "competition" && (MINI_LEAGUES_ENABLED || item.type !== "league")).sort((a, b) => {
    if (a.canManage && !b.canManage) return -1;
    if (!a.canManage && b.canManage) return 1;
    const aDate = nextEvents[a.id]?.eventDate;
    const bDate = nextEvents[b.id]?.eventDate;
    if (aDate && !bDate) return -1;
    if (!aDate && bDate) return 1;
    if (aDate && bDate && aDate !== bDate) return aDate < bDate ? -1 : 1;
    if (a.type === "team" && b.type === "league") return -1;
    if (a.type === "league" && b.type === "team") return 1;
    return a.name.localeCompare(b.name);
  });

  const cardCount = renderedCompetitionItems.length + sortedItems.length + (createClubCard ? 1 : 0);
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[17px] font-semibold tracking-tight">
          {renderedCompetitionItems.length > 0 ? "My Teams & Competitions" : "My Teams"}
        </h2>
        {cardCount > 0 && (
          <button
            type="button"
            onClick={() => navigate("/roles")}
            className="flex items-center gap-0.5 text-[13px] font-medium text-muted-foreground hover:text-foreground"
          >
            View all <ChevronRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <div
        className="-mx-4 px-4 overflow-x-auto scrollbar-hide"
        onScroll={(e) => {
          const el = e.currentTarget;
          const first = el.querySelector<HTMLElement>("[data-carousel-track] > *");
          const step = (first?.offsetWidth ?? 260) + 12;
          setActiveCard(Math.round(el.scrollLeft / step));
        }}
      >
        <div data-carousel-track className="flex gap-3 pb-1 snap-x snap-mandatory pr-4">
          {renderedCompetitionItems.map((item) => (
            <TeamCard
              key={`${item.type}-${item.id}`}
              item={item}
              photos={[]}
            />
          ))}
          {sortedItems.map((item) => (
            <TeamCard
              key={`${item.type}-${item.id}`}
              item={isIcp && item.type === "team" ? { ...item, isOnTrial: trialFlags[item.id] ?? item.isOnTrial } : item}
              photos={teamPhotos[item.id] || []}
              photoCount={teamPhotoCounts[item.id]}
              competitionName={competitionNames[item.id]}
            />
          ))}
          {createClubCard}
        </div>
      </div>
      {cardCount > 1 && (
        <div className="flex justify-center gap-1.5" aria-hidden="true">
          {Array.from({ length: cardCount }).map((_, i) => (
            <span
              key={i}
              className={`h-1.5 rounded-full transition-all ${i === Math.min(activeCard, cardCount - 1) ? "w-4 bg-primary" : "w-1.5 bg-muted-foreground/30"}`}
            />
          ))}
        </div>
      )}
    </section>
  );
}
