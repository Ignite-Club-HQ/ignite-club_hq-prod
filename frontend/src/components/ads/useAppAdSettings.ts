import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveAdSetting } from "@/live/features/insights";
import type { CarouselAdLocation } from "@/lib/adAnalyticsPlacements";

export function useAppAdSettings(location: CarouselAdLocation, enabled: boolean) {
  return useQuery({
    queryKey: ["app-ad-settings", location],
    enabled,
    queryFn: (): Promise<{ is_enabled: boolean; override_sponsors: boolean; show_only_when_no_sponsors: boolean } | null> =>
      withFeatureBackend("analytics", {
        supabase: async () => {
          const { data, error } = await supabase.from("app_ad_settings")
            .select("is_enabled, override_sponsors, show_only_when_no_sponsors")
            .eq("location", location).maybeSingle();
          if (error) throw error;
          return data;
        },
        icp: async ctx => await getLiveAdSetting(ctx, location),
      }, { shared: "app" }),
  });
}
