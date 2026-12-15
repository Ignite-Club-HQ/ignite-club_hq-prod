import { useEffect } from "react";
import { writeBoundedReadCache } from "@/lib/deviceCacheBudget";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { homeBannerImage } from "./homeBannerPolicy";
import { useQuery } from "@tanstack/react-query";
import { readHomeBanner } from "./homeBannerRepository";

export const homeBannerKey = (userId: string | undefined, clubId: string | null) => ["club-home-banner", resolveAuthBackend(), userId, clubId] as const;

export function useHomeBanner(userId: string | undefined, clubId: string | null) {
  const queryKey = homeBannerKey(userId, clubId);
  const storageKey = userId && clubId ? `ignite_home_banner_v1_${JSON.stringify(queryKey)}` : null;
  const query = useQuery({
    queryKey,
    placeholderData: () => {
      if (!storageKey) return undefined;
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
        const age = Date.now() - saved?.timestamp;
        if (age >= 0 && age < 3_600_000 && typeof saved.imageUrl === "string") {
          const settings = { enabled: true, imageUrl: saved.imageUrl };
          if (homeBannerImage(clubId, settings)) return settings;
        }
      } catch { /* Storage is optional. */ }
      return undefined;
    },
    enabled: !!userId && !!clubId,
    queryFn: () => {
      if (!clubId) throw new Error("Choose a club first.");
      return readHomeBanner(clubId);
    },
    staleTime: 60_000,
    refetchOnMount: "always",
    retry: 1,
  });
  useEffect(() => {
    if (!storageKey || query.isPlaceholderData || (!query.data && !query.isError)) return;
    try {
      const image = !query.isError && homeBannerImage(clubId, query.data);
      if (image && image.length <= 2048) {
        const url = new URL(image);
        if (!url.search && !url.hash && !url.username && !url.password) {
          writeBoundedReadCache(storageKey, JSON.stringify({ timestamp: Date.now(), imageUrl: image }));
          return;
        }
      }
      localStorage.removeItem(storageKey);
    } catch { /* Storage is optional. */ }
  }, [storageKey, clubId, query.data, query.dataUpdatedAt, query.isError, query.isPlaceholderData]);
  return query;
}