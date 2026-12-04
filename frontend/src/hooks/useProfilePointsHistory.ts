import { useMemo } from "react";
import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { readHomeRewardsWithDeadline } from "@/features/home/homeRewardQuery";

const PAGE_SIZE = 100;
type ActivityEntry = {
  id: string;
  amount: number;
  balance_after: number;
  source_type: string;
  source_id: string | null;
  description: string | null;
  created_at: string;
  club_id: string | null;
  clubs: { name: string } | null;
};
type Cursor = { emailOffset: number } | { icpOffsets: Record<string, number> } | null;

type ActivityPage = { items: ActivityEntry[]; next: Cursor; partialFailure?: boolean };

export function useProfilePointsHistory(userId: string | undefined, clubFilter: string | null) {
  const queryKey = ["points-history", userId, resolveAuthBackend(), clubFilter] as const;
  const result = useInfiniteQuery<ActivityPage, Error, InfiniteData<ActivityPage, Cursor>, typeof queryKey, Cursor>({
    queryKey,
    enabled: !!userId, staleTime: 2 * 60 * 1000, retry: false,
    initialPageParam: null as Cursor,
    getNextPageParam: (page) => page.next ?? undefined,
    queryFn: ({ pageParam }) => withFeatureBackend<ActivityPage>("points", {
      icp: async (ctx) => {
        if (!userId) return { items: [], next: null as Cursor };
        const { liveMyPointsHistoryPage } = await import("@/lib/icpRewardsReads");
        const page = await liveMyPointsHistoryPage(ctx, userId, clubFilter,
          pageParam && "icpOffsets" in pageParam ? pageParam.icpOffsets : null, PAGE_SIZE);
        return { items: page.items, partialFailure: page.partialFailure, next: (page.next ? { icpOffsets: page.next } : null) as Cursor };
      },
      supabase: () => readHomeRewardsWithDeadline(async () => {
        if (!userId) return { items: [], next: null as Cursor };
        const offset = pageParam && "emailOffset" in pageParam ? pageParam.emailOffset : 0;
        let query = supabase.from("points_history")
          .select("id, amount, balance_after, source_type, source_id, description, created_at, club_id, clubs:club_id (name)")
          .eq("user_id", userId).order("created_at", { ascending: false }).order("id", { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);
        if (clubFilter) query = query.eq("club_id", clubFilter);
        const { data, error } = await query;
        if (error) throw error;
        const items = data ?? [];
        return { items, next: (items.length === PAGE_SIZE ? { emailOffset: offset + PAGE_SIZE } : null) as Cursor };
      }),
    }, { shared: "person" }),
  });
  const data = useMemo(() => result.data && [...new Map(
    result.data.pages.flatMap((page) => page.items).map((entry) => [entry.id, entry]),
  ).values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)), [result.data]);
  return { ...result, data, partialFailure: result.data?.pages.some((page) => page.partialFailure) ?? false };
}
