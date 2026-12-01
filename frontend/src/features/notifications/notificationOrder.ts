type DatedNotification = { created_at: string };

/** Order the combined result, never just each source's individual page. */
export function newestNotificationsFirst<T extends DatedNotification>(rows: readonly T[]): T[] {
  const timestamp = (row: T) => {
    const value = Date.parse(row.created_at);
    return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
  };
  return [...rows].sort((a, b) => timestamp(b) - timestamp(a));
}

export function groupNotificationsByRead<T extends DatedNotification & { read: boolean }>(rows: readonly T[]) {
  const ordered = newestNotificationsFirst(rows);
  return {
    unread: ordered.filter(row => !row.read),
    read: ordered.filter(row => row.read),
  };
}