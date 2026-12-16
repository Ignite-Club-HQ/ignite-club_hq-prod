import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Shield, ChevronRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { formatTimeShort } from "@/lib/formatTimeShort";
import { fetchProfilesWithCache } from "@/lib/profileCache";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveMyRoleGrants } from "@/live/features/membership";
import { deriveLiveMemberships } from "@/live/features/homeFeed";
import { getLiveClubProfile } from "@/live/features/club";
import { listLiveClubAdminThreads, readLiveInboxMessagePreviews } from "@/live/features/messaging";
import { privateClubNameDisplaysEnabled } from "@/live/privateClubNameDisplayMode";
import { readRelationshipProfiles } from "@/live/relationshipProfileRead";
import { capturePrivateProfileSession, PRIVATE_PROFILE_DISPLAY_LIFETIME_MS } from "@/live/privateProfileSession";
import { beginClubAdminInboxProfileHandoff } from "@/live/clubAdminInboxProfileHandoff";

interface ClubAdminInboxListProps {
  /** Optional: limit to a single active club. */
  clubFilter?: string | null;
  /** Render a "Admin Groups" section header above the list (only when non-empty). */
  withSectionHeader?: boolean;
  conversations?: ClubAdminConversationRow[];
}

export interface ClubAdminConversationRow {
  id: string;
  club_id: string;
  member_user_id: string;
  updated_at: string;
  club_name: string;
  club_logo: string | null;
  member_name: string;
  member_avatar: string | null;
  last_text: string | null;
  last_image: string | null;
  last_created_at: string | null;
  last_author_id: string | null;
  last_author_name?: string | null;
}

export const clubAdminInboxQueryKey = (userId?: string | null, clubFilter?: string | null) => [
  "club-admin-inbox",
  userId,
  clubFilter ?? null,
] as const;

export async function fetchClubAdminConversations(userId: string, clubFilter?: string | null, signal?: AbortSignal, onDirectory?: (rows: ClubAdminConversationRow[]) => void): Promise<ClubAdminConversationRow[]> {
  // ICP mode: grants, threads, and previews all come from the canisters.
  if (isFeatureRoutedToIcp("messaging")) {
    return fetchLiveClubAdminConversations(userId, clubFilter, signal, onDirectory);
  }
  // Clubs where this user is a club_admin
  const { data: adminRoles } = await supabase
    .from("user_roles")
    .select("club_id")
    .eq("user_id", userId)
    .eq("role", "club_admin");

  const adminClubIds = [
    ...new Set((adminRoles || []).map((r) => r.club_id).filter(Boolean) as string[]),
  ];
  const filtered = clubFilter ? adminClubIds.filter((id) => id === clubFilter) : adminClubIds;
  const selectThreads = () => supabase
    .from("club_admin_conversations")
    .select("id, club_id, member_user_id, updated_at");
  const own = selectThreads().eq("member_user_id", userId);
  const [ownResult, adminResult] = await Promise.all([
    clubFilter ? own.eq("club_id", clubFilter) : own,
    filtered.length ? selectThreads().in("club_id", filtered) : null,
  ]);
  if (ownResult.error) throw ownResult.error;
  if (adminResult?.error) throw adminResult.error;
  const convs = [...new Map([...(ownResult.data ?? []), ...(adminResult?.data ?? [])].map(row => [row.id, row])).values()];

  if (!convs.length) return [];

  const clubIds = [...new Set(convs.map((c) => c.club_id))];
  const memberIds = [...new Set(convs.map((c) => c.member_user_id))];
  const convIds = convs.map((c) => c.id);

  const sb = supabase as any;
  const [clubsRes, profilesMap, msgsRes] = await Promise.all([
    sb.from("clubs").select("id, name, logo_url").in("id", clubIds),
    fetchProfilesWithCache(memberIds),
    sb
      .from("club_admin_messages")
      .select("conversation_id, author_id, text, image_url, created_at")
      .in("conversation_id", convIds)
      .is("deleted_at", null)
      .order("created_at", { ascending: false }),
  ]);

  const clubMap = new Map((clubsRes.data || []).map((c: any) => [c.id, c]));
  const latestByConv = new Map<string, any>();
  for (const m of msgsRes.data || []) {
    if (!latestByConv.has(m.conversation_id)) {
      latestByConv.set(m.conversation_id, m);
    }
  }

  const rows = convs.flatMap((c) => {
    const last = latestByConv.get(c.id);
    // Hide empty conversations — only show threads where a member has actually messaged
    if (!last) return [];
    const club = clubMap.get(c.club_id) as any;
    const profile = profilesMap.get(c.member_user_id) as any;
    return [{
      id: c.id,
      club_id: c.club_id,
      member_user_id: c.member_user_id,
      updated_at: c.updated_at,
      club_name: club?.name || "Club",
      club_logo: club?.logo_url || null,
      member_name: profile?.display_name || "Member",
      member_avatar: profile?.avatar_url || null,
      last_text: last?.text ?? null,
      last_image: last?.image_url ?? null,
      last_created_at: last?.created_at ?? c.updated_at,
      last_author_id: last?.author_id ?? null,
    }];
  });

  // Sort by most recent message activity (admin replies bump the thread to top)
  rows.sort((a, b) => {
    const ta = new Date(a.last_created_at || a.updated_at).getTime();
    const tb = new Date(b.last_created_at || b.updated_at).getTime();
    return tb - ta;
  });
  return rows;
}

