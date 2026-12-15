import { withFeatureBackend } from "@/live/featureRouter";
import { getLiveDirectConversation } from "@/live/features/messaging";
import { timeChatOperation } from "@/lib/chatOpenTrace";
import { capturePrivateProfileSession } from "@/live/privateProfileSession";

export const ICP_DIRECT_CONVERSATION_STALE_MS = 5 * 60 * 1000;

export function icpDirectConversationKey(conversationId: string | undefined, viewerId: string | undefined) {
  return ["dm-conversation", conversationId, viewerId, true] as const;
}

export async function readIcpDirectConversation(conversationId: string, viewerId: string) {
  const active = capturePrivateProfileSession();
  return withFeatureBackend("messaging", {
    supabase: async () => { throw new Error("ICP conversation requires Internet Identity"); },
    icp: async ctx => {
      active();
      if (ctx.identity.getPrincipal().toText() !== viewerId) throw new Error("Direct conversation session changed");
      const conversation = await timeChatOperation("chat_dm_metadata", "dm", () => getLiveDirectConversation(ctx, conversationId));
      active();
      return conversation;
    },
  }, { shared: "person" });
}
