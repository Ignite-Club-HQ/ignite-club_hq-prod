import { useQuery } from "@tanstack/react-query";
import { readHomeBanner } from "./homeBannerRepository";

export const homeBannerKey = (userId: string | undefined, clubId: string | null) => ["club-home-banner", userId, clubId] as const;

export function useHomeBanner(userId: string | undefined, clubId: string | null) {
  return useQuery({
    queryKey: homeBannerKey(userId, clubId),
    enabled: !!userId && !!clubId,
    queryFn: () => {
      if (!clubId) throw new Error("Choose a club first.");
      return readHomeBanner(clubId);
    },
    staleTime: 60_000,
    refetchOnMount: "always",
    retry: 1,
  });
}