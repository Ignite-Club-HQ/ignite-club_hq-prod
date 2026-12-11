export type InviteProblem = { title: string; description: string };

type InviteState = {
  expires_at?: string | null;
  uses_count?: number | null;
  max_uses?: number | null;
};

/** "6 January 2027" */
export function formatInviteDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
}

function askFor(inviterName?: string | null, fallback = "your team admin"): string {
  const name = inviterName?.trim();
  return `Ask ${name || fallback} for a new link.`;
}

export function isInviteExpired(invite: InviteState, now = Date.now()): boolean {
  return !!invite.expires_at && !(Date.parse(invite.expires_at) > now);
}

/**
 * Why a join link that exists can no longer be used, in plain words.
 * Returns null while the link is still usable.
 */
export function inviteProblem(invite: InviteState, inviterName?: string | null, now = Date.now()): InviteProblem | null {
  if (isInviteExpired(invite, now)) {
    return {
      title: "Invite Expired",
      description: `This invite expired on ${formatInviteDate(invite.expires_at!)}. ${askFor(inviterName)}`,
    };
  }
  if (invite.max_uses != null && (invite.uses_count ?? 0) >= invite.max_uses) {
    return {
      title: "Invite Already Used",
      description: `This invite link has been used the maximum number of times. ${askFor(inviterName)}`,
    };
  }
  return null;
}

/** A link we can't find at all: revoked, replaced or mistyped. */
export function missingInviteProblem(fallback = "your team admin"): InviteProblem {
  return {
    title: "Invite No Longer Available",
    description: `This invite link was cancelled or replaced, or the address is incomplete. ${askFor(null, fallback)}`,
  };
}
