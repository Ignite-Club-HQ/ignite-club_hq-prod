import { format, isValid } from "date-fns";
import { liveMessageRow } from "./liveMessageRow";

export interface ClubAdminMessage {
  id: string;
  text: string;
  image_url: string | null;
  created_at: string;
  edited_at?: string | null;
  author_id: string;
  conversation_id: string;
  reply_to_id: string | null;
  author?: { display_name: string | null; avatar_url: string | null };
  reply_to?: { text: string; author?: { display_name: string | null } } | null;
  reactions?: { id: string; user_id: string; reaction_type: string }[];
}

/** A legacy send receipt in an offline cache is missing the rendered fields. */
export function isClubAdminDisplayRow(row: unknown): row is ClubAdminMessage {
  return !!row && typeof row === "object" && "id" in row && typeof row.id === "string" &&
    "text" in row && typeof row.text === "string" && "author_id" in row && typeof row.author_id === "string";
}

type LiveMessage = Parameters<typeof liveMessageRow>[0] & {
  attachment: [] | [{ kind: string; url: [] | [string]; ref_id?: string }];
  edited_at_ms: [] | [bigint];
};

export function clubAdminLiveRow(
  message: LiveMessage,
  textById?: ReadonlyMap<string, string>,
  reactions: ClubAdminMessage["reactions"] = [],
): ClubAdminMessage {
  const row = liveMessageRow(message);
  const attachment = message.attachment[0];
  const editedAt = message.edited_at_ms[0];
  return {
    ...row,
    image_url: row.image_url ?? (attachment?.kind === "image" ? attachment.ref_id ?? null : null),
    edited_at: editedAt === undefined ? null : new Date(Number(editedAt)).toISOString(),
    reply_to: row.reply_to_id ? { text: textById?.get(row.reply_to_id) ?? "" } : null,
    reactions,
  };
}

type LiveReaction = { message_id: string; user: { toText(): string }; emoji: string };

/** Publish the complete authorized page before waiting for optional reactions. */
export async function mapLiveClubAdminPage(
  rows: readonly LiveMessage[],
  readReactions: () => Promise<readonly LiveReaction[]>,
  onReady?: (messages: ClubAdminMessage[]) => void,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (rows.length === 0) return [];
  const textById = new Map(rows.map(row => [row.id, row.body]));
  onReady?.(rows.map(row => clubAdminLiveRow(row, textById)));
  const reactions = await readReactions().catch(() => []);
  signal?.throwIfAborted();
  const byMessage = new Map<string, NonNullable<ClubAdminMessage["reactions"]>>();
  for (const reaction of reactions) {
    const userId = reaction.user.toText();
    const list = byMessage.get(reaction.message_id) ?? [];
    list.push({ id: `${reaction.message_id}:${userId}:${reaction.emoji}`, user_id: userId, reaction_type: reaction.emoji });
    byMessage.set(reaction.message_id, list);
  }
  return rows.map(row => clubAdminLiveRow(row, textById, byMessage.get(row.id)));
}

export function clubAdminDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return isValid(date) ? date : null;
}

export function clubAdminTimeLabel(date: Date | null): string {
  return date ? format(date, "h:mm a") : "";
}
