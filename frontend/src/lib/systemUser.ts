// System user constant for "Ignite Support" - used for welcome DMs
// This is a special UUID that represents the system account
// We handle this ID specially in the UI to show branding and disable replies

export const IGNITE_SUPPORT_USER_ID = "00000000-0000-0000-0000-000000000001";

// Check if a user ID is the Ignite Support system user
export function isIgniteSupportUser(userId: string | null | undefined): boolean {
  return userId === IGNITE_SUPPORT_USER_ID;
}

/**
 * Internet Identity accounts have no UUID system user: the platform welcome
 * chat is authored by a real signer principal, so the app remembers which
 * peer authored the server-authored welcome for this account and treats that
 * peer as Ignite Support everywhere (inbox avatar, chat header, author name).
 *
 * The key uses the `ignite_` prefix so `clearUserScopedCaches()` sweeps it on
 * sign-out / cross-user sign-in.
 */
const SUPPORT_PEER_KEY = (me: string) => `ignite_support_peer_${me}`;

export function rememberSupportPeer(me: string, peer: string): void {
  try {
    localStorage.setItem(SUPPORT_PEER_KEY(me), peer);
  } catch {
    /* memory-only device */
  }
}

export function isRememberedSupportPeer(
  me: string | null | undefined,
  peer: string | null | undefined,
): boolean {
  if (!me || !peer) return false;
  try {
    return localStorage.getItem(SUPPORT_PEER_KEY(me)) === peer;
  } catch {
    return false;
  }
}

/**
 * True for the Ignite Support conversation in either mode: the legacy UUID
 * system user, or the remembered platform welcome peer for secure sign-in.
 */
export function isIgniteSupportPeer(
  me: string | null | undefined,
  peer: string | null | undefined,
): boolean {
  return isIgniteSupportUser(peer) || isRememberedSupportPeer(me, peer);
}

// Welcome message sent to new users
export const WELCOME_MESSAGE_TEXT = 
  "Welcome to Ignite Club HQ! 🔥\n\nManage your club, teams, schedules, messaging, media and more — all in one place.\n\nTo learn more and see tips on using Ignite, visit:\nhttps://reference.invalid the latest updates, follow us on our [Facebook page](https://reference.invalid).";
