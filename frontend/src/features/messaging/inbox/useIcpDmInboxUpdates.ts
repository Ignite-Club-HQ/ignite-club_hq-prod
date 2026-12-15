import { useEffect } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { queueChatInvalidation } from "@/lib/chatInvalidationQueue";
import { notificationKeys } from "@/lab/notificationQueryKeys";

/** Both inbox surfaces use the same query and the existing authenticated chat socket. */
export function useIcpDmInboxUpdates(account: string | undefined, queryClient: QueryClient) {
  useEffect(() => {
    if (!account) return;
    let retired = false;
    let unsubscribe: (() => void) | undefined;
    void Promise.all([import("@/live/wsRealtime"), import("@/live/privateChat/automaticSetup")]).then(([ws, dm]) => {
      if (retired) return;
      unsubscribe = ws.subscribeChatPokes(poke => {
        const key = ["dm-conversations", account];
        const known = queryClient.getQueriesData<{ id: string }[]>({ queryKey: key }).some(([, rows]) => rows?.some(row => row.id === poke.conversation_id));
        if (!known && !poke.conversation_id.startsWith("dm-")) return;
        if (poke.sequence === 0n) {
          dm.invalidateDmConversation(account, poke.conversation_id);
          if (known) queryClient.setQueriesData<{ id: string }[]>({ queryKey: key }, rows => rows?.filter(row => row.id !== poke.conversation_id));
        }
        queueChatInvalidation(queryClient, [key, notificationKeys.messageUnreadFor(account)]);
      });
    }).catch(() => undefined);
    return () => { retired = true; unsubscribe?.(); };
  }, [account, queryClient]);
}
