import { useCommercialPrivacy } from "./AdMobPrivacy";
import { useEffect, useLayoutEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useKeptPageActive } from "@/components/layout/KeptPageActivity";
import { resolveAuthBackend } from "@/live/authBackendMode";

const REFRESH_MS = 30_000;
const MAX_FREE_AGE_MS = 2 * REFRESH_MS;

export function useAdPlacementAccess(
  account: string | undefined,
  clubId: string | null = null,
  teamId: string | null = null,
  enabled = true,
) {
  const active = useKeptPageActive() !== false && enabled && !!account;
  const queryKey = ["ad-placement-access", account, clubId, teamId, resolveAuthBackend()] as const;
  const query = useQuery({
    queryKey,
    enabled: active,
    retry: false,
    staleTime: REFRESH_MS,
    refetchInterval: query => query.state.data === "free" ? REFRESH_MS : false,
    queryFn: async () => {
      const { readAdPlacementAccess } = await import("@/lib/adMobFreeClub");
      return readAdPlacementAccess(account!, clubId, teamId);
    },
  });
  const [expiredRead, setExpiredRead] = useState(0);
  const expiresAt = query.dataUpdatedAt + MAX_FREE_AGE_MS;
  useEffect(() => {
    if (!active || query.data !== "free") return;
    const delay = expiresAt - Date.now();
    if (delay <= 0) return;
    const timer = window.setTimeout(() => setExpiredRead(query.dataUpdatedAt), delay);
    return () => window.clearTimeout(timer);
  }, [active, query.data, query.dataUpdatedAt, expiresAt]);

  const privacy = useCommercialPrivacy();
  const free = active && query.isSuccess && query.data === "free"
    && expiresAt > Date.now() && expiredRead !== query.dataUpdatedAt;
  const watchFree = privacy?.account === account ? privacy?.watchFree : undefined;
  useLayoutEffect(() => {
    if (free && watchFree) return watchFree();
  }, [free, watchFree]);

  if (!active || !query.isSuccess) return undefined;
  if (query.data === "free" && (expiresAt <= Date.now() || expiredRead === query.dataUpdatedAt)) return undefined;
  if (query.data === "free" && (!privacy?.commercial || privacy.account !== account)) return "blocked";
  return query.data;
}
