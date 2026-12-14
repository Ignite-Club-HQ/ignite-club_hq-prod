import { onPrivateProfileSessionRetired } from "@/live/privateProfileSession";

export type InboxWork = "club_preview" | "team_preview" | "group_preview" | "group_upkeep";
export type DeferInboxWork = (kind: InboxWork, work: () => void) => void;

const pending = new Map<InboxWork, { account: string; expires: number; work: () => void }>();
let activeInbox: { account: string } | undefined;

onPrivateProfileSessionRetired(() => {
  activeInbox = undefined;
  pending.clear();
});

/** Preserve the existing foreground preview budget without unlocking chats at sign-in. */
export function deferInboxWork(account: string, kind: InboxWork, work: () => void) {
  if (activeInbox?.account === account) work();
  else pending.set(kind, { account, expires: Date.now() + 30_000, work });
}

export function activateInboxWork(account: string): () => void {
  const active = { account };
  activeInbox = active;
  for (const [kind, job] of pending) {
    if (job.account !== account) continue;
    pending.delete(kind);
    if (Date.now() < job.expires) job.work();
  }
  return () => {
    if (activeInbox === active) activeInbox = undefined;
  };
}
