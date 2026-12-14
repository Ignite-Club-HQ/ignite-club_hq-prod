import { useEffect, useRef, useState } from "react";
import { nativeChatVaultScope } from "@/live/nativeChatKeyVault";
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from "@/live/privateProfileSession";
import { readThreadPreview, subscribeThreadPreviews } from "@/live/threadPreviewMemory";
import { timeChatOperation } from "@/lib/chatOpenTrace";
import { inboxSnapshotIsFresh, isSharedInboxType, restoreNativeInbox, saveNativeInbox, sharedInboxTypes, type SharedInboxType, type SavedInboxRows, type SavedInboxRow } from "./nativeInboxSnapshot";
import { authorizeInboxSnapshot, currentInboxSnapshotContext, inboxSnapshotOwner } from "./nativeInboxSnapshotAuthority";
import type { InboxConversation } from "./inboxReadModel";

const inboxForeground = () => document.visibilityState !== "hidden";

export function buildSavedInboxRows(rows: readonly InboxConversation[], clubByConversation: ReadonlyMap<string, string>): SavedInboxRows {
  const saved: SavedInboxRow[] = [];
  const incomplete = new Set<SharedInboxType>();
  for (const row of rows) {
    if (!isSharedInboxType(row.type)) continue;
    const clubId = clubByConversation.get(row.key);
    // A known locked row can be fetched through the ordinary, entitlement-aware
    // path. Never infer access from the previous device snapshot.
    if (!clubId || row.isLocked || (row.lastMessage && !row.lastMessage.wireVersion)) {
      incomplete.add(row.type);
      continue;
    }
    const last = row.lastMessage;
    const preview = last?.encrypted_thread_preview ? readThreadPreview(last.encrypted_thread_preview) : last?.text;
    const lastMessage = last ? {
      text: preview ?? "",
      author: last.author,
      created_at: last.created_at,
      image_url: last.image_url,
      is_announcement: last.is_announcement,
      ...(last.encrypted_thread_preview && preview === undefined && {
        encrypted_thread_preview: { ...last.encrypted_thread_preview, cacheOnly: true as const },
      }),
    } : undefined;
    const { type, id, key, name, avatarUrl, link, lastActivity, unreadCount, isMuted, category, createdAt } = row;
    saved.push({
      clubId,
      version: last?.wireVersion ?? null,
      row: { type, id, key, name, avatarUrl, link, lastActivity, unreadCount, isMuted, category, createdAt, lastMessage },
    });
  }
  return { rows: saved.filter(({ row }) => !incomplete.has(row.type)), completeTypes: sharedInboxTypes.filter(type => !incomplete.has(type)) };
}

export function useNativeInboxRestore(options: {
  account?: string;
  filter: string | null;
  enabled: boolean;
  awaitingFresh: boolean;
  authoritative: boolean;
  rows: readonly InboxConversation[];
  clubByConversation: ReadonlyMap<string, string>;
}) {
  const { account, filter, enabled, awaitingFresh, authoritative, rows, clubByConversation } = options;
  const scopeKey = enabled && account && nativeChatVaultScope() ? JSON.stringify([account, filter]) : undefined;
  const [restored, setRestored] = useState<{ scope: string; rows: InboxConversation[]; completeTypes: SharedInboxType[] }>();
  const savedSignature = useRef<{ signature: string; at: number }>();
  useEffect(() => {
    if (!scopeKey || !account || !awaitingFresh) return;
    let generation = 0;
    let retired = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const active = capturePrivateProfileSession();
    const clear = () => { generation++; clearTimeout(expiry); setRestored(undefined); };
    async function restore() {
      if (retired || !inboxForeground()) return;
      const current = ++generation;
      const snapshot = await timeChatOperation("inbox_device_restore", "icp", async () => {
        const ctx = await currentInboxSnapshotContext(account!);
        if (!ctx) return;
        const saved = await restoreNativeInbox(inboxSnapshotOwner(ctx), filter);
        if (!saved || current !== generation) return;
        if (!await authorizeInboxSnapshot(ctx, saved.rows) || !inboxSnapshotIsFresh(saved.timestamp)) return;
        active();
        return { rows: saved.rows.map(({ row }) => row), completeTypes: saved.completeTypes };
      }).catch(() => undefined);
      if (!snapshot || current !== generation || retired || !inboxForeground()) return;
      setRestored({ scope: scopeKey!, ...snapshot });
      expiry = setTimeout(clear, 15_000);
    }
    const visibility = () => {
      if (!inboxForeground()) clear();
      else void restore();
    };
    const off = onPrivateProfileSessionRetired(() => { retired = true; clear(); });
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    void restore();
    return () => {
      retired = true;
      clear();
      off();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
    };
  }, [scopeKey, account, filter, awaitingFresh]);

  useEffect(() => {
    if (!scopeKey || !account || !authoritative) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = async () => {
      if (cancelled || !inboxForeground()) return;
      const data = buildSavedInboxRows(rows, clubByConversation);
      if (!data.rows.length) return;
      const signature = JSON.stringify([scopeKey, data]);
      if (signature === savedSignature.current?.signature && Date.now() - savedSignature.current.at < 60_000) return;
      const ctx = await currentInboxSnapshotContext(account);
      if (!ctx || cancelled || !inboxForeground()) return;
      savedSignature.current = { signature, at: Date.now() };
      await saveNativeInbox(inboxSnapshotOwner(ctx), filter, data);
    };
    const trySave = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { void save().catch(() => undefined); }, 250);
    };
    const off = subscribeThreadPreviews(trySave);
    trySave();
    return () => { cancelled = true; clearTimeout(timer); off(); };
  }, [scopeKey, account, filter, authoritative, rows, clubByConversation]);

  return awaitingFresh && scopeKey && restored?.scope === scopeKey ? restored : undefined;
}
