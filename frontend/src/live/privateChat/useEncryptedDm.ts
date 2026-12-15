import { useEffect, useState, useSyncExternalStore } from "react";
import { invalidateDmConversation, openEncryptedDm } from "./automaticSetup";
import { EMPTY_DM_SNAPSHOT, type EncryptedScreenSession } from "./screenSession";
import { rememberEncryptedPreview, type PendingEncryptedSend } from "./encryptedPreviewMemory";
import { lastConfirmedEncryptedPreview } from "./latestInboxPreview";
import { isChatWsHealthy, subscribeChatPokes } from "../wsRealtime";

type EncryptedDmState =
  | { status: "off" }
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; session: EncryptedScreenSession };

export function encryptedDmStatusLabel(state: EncryptedDmState): string | undefined {
  switch (state.status) {
    case "off": return undefined;
    case "loading": return "Opening encrypted chat…";
    case "error": return "Encrypted chat unavailable";
    case "ready": return "Encrypted direct message";
  }
}

export function useEncryptedDm(userId: string | undefined, conversationId: string | undefined, enabled: boolean): EncryptedDmState {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ owner: string; conversation: string; attempt: number; session?: EncryptedScreenSession }>();
  useEffect(() => {
    if (!enabled || !userId || !conversationId) return;
    let retired = false;
    let close: (() => void) | undefined;
    void openEncryptedDm(userId, conversationId, document.visibilityState === "visible").then(connection => {
      if (retired) { connection.close(); return; }
      close = connection.close;
      setResult({ owner: userId, conversation: conversationId, attempt, session: connection.session });
    }, () => {
      if (!retired) setResult({ owner: userId, conversation: conversationId, attempt });
    });
    return () => { retired = true; close?.(); };
  }, [enabled, userId, conversationId, attempt]);

  if (!enabled) return { status: "off" };
  if (!result || result.owner !== userId || result.conversation !== conversationId || result.attempt !== attempt) return { status: "loading" };
  return result.session ? { status: "ready", session: result.session } : { status: "error", retry: () => setAttempt(n => n + 1) };
}

const noSubscription = () => () => undefined;
const emptySnapshot = () => EMPTY_DM_SNAPSHOT;

export function useEncryptedDmSnapshot(session: EncryptedScreenSession | undefined) {
  const getSnapshot = session?.getSnapshot ?? emptySnapshot;
  const snapshot = useSyncExternalStore(session?.subscribe ?? noSubscription, getSnapshot, getSnapshot);
  useEffect(() => {
    if (!session) return;
    const refresh = () => { if (document.visibilityState === "visible") void session.refresh(); };
    if (document.visibilityState === "visible") void session.refreshOnOpen();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const unsubscribe = subscribeChatPokes(poke => {
      if (poke.conversation_id !== session.scope.conversationId) return;
      if (poke.sequence === 0n) invalidateDmConversation(session.scope.principal, session.scope.conversationId);
      else if (document.visibilityState === "visible" && session.refreshReaction(poke.sequence)) return;
      refresh();
    });
    const fallback = window.setInterval(() => { if (!isChatWsHealthy()) refresh(); }, 15_000);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      unsubscribe();
      window.clearInterval(fallback);
    };
  }, [session]);
  useEffect(() => {
    if (!session || snapshot.phase !== "ready") return;
    const preview = lastConfirmedEncryptedPreview(snapshot.messages);
    if (preview) rememberEncryptedPreview(session.scope.mailbox, session.scope.conversationId, preview);
  }, [session, snapshot]);
  return snapshot;
}

export type OptimisticEncryptedMessage = PendingEncryptedSend;

export function isOptimisticSettled(item: { readonly id: string }, messages: readonly { id: string }[]): boolean {
  return messages.some(message => message.id === item.id);
}
