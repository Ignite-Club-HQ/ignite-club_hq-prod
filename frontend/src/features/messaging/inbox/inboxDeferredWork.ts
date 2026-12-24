import { onPrivateProfileSessionRetired } from "@/live/privateProfileSession";

export type InboxWork = "club_preview" | "team_preview" | "group_preview" | "group_upkeep" | "group_membership_repair";
export type DeferInboxWork = (kind: InboxWork, work: () => void) => void;

const pending = new Map<InboxWork, { account: string; clubId: string | null; expires: number; work: () => void }>();
let activeInbox: { account: string; clubId: string | null; includeMaintenance: boolean } | undefined;

function canRun(kind: InboxWork, includeMaintenance: boolean) {
  return includeMaintenance || (kind !== "group_upkeep" && kind !== "group_membership_repair");
}

onPrivateProfileSessionRetired(() => {
  activeInbox = undefined;
  pending.clear();
});

/** Preserve the existing foreground preview budget without unlocking chats at sign-in. */
export function deferInboxWork(account: string, kind: InboxWork, work: () => void, clubId: string | null = null) {
  if (activeInbox?.account === account && activeInbox.clubId === clubId && canRun(kind, activeInbox.includeMaintenance)) work();
  else pending.set(kind, { account, clubId, expires: Date.now() + 30_000, work });
}

export function activateInboxWork(account: string, clubId: string | null = null, includeMaintenance = true): () => void {
  const active = { account, clubId, includeMaintenance };
  activeInbox = active;
  for (const [kind, job] of pending) {
    if (job.account !== account || job.clubId !== clubId || !canRun(kind, includeMaintenance)) continue;
    pending.delete(kind);
    if (Date.now() < job.expires) job.work();
  }
  return () => {
    if (activeInbox === active) activeInbox = undefined;
  };
}
