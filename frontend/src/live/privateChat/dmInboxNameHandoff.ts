import {
  onPrivateProfileSessionRetired,
  PRIVATE_PROFILE_DISPLAY_LIFETIME_MS,
} from "../privateProfileSession";

type Peer = { id: string; display_name: string; avatar_url: null };
type Entry = { id: string; peer?: Peer; hasMessages: boolean; expiresAt: number; expiry: ReturnType<typeof setTimeout> };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let generation = 0;
const visible = () => typeof document !== "undefined" && document.visibilityState !== "hidden";
const notify = () => { for (const listener of listeners) listener(); };

function remove(key: string) {
  const entry = entries.get(key);
  if (entry) clearTimeout(entry.expiry);
  entries.delete(key);
}

export function clearDmInboxNames() {
  generation++;
  if (!entries.size) return;
  for (const key of entries.keys()) remove(key);
  notify();
}

onPrivateProfileSessionRetired(clearDmInboxNames);
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", clearDmInboxNames);
  document.addEventListener("visibilitychange", () => { if (!visible()) clearDmInboxNames(); });
}

export function subscribeDmInboxNames(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readDmInboxName(mailbox?: string, conversation?: string, peer?: string | null) {
  if (!mailbox || !conversation || !peer || !visible()) return;
  const entry = entries.get(JSON.stringify([mailbox, conversation]));
  if (entry?.id === peer && entry.expiresAt > Date.now()) return entry.peer;
}

/** Fresh activity is only a hint to overlap work on tap. Both server reads
 * still verify access independently. */
export function dmInboxHasMessages(mailbox: string, conversation: string) {
  const entry = entries.get(JSON.stringify([mailbox, conversation]));
  return visible() && !!entry?.hasMessages && entry.expiresAt > Date.now();
}

export function clearDmInboxName(mailbox: string, conversation: string) {
  const key = JSON.stringify([mailbox, conversation]);
  if (!entries.has(key)) return;
  remove(key);
  notify();
}

/** Only fresh names from the authorized inbox may be handed off. The thread
 * still checks its exact participants and opens its authorized page. */
export function beginDmInboxNameHandoff() {
  const version = generation;
  const foreground = visible();
  return (mailbox: string, conversation: string, id: string, displayName?: string, hasMessages?: boolean) => {
    if (!foreground || version !== generation || !visible()) return;
    const key = JSON.stringify([mailbox, conversation]);
    const previous = entries.get(key);
    const now = Date.now();
    const retained = previous?.id === id && previous.expiresAt > now ? previous : undefined;
    const freshName = displayName?.trim();
    const peer: Peer | undefined = freshName && !freshName.startsWith("pii-display-name:")
      ? { id, display_name: freshName, avatar_url: null }
      : retained?.peer;
    const activity = hasMessages ?? retained?.hasMessages ?? false;
    if (!peer && !activity && !previous) return;
    remove(key);
    if (entries.size >= 100) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) remove(oldest);
    }
    const expiresAt = retained?.peer && peer === retained.peer ? retained.expiresAt : now + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS;
    const expiry = setTimeout(() => clearDmInboxName(mailbox, conversation), expiresAt - now);
    entries.set(key, { id, peer, hasMessages: activity, expiresAt, expiry });
    if (peer !== previous?.peer) notify();
  };
}
