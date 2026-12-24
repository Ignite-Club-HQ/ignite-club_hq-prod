import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { useOptionalAuth } from "@/hooks/useAuth";
import { useClubTheme } from "@/hooks/useClubTheme";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { onPrivateProfileSessionRetired } from "@/live/privateProfileSession";
import { strictIcpActive } from "@/live/strictIcpTransport";

let inboxModule: Promise<typeof import("@/features/messaging/inbox/inboxSourceQueries")> | undefined;
function loadInboxQueries() {
  inboxModule ??= import("@/features/messaging/inbox/inboxSourceQueries").catch(error => {
    inboxModule = undefined;
    throw error;
  });
  return inboxModule;
}

export function IcpInboxPrefetcher() {
  const auth = useOptionalAuth();
  const account = auth?.user?.id;
  const { isOnline } = useOnlineStatus();
  const { pathname } = useLocation();
  const { activeClubFilter, isIcpClubScopeReady } = useClubTheme();
  const queryClient = useQueryClient();
  const canWarm = isOnline && (["/", "/messages", "/events", "/schedule", "/media"].includes(pathname)) &&
    strictIcpActive() && isFeatureRoutedToIcp("messaging");
  const ready = canWarm && !!account && isIcpClubScopeReady && auth?.sessionRestoration === "authenticated";
  const restoring = canWarm && auth?.sessionRestoration === "restoring";

  const started = useRef<{ account: string; scope?: string | null; dmWarmStarted?: boolean }>();
  useEffect(() => onPrivateProfileSessionRetired(() => { started.current = undefined; }), []);
  useEffect(() => {
    // Parse the inbox code while the device restores its delegation.
    // The authenticated effect below owns all private requests.
    if (restoring) void loadInboxQueries().catch(() => undefined);
  }, [restoring]);
  useEffect(() => {
    if (!account) {
      started.current = undefined;
      return;
    }
    if (!ready) return;
    if (started.current?.account !== account) started.current = { account };
    const session = started.current;
    if (!session.dmWarmStarted) {
      session.dmWarmStarted = true;
      void import("@/live/privateChat/automaticSetup").then(({ warmEncryptedDmSignIn }) => {
        if (started.current === session) return warmEncryptedDmSignIn(account);
      }).catch(() => { session.dmWarmStarted = false; });
    }
    let filter: string | null = null;
    try { filter = sessionStorage.getItem("messages.localClubFilter"); } catch { /* optional filter */ }
    const clubId = activeClubFilter || (filter === "all" ? null : filter);
    // Scope comes from the current selection, independent of branding and
    // profile hydration. If a club is selected later, it has its own query keys.
    if (session.scope === clubId) return;
    let retired = false;
    void loadInboxQueries().then(({ prefetchIcpInbox }) => {
      if (retired || started.current !== session) return;
      session.scope = clubId;
      void prefetchIcpInbox(queryClient, account, clubId).catch(() => undefined);
    }).catch(() => undefined);
    return () => { retired = true; };
  }, [account, activeClubFilter, queryClient, ready]);
  return null;
}
