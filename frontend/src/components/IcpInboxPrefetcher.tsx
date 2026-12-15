import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { useOptionalAuth } from "@/hooks/useAuth";
import { useClubTheme } from "@/hooks/useClubTheme";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { onPrivateProfileSessionRetired } from "@/live/privateProfileSession";
import { strictIcpActive } from "@/live/strictIcpTransport";

export function IcpInboxPrefetcher() {
  const auth = useOptionalAuth();
  const account = auth?.user?.id;
  const { isOnline } = useOnlineStatus();
  const { pathname } = useLocation();
  const { activeClubFilter, isThemeReady } = useClubTheme();
  const queryClient = useQueryClient();
  const ready = !!account && auth?.initialized && isOnline &&
    (pathname === "/" || pathname === "/messages") &&
    strictIcpActive() && isFeatureRoutedToIcp("messaging");

  const started = useRef<{ account: string; personal: boolean; scope?: string | null }>();
  useEffect(() => onPrivateProfileSessionRetired(() => { started.current = undefined; }), []);
  useEffect(() => {
    if (!account) {
      started.current = undefined;
      return;
    }
    if (!ready) return;
    if (started.current?.account !== account) started.current = { account, personal: false };
    const session = started.current;
    let filter: string | null = null;
    try { filter = sessionStorage.getItem("messages.localClubFilter"); } catch { /* optional filter */ }
    const clubId = activeClubFilter || (filter === "all" ? null : filter);
    const scopeKnown = !!activeClubFilter || isThemeReady;
    if (scopeKnown ? session.scope === clubId : session.personal) return;
    let retired = false;
    void import("@/features/messaging/inbox/inboxSourceQueries").then(({ prefetchIcpInbox }) => {
      if (retired || started.current !== session) return;
      session.personal = true;
      if (scopeKnown) session.scope = clubId;
      void prefetchIcpInbox(queryClient, account, scopeKnown ? { clubId } : "personal").catch(() => undefined);
    }).catch(() => undefined);
    return () => { retired = true; };
  }, [account, activeClubFilter, isThemeReady, queryClient, ready]);
  return null;
}
