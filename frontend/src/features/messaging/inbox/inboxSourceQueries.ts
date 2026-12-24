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
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from "@/live/privateProfileSession";
import { strictIcpActive } from "@/live/strictIcpTransport";
import {
  fetchChatGroupsWithMessages, fetchDirectMessageConversations, fetchMemberClubsWithMessages, fetchTeamsWithMessages,
} from "./inboxPreviewSources";

const INBOX_FRESH_MS = 30_000;

type PartialSources = {
  clubs?: Awaited<ReturnType<typeof fetchMemberClubsWithMessages>>;
  teams?: Awaited<ReturnType<typeof fetchTeamsWithMessages>>;
  groups?: Awaited<ReturnType<typeof fetchChatGroupsWithMessages>>;
  dms?: Awaited<ReturnType<typeof fetchDirectMessageConversations>>;
  admin?: Awaited<ReturnType<typeof fetchClubAdminConversations>>;
};

const PARTIAL_KEY = ["icp-inbox-directory"] as const;
export const inboxPartialQuery = (account?: string, club?: string | null) => ({
  queryKey: [...PARTIAL_KEY, account, club ?? null] as const,
  queryFn: async (): Promise<PartialSources> => ({}),
  enabled: false,
  staleTime: Infinity,
  gcTime: 60_000,
  meta: { persist: false },
});

const registeredClients = new WeakSet<QueryClient>();
function partialPublisher<K extends keyof PartialSources>(client: QueryClient, account: string, club: string | null | undefined, source: K, signal: AbortSignal) {
  const key = inboxPartialQuery(account, club).queryKey;
  client.setQueryDefaults(PARTIAL_KEY, { meta: { persist: false }, gcTime: 60_000 });
  if (!registeredClients.has(client)) {
    registeredClients.add(client);
    onPrivateProfileSessionRetired(() => client.removeQueries({ queryKey: PARTIAL_KEY }));
  }
  const current = capturePrivateProfileSession();
  client.setQueryData<PartialSources>(key, old => old ? { ...old, [source]: undefined } : undefined);
  return (data: NonNullable<PartialSources[K]>) => {
    try {
      current();
      if (signal.aborted || !strictIcpActive() || !isFeatureRoutedToIcp("messaging")) return;
      client.setQueryData<PartialSources>(key, old => ({ ...old, [source]: data }));
    } catch { /* Never publish a directory from a retired session. */ }
  };
}


export function inboxSourceQueries(queryClient: QueryClient, userId: string | undefined, icp: boolean, defer?: DeferInboxWork, clubId?: string | null) {
  const clubScope = icp && strictIcpActive() && clubId ? clubId : undefined;
  const read = <T, K extends keyof PartialSources>(stage: string, fetch: (account: string, publish?: (data: NonNullable<PartialSources[K]>) => void) => Promise<T>, source?: K) =>
    async (context: { signal: AbortSignal }) => {
      if (!userId) throw new Error("Inbox account unavailable");
      if (!icp) return fetch(userId);
      return timeChatOperation(stage, "icp", async () => {
        if (!strictIcpActive() || !source) return fetch(userId);
        const active = capturePrivateProfileSession();
        const publish = partialPublisher(queryClient, userId, clubScope, source, context.signal);
        const identity = await getCurrentInternetIdentity();
        active();
        context.signal.throwIfAborted();
        if (identity?.getPrincipal().toText() !== userId) throw new Error("Inbox account changed");
        const result = await fetch(userId, publish);
        active();
        context.signal.throwIfAborted();
        return result;
      });
    };
  const key = (name: string) => clubScope ? [name, userId, clubScope] as const : [name, userId] as const;
  const dmKey = key("dm-conversations");
  return {
    clubs: {
      queryKey: key("member-clubs-with-messages"),
      staleTime: INBOX_FRESH_MS, retry: 3,
      queryFn: read("inbox_clubs", (account, publish) => fetchMemberClubsWithMessages(supabase, account, icp, defer, clubScope, publish), "clubs"),
    },
    teams: {
      queryKey: key("my-teams-with-messages"),
      staleTime: INBOX_FRESH_MS, retry: 3,
      queryFn: read("inbox_teams", (account, publish) => fetchTeamsWithMessages(supabase, account, icp, defer, clubScope, publish), "teams"),
    },
    groups: {
      queryKey: key("my-chat-groups-with-messages"),
      staleTime: INBOX_FRESH_MS, retry: 3,
      queryFn: read("inbox_groups", (account, publish) => fetchChatGroupsWithMessages(supabase, account, defer, clubScope, icp && defer
        ? () => { void queryClient.invalidateQueries({ queryKey: key("my-chat-groups-with-messages"), exact: true }); }
        : undefined, publish), "groups"),
    },
    dms: {
      queryKey: dmKey, staleTime: INBOX_FRESH_MS,
      queryFn: read("inbox_dms", (account, publish) => fetchDirectMessageConversations({
        client: supabase, userId: account,
        cachedData: icp ? null : getCachedMessagesPageData(account),
        getPreviousConversations: () => queryClient.getQueryData<any[]>(dmKey),
        clubId: clubScope,
        onDirectory: publish,
      }), "dms"),
    },
  };
}

export function inboxClubAdminQuery(userId: string | undefined, clubId: string | null, icp: boolean, client?: QueryClient) {
  return {
    queryKey: clubAdminInboxQueryKey(userId, clubId),
    staleTime: INBOX_FRESH_MS,
    meta: { persist: !(icp && privateClubNameDisplaysEnabled()) },
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      if (!userId) throw new Error("Inbox account unavailable");
      const publish = icp && client && strictIcpActive() ? partialPublisher(client, userId, clubId, "admin", signal) : undefined;
      const read = () => publish ? fetchClubAdminConversations(userId, clubId, signal, publish) : fetchClubAdminConversations(userId, clubId, signal);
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
    prefetch(inboxClubAdminQuery(userId, clubId, true, queryClient)),
  ]);
}
