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

/** Prefer a complete result, with a progressive fallback for a cold device start. */
export function getNativeInboxPresentation({
  accountReady, sourcesComplete, hasCompleteSnapshot, hasReadySource,
}: { accountReady: boolean; sourcesComplete: boolean; hasCompleteSnapshot: boolean; hasReadySource?: boolean }): "live" | "saved" | "partial" | "waiting" {
  if (!accountReady) return "waiting";
  if (sourcesComplete) return "live";
  if (hasCompleteSnapshot) return "saved";
  return hasReadySource ? "partial" : "waiting";
}

/** Partial inboxes use rows only from categories whose current query has succeeded. */
export function selectProgressiveInboxRows(
  rows: readonly InboxConversation[],
  readySources: ReadonlySet<string>,
): InboxConversation[] {
  return rows.filter(row => {
    const source = categoryForType[row.type];
    return !!source && readySources.has(source);
  });
}
