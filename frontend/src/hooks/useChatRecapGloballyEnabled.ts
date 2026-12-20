import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { appSettingSourceKey } from "@/live/appSettingSource";

const QUERY_KEY = ["app-setting", "chat_recap_enabled"] as const;

/** Email-account rollout setting. ICP recaps are paused in the canister and UI. */
export function useChatRecapGloballyEnabled(): boolean {
  const queryClient = useQueryClient();
  const source = appSettingSourceKey();
  const isIcp = resolveAuthBackend() === "icp";

  const { data } = useQuery({
    queryKey: [...QUERY_KEY, source],
    enabled: !isIcp,
    queryFn: async () => {
      if (resolveAuthBackend() === "icp") return false;
      const { data: row } = await supabase
        .from("app_settings")
        .select("value")
        .eq("key", "chat_recap_enabled")
        .maybeSingle();
      return row?.value !== false && row?.value !== "false";
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
    retry: 1,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (isIcp) return;
    // Unique channel name per hook instance: multiple components mount this
    // hook, and reusing one channel name makes the second `.on()` land after
    // the shared channel already subscribed, which throws.
    const channel = supabase
      .channel(`app-settings-chat-recap-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "app_settings",
          filter: "key=eq.chat_recap_enabled",
        },
        () => {
          queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        },
      )
      .subscribe();

    return () => {
      try {
        supabase.removeChannel(channel);
      } catch {
        /* ignore */
      }
    };
  }, [isIcp, queryClient, source]);

  return !isIcp && data !== false;
}