/**
 * Use current club membership to locate authorized admin threads and their
 * previews. Deleted/inactive clubs and empty threads are omitted.
 */
async function fetchLiveClubAdminConversations(userId: string, clubFilter?: string | null, signal?: AbortSignal, onDirectory?: (rows: ClubAdminConversationRow[]) => void): Promise<ClubAdminConversationRow[]> {
  const sessionActive = capturePrivateProfileSession();
  const publishHeaderProfile = beginClubAdminInboxProfileHandoff(userId);
  const partialRows = new Map<string, ClubAdminConversationRow>();
  return withFeatureBackend("messaging", {
    supabase: async () => {
      throw new Error("unreachable: messaging routed to ICP");
    },
    icp: async (ctx) => {
      if (ctx.identity.getPrincipal().toText() !== userId) throw new Error("Club admin inbox account changed");
      const grants = await getLiveMyRoleGrants(ctx);
      const { clubIds: memberships } = deriveLiveMemberships(grants);
      const clubIds = clubFilter ? memberships.filter((id) => id === clubFilter) : memberships;
      if (clubIds.length === 0) return [];

      const privateNames = privateClubNameDisplaysEnabled(ctx.target);
      const readClub = async (clubId: string) => {
        // The club card and thread directory check their own scope. Each club
        // can start previews and names while the other clubs are loading.
        const clubProfile = getLiveClubProfile(ctx, clubId).catch(() => null);
        const directory = await listLiveClubAdminThreads(ctx, clubId).catch(() => []);
        if (!directory.length) return [];
        const [previews, profile] = await Promise.all([
          readLiveInboxMessagePreviews(ctx, directory.map(thread => thread.id), { openFromMemory: true }),
          clubProfile,
        ]);
        const club = profile?.[0];
        if (!club || club.is_active === false || club.deleted_at_ms?.length) return [];
        sessionActive();
        signal?.throwIfAborted();
        const threads = directory.flatMap(thread => {
          const last = previews.get(thread.id)?.message;
          return last ? [{ ...thread, last }] : [];
        });
        if (!threads.length) return [];

        type Profile = { id: string; display_name: string | null; avatar_url: string | null; expiresAt: number };
        const clubProfiles = new Map<string, Profile>();
        let legacyProfiles: Awaited<ReturnType<typeof fetchProfilesWithCache>> | undefined;
        const buildRows = (publishNames: boolean) => threads.map((t): ClubAdminConversationRow => {
          const privateProfile = clubProfiles.get(t.member);
          if (publishNames && privateNames) publishHeaderProfile(t.id, clubId,
            privateProfile ?? { id: t.member, display_name: null, avatar_url: null }, privateProfile?.expiresAt ?? 0);
          const profile = privateNames ? privateProfile : legacyProfiles?.get(t.member);
          const attachment = t.last.attachment?.[0];
          const timestamp = new Date(Number(t.last.created_at_ms));
          const createdAt = Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
          const senderId = t.last.sender.toText();
          return {
            id: t.id,
            club_id: clubId,
            member_user_id: t.member,
            updated_at: createdAt ?? "",
            club_name: club.name ?? "Club",
            club_logo: club.logo_url?.[0] ?? null,
            member_name: profile?.display_name || "Member",
            member_avatar: profile?.avatar_url || null,
            last_text: t.last.body ?? null,
            last_image: attachment?.kind === "image" ? (attachment.url?.[0] ?? attachment.ref_id ?? null) : null,
            last_created_at: createdAt,
            last_author_id: senderId,
            ...(privateNames ? { last_author_name: clubProfiles.get(senderId)?.display_name ?? null } : {}),
          };
        });
        // Only publish threads returned by the authorised club directory with
        // a confirmed message. Relationship names can resolve afterwards.
        if (onDirectory) {
          for (const row of buildRows(false)) partialRows.set(row.id, row);
          onDirectory([...partialRows.values()]);
        }
        legacyProfiles = privateNames ? undefined : await fetchProfilesWithCache(threads.map(t => t.member));
        if (privateNames) {
          const ids = [...new Set(threads.flatMap(thread => [thread.member, thread.last.sender.toText()]))]
            .filter(id => id !== userId);
          for (let i = 0; i < ids.length; i += 25) {
            sessionActive();
            signal?.throwIfAborted();
            const chunk = ids.slice(i, i + 25);
            const profiles = await readRelationshipProfiles(ctx, chunk, { kind: "club", resource: clubId }, signal)
              .catch(() => []);
            const expiresAt = Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS;
            for (const person of profiles) {
              if (chunk.includes(person.account_id)) clubProfiles.set(person.account_id, {
                id: person.account_id, display_name: person.display_name, avatar_url: person.avatar_ref[0] ?? null, expiresAt,
              });
            }
          }
        }
        sessionActive();
        signal?.throwIfAborted();
        return buildRows(true);
      };
      const rows = (await Promise.all(clubIds.map(readClub))).flat();
      sessionActive();
      signal?.throwIfAborted();

      // Most recent activity first (admin replies bump the thread to top).
      rows.sort((a, b) => (b.last_created_at ?? "").localeCompare(a.last_created_at ?? ""));
      return rows;
    },
  }, clubFilter ? { clubId: clubFilter } : { everyGroup: true, merge: (parts: ClubAdminConversationRow[][]) => parts.flat() });
}

