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

  const started = useRef<{ account: string; main: boolean; admin: boolean }>();
  useEffect(() => onPrivateProfileSessionRetired(() => { started.current = undefined; }), []);
  useEffect(() => {
    if (!account) {
      started.current = undefined;
      return;
    }
    if (!ready) return;
    if (started.current?.account !== account) started.current = { account, main: false, admin: false };
    const session = started.current;
    if (session.main && (session.admin || !isThemeReady)) return;
    let retired = false;
    void import("@/features/messaging/inbox/inboxSourceQueries").then(({ prefetchIcpInbox }) => {
      if (retired || started.current !== session) return;
      if (!session.main) {
        session.main = true;
        void prefetchIcpInbox(queryClient, account, "main").catch(() => undefined);
      }
      // The first four sources are account-wide. Wait for the theme's club
      // filter before starting the only query whose key depends on it.
      if (isThemeReady && !session.admin) {
        session.admin = true;
        let filter: string | null = null;
        try { filter = sessionStorage.getItem("messages.localClubFilter"); } catch { /* optional filter */ }
        const clubId = activeClubFilter || (filter === "all" ? null : filter);
        void prefetchIcpInbox(queryClient, account, { clubId }).catch(() => undefined);
      }
    }).catch(() => undefined);
    return () => { retired = true; };
  }, [account, activeClubFilter, isThemeReady, queryClient, ready]);
  return null;
}
