import { useState, useCallback, useEffect } from "react";
import { privateThreadStorage } from "@/live/threadEncryptionMode";
import { onPrivateProfileSessionRetired } from "@/live/privateProfileSession";

const DRAFT_PREFIX = "chat_draft_";
const DRAFT_CHANGED_EVENT = "chat-draft-changed";
const privateDrafts = new Map<string, ChatDraft>();
const privateReplies = new Map<string, unknown>();
onPrivateProfileSessionRetired(() => { privateDrafts.clear(); privateReplies.clear(); });

export interface ChatDraft {
  text: string;
  updatedAt: string;
}

function readDraft(key: string): ChatDraft | null {
  if (privateThreadStorage()) return privateDrafts.get(key) ?? null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    // Backwards-compat: previously stored as plain text
    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.text === "string") {
        return { text: parsed.text, updatedAt: parsed.updatedAt || new Date().toISOString() };
      }
    }
    return { text: raw, updatedAt: new Date().toISOString() };
  } catch {
    return null;
  }
}

let draftChangedTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleDraftChangedEvent() {
  // Coalesce rapid keystroke-driven dispatches into a single trailing event.
  // The previous synchronous dispatch on every keystroke caused every
  // `useAllChatDrafts` subscriber (Messages inbox preview, etc.) to re-render
  // mid-IME-composition, which in turn could nudge Gboard's composing region
  // and corrupt autocorrect suggestions in the active composer.
  if (draftChangedTimer) clearTimeout(draftChangedTimer);
  draftChangedTimer = setTimeout(() => {
    draftChangedTimer = null;
    try {
      window.dispatchEvent(new CustomEvent(DRAFT_CHANGED_EVENT));
    } catch {
      // ignore
    }
  }, 250);
}

function writeDraft(key: string, text: string) {
  if (privateThreadStorage()) {
    if (text) privateDrafts.set(key, { text, updatedAt: new Date().toISOString() });
    else privateDrafts.delete(key);
    scheduleDraftChangedEvent();
    return;
  }
  try {
    if (text) {
      const payload: ChatDraft = { text, updatedAt: new Date().toISOString() };
      sessionStorage.setItem(key, JSON.stringify(payload));
    } else {
      sessionStorage.removeItem(key);
    }
    scheduleDraftChangedEvent();
  } catch {
    // Storage full or unavailable — ignore
  }
}

/**
 * Like useState("") but persists the value to sessionStorage
 * so navigating away and back preserves the draft.
 */
export function useChatDraft(
  chatId: string | undefined,
): [string, (value: string | ((prev: string) => string)) => void, () => void] {
  const key = chatId ? `${DRAFT_PREFIX}${chatId}` : "";

  const [message, setMessageState] = useState(() => {
    if (!key) return "";
    return readDraft(key)?.text || "";
  });

  // When chatId changes, load the draft for the new chat
  useEffect(() => {
    if (!key) {
      setMessageState("");
      return;
    }
    setMessageState(readDraft(key)?.text || "");
  }, [key]);

  const setMessage = useCallback(
    (value: string | ((prev: string) => string)) => {
      setMessageState((prev) => {
        const next = typeof value === "function" ? value(prev) : value;
        if (key) writeDraft(key, next);
        return next;
      });
    },
    [key]
  );

  const clearDraft = useCallback(() => {
    setMessageState("");
    if (!key) return;
    writeDraft(key, "");
  }, [key]);

  return [message, setMessage, clearDraft];
}

export function clearStoredChatDraft(chatId: string): void {
  writeDraft(`${DRAFT_PREFIX}${chatId}`, "");
  if (privateThreadStorage()) { privateReplies.delete(`${REPLY_PREFIX}${chatId}`); return; }
  try { sessionStorage.removeItem(`${REPLY_PREFIX}${chatId}`); } catch { /* unavailable */ }
}

const REPLY_PREFIX = "chat_draft_reply_";

function readReplyDraft<T>(key: string): T | null {
  if (privateThreadStorage()) return (privateReplies.get(key) as T | undefined) ?? null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeReplyDraft(key: string, value: unknown) {
  if (privateThreadStorage()) {
    if (value) privateReplies.set(key, value);
    else privateReplies.delete(key);
    return;
  }
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    // Storage full/unavailable — ignore
  }
}

/**
 * Like useState<T | null>(null) but persists the reply target for a chat to
 * sessionStorage, so navigating away mid-reply and returning keeps BOTH the
 * draft text and the message you were replying to.
 */
export function useChatDraftReply<T>(
  chatId: string | undefined,
): [T | null, (value: T | null | ((prev: T | null) => T | null)) => void] {
  const key = chatId ? `${REPLY_PREFIX}${chatId}` : "";

  const [replyTo, setReplyToState] = useState<T | null>(() => (key ? readReplyDraft<T>(key) : null));

  useEffect(() => {
    setReplyToState(key ? readReplyDraft<T>(key) : null);
  }, [key]);

  const setReplyTo = useCallback(
    (value: T | null | ((prev: T | null) => T | null)) => {
      setReplyToState((prev) => {
        const next = typeof value === "function" ? (value as (p: T | null) => T | null)(prev) : value;
        if (key) writeReplyDraft(key, next);
        return next;
      });
    },
    [key],
  );

  return [replyTo, setReplyTo];
}


/**
 * Return a snapshot of all chat drafts keyed by their chat id.
 */
export function getAllChatDrafts(): Record<string, ChatDraft> {
  if (privateThreadStorage()) return Object.fromEntries([...privateDrafts].map(([key, draft]) => [key.slice(DRAFT_PREFIX.length), draft]));
  const out: Record<string, ChatDraft> = {};
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
      const id = k.slice(DRAFT_PREFIX.length);
      const draft = readDraft(k);
      if (draft && draft.text.trim()) out[id] = draft;
    }
  } catch {
    // ignore
  }
  return out;
}

/**
 * Subscribe to all chat drafts. Re-renders whenever any draft changes
 * (via setMessage/clearDraft) or another tab updates sessionStorage.
 */
export function useAllChatDrafts(): Record<string, ChatDraft> {
  const [drafts, setDrafts] = useState<Record<string, ChatDraft>>(() => getAllChatDrafts());

  useEffect(() => {
    const refresh = () => setDrafts(getAllChatDrafts());
    window.addEventListener(DRAFT_CHANGED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener(DRAFT_CHANGED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  return drafts;
}
