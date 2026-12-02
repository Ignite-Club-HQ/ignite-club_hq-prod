type Notice = { is_read: boolean };

/** Secure sign-in's auth provider has no notification count; use its scoped inbox. */
export function notificationBellCount(
  secureSignIn: boolean,
  notifications: readonly Notice[],
  emailUnreadCount: number,
): number {
  return secureSignIn ? notifications.filter(notice => !notice.is_read).length : emailUnreadCount;
}