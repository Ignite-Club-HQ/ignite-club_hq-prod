import type { InboxConversation, InboxConversationType } from "./inboxReadModel";

const categoryForType: Partial<Record<InboxConversationType, string>> = {
  team: "teams",
  club: "clubs",
  group: "groups",
  league: "groups",
  dm: "dms",
  admin_group: "admin",
};

export function hasInboxDisplayName(row: InboxConversation): boolean {
  if (row.type !== "dm") return true;
  const name = row.name.trim().toLowerCase();
  return !!name && name !== "unknown user" && !name.startsWith("pii-display-name:");
}

export function getInboxAvailability<T extends { id: string; ready: boolean }>(
  sources: readonly T[], pending: readonly T[], rows: readonly InboxConversation[],
) {
  const visibleCategories = new Set(rows.filter(hasInboxDisplayName).map(row => categoryForType[row.type]));
  return {
    available: sources.filter(source => source.ready || visibleCategories.has(source.id)).length,
    pending: pending.filter(source => !visibleCategories.has(source.id)),
    updating: pending.filter(source => visibleCategories.has(source.id)),
  };
}

/** A native inbox is shown as one coherent result for the current account and scope. */
export function getNativeInboxPresentation({
  accountReady, sourcesComplete, hasCompleteSnapshot,
}: { accountReady: boolean; sourcesComplete: boolean; hasCompleteSnapshot: boolean }): "live" | "saved" | "waiting" {
  if (!accountReady) return "waiting";
  if (sourcesComplete) return "live";
  return hasCompleteSnapshot ? "saved" : "waiting";
}
