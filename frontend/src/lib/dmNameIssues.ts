import type { TeamRosterFailureCode } from './teamRosterReads';

/** Device slot for names unlocked in the New Message picker (club-wide). */
export const DM_NAME_SLOT = '_dm';
/** The picker stops waiting for names after this and explains why per person. */
export const DM_NAME_DEADLINE_MS = 15_000;

/** Plain-English reason shown under an unnamed person in the picker. */
export function dmNameRowText(code: TeamRosterFailureCode): string {
  switch (code) {
    case 'NOT_SHARED_YET': return "Name appears after they next open the app";
    case 'NO_NAME_SAVED':
    case 'NO_PROFILE': return "Hasn't added their name yet";
    case 'TIMEOUT': case 'ROUTE_OPEN_TIMEOUT': case 'ROUTE_CLOSE_TIMEOUT': case 'CIPHERTEXT_TIMEOUT':
    case 'VETKEY_TIMEOUT': case 'ROSTER_TIMEOUT': case 'DECRYPT_TIMEOUT': return 'Name took too long to load';
    case 'TRANSPORT': return 'Connection problem loading name';
    case 'SESSION': return 'Sign in again to see this name';
    default: return "Name couldn't be shown";
  }
}

/** Banner sentence completing "<n> name(s) …". */
export function dmNameIssueText(code: TeamRosterFailureCode): string {
  switch (code) {
    case 'NOT_SHARED_YET': return "will appear once those members open the app again (they haven't since joining this club).";
    case 'NO_NAME_SAVED':
    case 'NO_PROFILE': return "aren't saved yet — those members need to add their name in their profile.";
    case 'TRANSPORT': return 'hit a connection problem. Try again.';
    case 'SESSION': return 'need you to sign in again.';
    case 'OTHER': case 'PERMISSION': case 'SERVICE_NOT_ADMITTED': case 'PROFILE_LINK_MISMATCH':
    case 'RELEASE_NOT_CONFIGURED': case 'SOURCE_ROUTE_CHANGED': case 'ROUTING': return "couldn't be shown. Try again.";
    default: return 'took too long to load. Try again.';
  }
}
