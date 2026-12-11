/**
 * The one public address for every link Ignite hands to another person
 * (share, copy, invite, QR, email and calendar links).
 *
 * Never derive these from window.location.origin: inside the phone app that is
 * https://localhost (Android) or capacitor://localhost (iOS), which nobody
 * else can open.
 */
const PUBLIC_APP_URL = "https://igniteclubhq.app";

export function getPublicAppUrl(): string {
  return PUBLIC_APP_URL;
}

/** Public address of an in-app path, e.g. publicAppLink("/events/1"). */
export function publicAppLink(path: string): string {
  return `${PUBLIC_APP_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

const seg = (value: string) => encodeURIComponent(value);

export const teamJoinLink = (token: string) => publicAppLink(`/join/${seg(token)}`);
export const pendingInviteLink = (token: string) => publicAppLink(`/join/p/${seg(token)}`);
export const shortInviteLink = (code: string) => publicAppLink(`/j/${seg(code)}`);
export const eventLink = (eventId: string) => publicAppLink(`/events/${seg(eventId)}`);
export const teamLink = (teamId: string) => publicAppLink(`/teams/${seg(teamId)}`);
export const clubEnrolLink = (clubId: string) => publicAppLink(`/clubs/${seg(clubId)}/enrol`);
export const competitionClaimLink = (token: string) => publicAppLink(`/claim-team?token=${seg(token)}`);
export const appStoreLink = (platform: "ios" | "android") => publicAppLink(`/get/${platform}`);
