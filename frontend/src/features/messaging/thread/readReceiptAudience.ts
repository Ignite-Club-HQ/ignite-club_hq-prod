import { supabase } from "@/integrations/supabase/client";

export type ReadReceiptChatType = "team" | "club" | "broadcast" | "group" | "dm" | "club_admin";

const messageColumns = {
  team: "team_message_id",
  club: "club_message_id",
  group: "group_message_id",
  broadcast: "broadcast_message_id",
  dm: "direct_message_id",
  club_admin: "club_admin_message_id",
} as const;

function dataOrThrow<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw result.error;
  return result.data;
}

async function readRoster(type: ReadReceiptChatType, contextId: string) {
  if (type === "club") {
    const roles = dataOrThrow(await supabase.from("user_roles").select("user_id").eq("club_id", contextId));
    return { members: roles ?? [], clubId: contextId };
  }
  if (type === "team") {
    const [roles, team] = await Promise.all([
      supabase.from("user_roles").select("user_id").eq("team_id", contextId),
      supabase.from("teams").select("club_id").eq("id", contextId).maybeSingle(),
    ]);
    return { members: dataOrThrow(roles) ?? [], clubId: dataOrThrow(team)?.club_id ?? null };
  }
  if (type === "group") {
    const [members, group] = await Promise.all([
      supabase.from("group_members").select("user_id").eq("group_id", contextId),
      supabase.from("chat_groups").select("club_id, team_id, allowed_roles").eq("id", contextId).maybeSingle(),
    ]);
    const explicit = dataOrThrow(members) ?? [];
    const audience = dataOrThrow(group);
    const roleQueries = [];
    if (audience?.allowed_roles?.length) {
      if (audience.club_id) roleQueries.push(supabase.from("user_roles").select("user_id")
        .eq("club_id", audience.club_id).in("role", audience.allowed_roles));
      if (audience.team_id) roleQueries.push(supabase.from("user_roles").select("user_id")
        .eq("team_id", audience.team_id).in("role", audience.allowed_roles));
    }
    const team = audience?.team_id;
    const [implicit, owningTeam] = await Promise.all([
      Promise.all(roleQueries).then(results => results.flatMap(result => dataOrThrow(result) ?? [])),
      team && !audience.club_id ? supabase.from("teams").select("club_id").eq("id", team).maybeSingle() : null,
    ]);
    return {
      members: [...explicit, ...implicit],
      clubId: audience?.club_id ?? (owningTeam ? dataOrThrow(owningTeam)?.club_id : null) ?? null,
    };
  }
  return { members: [], clubId: null };
}

export async function readSupabaseReceiptAudience(type: ReadReceiptChatType, contextId: string, messageId: string) {
  const [reads, roster] = await Promise.all([
    supabase.from("message_reads").select("user_id").eq(messageColumns[type], messageId),
    contextId ? readRoster(type, contextId) : { members: [], clubId: null },
  ]);
  const club = roster.clubId
    ? dataOrThrow(await supabase.from("clubs").select("bot_user_id").eq("id", roster.clubId).maybeSingle())
    : null;
  const botId = club?.bot_user_id;
  return {
    readerIds: (dataOrThrow(reads) ?? []).map(row => row.user_id).filter(id => id !== botId),
    memberIds: roster.members.map(row => row.user_id).filter(id => id !== botId),
  };
}
