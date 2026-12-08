import { memo, useEffect, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { currentChatScope } from "@/live/chatScope";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Check, Eye, EyeOff } from "lucide-react";
import { selectCachedProfilesByIds } from "@/lib/profileCache";
import type { ReaderInfo } from "@/hooks/useMessageReads";
import { strictIcpActive } from "@/live/strictIcpTransport";
import { usePrivateChatProfiles } from "@/hooks/usePrivateChatProfiles";
import { privateProfileSearchRehearsalEnabled } from "@/live/privateProfileSearchMode";
import { privateClubNameDisplaysEnabled } from "@/live/privateClubNameDisplayMode";

import { readSupabaseReceiptAudience, type ReadReceiptChatType } from "@/features/messaging/thread/readReceiptAudience";

interface ReadReceiptSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  readers: ReaderInfo[];
  messageId: string;
  messageType: ReadReceiptChatType;
  contextId: string;
  currentUserId?: string;
}

type ReceiptLoad = { key: string } & ({ error: true } | { readers: ReaderInfo[]; members: ReaderInfo[] });

export const ReadReceiptSheet = memo(function ReadReceiptSheet({
  open,
  onOpenChange,
  readers: propReaders,
  messageId,
  messageType,
  contextId,
  currentUserId,
}: ReadReceiptSheetProps) {
  const [load, setLoad] = useState<ReceiptLoad>();
  const [attempt, setAttempt] = useState(0);
  const privateNames = strictIcpActive() && (privateProfileSearchRehearsalEnabled() ||
    (!["dm", "broadcast"].includes(messageType) && privateClubNameDisplaysEnabled()));
  const key = JSON.stringify([messageId, messageType, contextId, currentUserId, privateNames, attempt]);
  const current = load?.key === key ? load : undefined;
  const loaded = current && "readers" in current ? current : undefined;
  const failed = current && "error" in current;
  const loading = open && !current;
  const baseReaders = loaded?.readers ?? propReaders;
  const allMembers = loaded?.members ?? [];
  const getPrivateProfile = usePrivateChatProfiles(contextId, currentUserId,
    [...baseReaders.map(row => row.user_id), ...allMembers.map(row => row.user_id)], privateNames && open,
    messageType === "dm" ? "direct" : "group", messageType === "broadcast" ? messageId : undefined);
  const scopedLabel = (row: ReaderInfo) => privateNames ? {
    ...row, display_name: getPrivateProfile(row.user_id)?.display_name ?? null,
    avatar_url: getPrivateProfile(row.user_id)?.avatar_url ?? null,
  } : row;
  const readers = baseReaders.map(scopedLabel);
  const visibleMembers = allMembers.map(scopedLabel);

  useEffect(() => {
    if (!open || !messageId) return;
    let active = true;
    setLoad(undefined);

    async function read() {
      try {
        const { withFeatureBackend } = await import("@/live/featureRouter");
        const result = await withFeatureBackend("messaging", {
          supabase: async () => {
            if (strictIcpActive()) throw new Error("Chat is still connecting");
            return { ...await readSupabaseReceiptAudience(messageType, contextId, messageId), icp: false };
          },
          icp: async (ctx) => {
            const { getLiveGroupMetadata, listLiveReadReceipts, listLiveBroadcastMessageReaders } = await import("@/live/features/messaging");
            const [receipts, group] = await Promise.all([
              messageType === "broadcast" && privateNames ? listLiveBroadcastMessageReaders(ctx, [messageId])
                : listLiveReadReceipts(ctx, contextId || messageId),
              messageType === "group" && contextId ? getLiveGroupMetadata(ctx, contextId).catch(() => null) : null,
            ]);
            return {
              readerIds: receipts.filter(row => row.messageId === messageId && row.read).map(row => row.user.toText()),
              memberIds: (group?.members ?? []).map(member => member.toText()),
              icp: true,
            };
          },
        }, contextId ? { conversationId: contextId } : currentChatScope());
        if (!active) return;

        const participantIds = (ids: string[]) => [...new Set(ids.filter(id => id !== currentUserId))];
        const readerIds = participantIds(result.readerIds);
        const memberIds = participantIds(result.memberIds);
        const ids = [...new Set([...readerIds, ...memberIds])];
        const profiles = new Map<string, Omit<ReaderInfo, "user_id">>();
        if (!privateNames && ids.length) {
          if (result.icp) {
            const rows = await withFeatureBackend("messaging", {
              supabase: async () => [],
              icp: async (ctx) => {
                const { listLiveProfilesByIds } = await import("@/live/features/identityAccessClient");
                return listLiveProfilesByIds(ctx, ids);
              },
            }, { shared: "person" });
            for (const row of rows) profiles.set(row.account_id, { display_name: row.display_name, avatar_url: row.avatar_ref[0] ?? null });
          } else {
            const { data } = await selectCachedProfilesByIds(ids);
            for (const row of data ?? []) profiles.set(row.id, { display_name: row.display_name, avatar_url: row.avatar_url });
          }
        }
        if (!active) return;

        const person = (id: string): ReaderInfo => ({
          user_id: id,
          display_name: profiles.get(id)?.display_name ?? null,
          avatar_url: profiles.get(id)?.avatar_url ?? null,
        });
        setLoad({ key, readers: readerIds.map(person), members: memberIds.map(person) });
      } catch (error) {
        if (active) {
          if (import.meta.env.DEV) console.warn("Could not load message read receipts", error);
          setLoad({ key, error: true });
        }
      }
    }

    void read();
    return () => { active = false; };
  }, [key, open, messageId, messageType, contextId, currentUserId, privateNames]);

  const readerIds = new Set(readers.map((r) => r.user_id));
  const isDm = messageType === "dm";

  const readMembers = isDm
    ? readers
    : visibleMembers.length > 0
      ? visibleMembers.filter((m) => readerIds.has(m.user_id))
      : readers;

  const unreadMembers = isDm || visibleMembers.length === 0
    ? []
    : visibleMembers.filter((m) => !readerIds.has(m.user_id));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[70vh] rounded-t-2xl">
        <SheetHeader className="pb-2">
          <SheetTitle className="text-base">Message Read By</SheetTitle>
          <SheetDescription className="sr-only">Read receipts for the selected message.</SheetDescription>
        </SheetHeader>

        <div className="overflow-y-auto max-h-[55vh] space-y-4">
          {loading && (
            <p className="text-xs text-muted-foreground text-center py-4">Loading...</p>
          )}

          {failed && (
            <div className="py-4 text-center">
              <p role="alert" className="text-sm text-muted-foreground">Couldn’t load read receipts.</p>
              <button type="button" className="min-h-11 px-3 text-sm font-medium text-primary" onClick={() => setAttempt(value => value + 1)}>
                Retry
              </button>
            </div>
          )}

          {!loading && !failed && (
            <>
              {/* Read section */}
              <div>
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground mb-2">
                  <Eye className="h-3.5 w-3.5" />
                  <span>Read ({readMembers.length})</span>
                </div>
                {readMembers.length === 0 ? (
                  <p className="text-xs text-muted-foreground pl-5">No one has read this yet</p>
                ) : (
                  <div className="space-y-1.5">
                    {readMembers.map((member) => (
                      <MemberRow
                        key={member.user_id}
                        name={member.display_name}
                        avatarUrl={member.avatar_url}
                        isRead
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* Unread section */}
              {unreadMembers.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground mb-2">
                    <EyeOff className="h-3.5 w-3.5" />
                    <span>Not yet read ({unreadMembers.length})</span>
                  </div>
                  <div className="space-y-1.5">
                    {unreadMembers.map((member) => (
                      <MemberRow
                        key={member.user_id}
                        name={member.display_name}
                        avatarUrl={member.avatar_url}
                        isRead={false}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
});

function MemberRow({
  name,
  avatarUrl,
  isRead,
}: {
  name: string | null;
  avatarUrl: string | null;
  isRead: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5 py-1 px-1">
      <Avatar className="h-7 w-7">
        <AvatarImage src={avatarUrl || undefined} />
        <AvatarFallback className="text-[11px] bg-muted text-muted-foreground">
          {(name || "?").charAt(0).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <span className="text-sm flex-1 truncate">{name || "Unknown"}</span>
      {isRead && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
    </div>
  );
}
