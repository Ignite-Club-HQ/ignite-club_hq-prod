import { deferInboxWork, type DeferInboxWork } from "./inboxDeferredWork";
import type { QueryClient, QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import { clubAdminInboxQueryKey, fetchClubAdminConversations } from "@/components/chat/ClubAdminInboxList";
import { supabase } from "@/integrations/supabase/client";
import { timeChatOperation } from "@/lib/chatOpenTrace";
import { markStage } from "@/lib/perfStages";
import { getCachedMessagesPageData } from "@/lib/messagesPageCache";
import { getCurrentInternetIdentity } from "@/live/internetIdentityAuth";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { privateClubNameDisplaysEnabled } from "@/live/privateClubNameDisplayMode";
import { capturePrivateProfileSession } from "@/live/privateProfileSession";
import { strictIcpActive } from "@/live/strictIcpTransport";
import {
  fetchChatGroupsWithMessages, fetchDirectMessageConversations, fetchMemberClubsWithMessages, fetchTeamsWithMessages,
} from "./inboxPreviewSources";

const INBOX_FRESH_MS = 30_000;

export function inboxSourceQueries(queryClient: QueryClient, userId: string | undefined, icp: boolean, defer?: DeferInboxWork, clubId?: string | null) {
  const read = <T,>(stage: string, fetch: (account: string) => Promise<T>) => () => {
    if (!userId) throw new Error("Inbox account unavailable");
    return icp ? timeChatOperation(stage, "icp", () => fetch(userId)) : fetch(userId);
  };
  const clubScope = icp && strictIcpActive() && clubId ? clubId : undefined;
  const key = (name: string) => clubScope ? [name, userId, clubScope] as const : [name, userId] as const;
  const dmKey = key("dm-conversations");
  return {
    clubs: {
      queryKey: key("member-clubs-with-messages"),
      staleTime: INBOX_FRESH_MS, retry: 3,
      queryFn: read("inbox_clubs", account => fetchMemberClubsWithMessages(supabase, account, icp, defer, clubScope)),
    },
    teams: {
      queryKey: key("my-teams-with-messages"),
      staleTime: INBOX_FRESH_MS, retry: 3,
      queryFn: read("inbox_teams", account => fetchTeamsWithMessages(supabase, account, icp, defer, clubScope)),
    },
    groups: {
      queryKey: key("my-chat-groups-with-messages"),
      staleTime: INBOX_FRESH_MS, retry: 3,
      queryFn: read("inbox_groups", account => fetchChatGroupsWithMessages(supabase, account, defer, clubScope, icp && defer
        ? () => { void queryClient.invalidateQueries({ queryKey: key("my-chat-groups-with-messages"), exact: true }); }
        : undefined)),
    },
    dms: {
      queryKey: dmKey, staleTime: INBOX_FRESH_MS,
      queryFn: read("inbox_dms", account => fetchDirectMessageConversations({
        client: supabase, userId: account,
        cachedData: icp ? null : getCachedMessagesPageData(account),
        getPreviousConversations: () => queryClient.getQueryData<any[]>(dmKey),
        clubId: clubScope,
      })),
    },
  };
}

export function inboxClubAdminQuery(userId: string | undefined, clubId: string | null, icp: boolean) {
  return {
    queryKey: clubAdminInboxQueryKey(userId, clubId),
    staleTime: INBOX_FRESH_MS,
    meta: { persist: !(icp && privateClubNameDisplaysEnabled()) },
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      if (!userId) throw new Error("Inbox account unavailable");
      const read = () => fetchClubAdminConversations(userId, clubId, signal);
      return icp ? timeChatOperation("inbox_club_admin", "icp", read) : read();
    },
  };
}

export async function prefetchIcpInbox(queryClient: QueryClient, userId: string, clubId: string | null) {
  if (!strictIcpActive() || !isFeatureRoutedToIcp("messaging")) return;
  const sessionActive = capturePrivateProfileSession();
  const identity = await getCurrentInternetIdentity();
  const assertCurrentAccount = () => {
    sessionActive();
    if (identity?.getPrincipal().toText() !== userId || !strictIcpActive() || !isFeatureRoutedToIcp("messaging")) {
      throw new Error("Inbox prefetch account changed");
    }
  };
  assertCurrentAccount();

  const prefetch = <T, K extends QueryKey>(options: {
    queryKey: K;
    queryFn: (context: QueryFunctionContext<K>) => Promise<T>;
    staleTime: number;
    retry?: number;
    meta?: { persist: boolean };
  }) => queryClient.prefetchQuery({
    ...options,
    queryFn: async context => {
      assertCurrentAccount();
      const data = await options.queryFn(context);
      assertCurrentAccount();
      return data;
    },
  });

  const { clubs, teams, groups, dms } = inboxSourceQueries(queryClient, userId, true, (kind, work) => {
    assertCurrentAccount();
    deferInboxWork(userId, kind, () => {
      try { assertCurrentAccount(); } catch { return; }
      work();
    }, clubId);
  }, clubId);
  markStage("inbox_prefetch_start");
  void import("./nativeInboxSnapshotAuthority").then(({ warmNativeInboxRestore }) => {
    assertCurrentAccount();
    return warmNativeInboxRestore(userId, clubId);
  }).catch(() => undefined);
  await Promise.all([
    prefetch(clubs), prefetch(teams), prefetch(groups), prefetch(dms),
    prefetch(inboxClubAdminQuery(userId, clubId, true)),
  ]);
}
