import { useEffect } from "react";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { withFeatureBackend } from "@/live/featureRouter";
import { withReadDeadline } from "@/live/readDeadline";

/** Warm authorized rosters and shared club names without delaying Home. */
export function useHomeClubMembers(accountId: string | undefined, clubIds: string[] | undefined, activeClubId: string | null) {
  const clubsKey = JSON.stringify([...new Set(clubIds?.filter(Boolean) ?? [])].sort());
  useEffect(() => {
    if (!accountId || !isFeatureRoutedToIcp("membership")) return;
    const ids: string[] = JSON.parse(clubsKey);
    if (activeClubId && !ids.includes(activeClubId)) ids.unshift(activeClubId);
    else if (activeClubId) ids.sort((a, b) => Number(b === activeClubId) - Number(a === activeClubId));
    if (!ids.length) return;
    let retired = false;
    const controller = new AbortController();
    let running = false;
    const warm = async () => {
      if (retired || running || !isFeatureRoutedToIcp("membership")) return;
      running = true;
      try {
        const { fetchLiveMessagingCandidates } = await import("@/live/messagingCandidates");
        let next = 0;
        const worker = async () => {
          while (!retired && next < ids.length) {
            const clubId = ids[next++];
            try {
              await withReadDeadline(withFeatureBackend("membership", {
                supabase: async () => [],
                icp: async ctx => {
                  if (retired) return [];
                  const candidates = await fetchLiveMessagingCandidates(ctx, [clubId]);
                  // Independent from Home paint/roster deadlines. Retirement
                  // prevents a late unlock from displaying or caching names.
                  if (!retired && isFeatureRoutedToIcp('membership')) {
                    void import('@/live/clubScopedNames').then(({ unlockClubScopedNames }) =>
                      unlockClubScopedNames(ctx, clubId, candidates.map(person => person.id), controller.signal),
                    ).catch(error => console.warn('Member name warm-up unavailable', error));
                  }
                  return candidates;
                },
              }, { clubId }), "Club member warm-up", 20_000);
            } catch { /* Failed warms never become an empty roster; pickers can retry. */ }
          }
        };
        await Promise.all([worker(), worker()]);
      } finally { running = false; }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void warm(); };
    void warm();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      retired = true;
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [accountId, clubsKey, activeClubId]);
}