/**
 * Displays sent Contact Club Admin threads and threads received as a club admin.
 */
export default function ClubAdminInboxList({ clubFilter, withSectionHeader = false, conversations: providedConversations }: ClubAdminInboxListProps) {
  const { user } = useAuth();
  const navigate = useNavigate();

  const { data: fetchedConversations } = useQuery({
    queryKey: clubAdminInboxQueryKey(user?.id, clubFilter),
    enabled: !!user && !providedConversations,
    staleTime: 30 * 1000,
    refetchInterval: 30 * 1000,
    refetchOnMount: "always",
    meta: { persist: !(isFeatureRoutedToIcp("messaging") && privateClubNameDisplaysEnabled()) },
    queryFn: ({ signal }) => fetchClubAdminConversations(user!.id, clubFilter, signal),
  });
  const conversations = providedConversations ?? fetchedConversations;

  if (!conversations?.length) return null;

  return (
    <>
      {withSectionHeader && (
        <div className="pt-3">
          <div className="flex items-center gap-2 pb-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
              Admin Groups
            </span>
          </div>
        </div>
      )}
      {conversations.map((conv) => {
        const ownThread = conv.member_user_id === user?.id;
        const title = ownThread ? `${conv.club_name} Admin` : conv.member_name;
        const avatar = ownThread ? conv.club_logo : conv.member_avatar;
        const preview = conv.last_text?.trim()
          ? conv.last_text
          : conv.last_image
            ? "📷 Photo"
            : "No messages yet";
        return (
          <button
            key={`club-admin-conv-${conv.id}`}
            onClick={() => navigate(`/messages/club-admin/${conv.id}`)}
            className="w-full text-left"
          >
            <Card className="hover:border-primary/50 transition-colors">
              <CardContent className="flex items-center gap-3 p-3">
                <div className="relative shrink-0">
                  <Avatar className="h-10 w-10">
                    <AvatarImage src={avatar || undefined} />
                    <AvatarFallback className="bg-secondary text-secondary-foreground">
                      {title.charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <span className="absolute -bottom-0.5 -right-0.5 h-5 w-5 rounded-full bg-primary flex items-center justify-center border-2 border-background">
                    <Shield className="h-2.5 w-2.5 text-primary-foreground" />
                  </span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="truncate text-[15px] leading-tight font-semibold">
                      {title}
                    </h3>
                    {conv.last_created_at && (
                      <span className="text-xs text-muted-foreground shrink-0">
                        {formatTimeShort(conv.last_created_at)}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground truncate">
                    {conv.club_name} · Admin chat
                  </p>
                  <p className="text-[0.8125rem] leading-relaxed mt-0.5 line-clamp-1 text-foreground/70">
                    {preview}
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
              </CardContent>
            </Card>
          </button>
        );
      })}
    </>
  );
}
