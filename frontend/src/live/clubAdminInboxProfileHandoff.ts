import type { ChatProfile } from './chatRelationshipProfiles';
import { opencloudEnvironment } from './opencloudEnvironment';
import { onPrivateProfileSessionRetired } from './privateProfileSession';

type HeaderProfile = {
  profile: ChatProfile;
  expiresAt: number;
  viewerId: string;
};

const MAX_THREADS = 100;
const profiles = new Map<string, HeaderProfile>();
let foregroundVersion = 0;

function clearProfiles() {
  foregroundVersion++;
  profiles.clear();
}

onPrivateProfileSessionRetired(clearProfiles);
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', clearProfiles);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') clearProfiles();
  });
}

function canShowProfile() {
  return typeof document !== 'undefined' &&
    document.visibilityState !== 'hidden' && opencloudEnvironment() === 'opencloud-dev';
}

/** The inbox calls this only after reading the exact authorized thread and club profile. */
export function beginClubAdminInboxProfileHandoff(viewerId: string) {
  const version = foregroundVersion;
  const foreground = canShowProfile();
  return (conversationId: string, clubId: string, profile: ChatProfile, expiresAt: number) => {
    if (!foreground || version !== foregroundVersion || !canShowProfile() ||
        conversationId !== `club-admin-${clubId}-${profile.id}` || viewerId === profile.id) return;
    profiles.delete(conversationId);
    if (!profile.display_name?.trim() || expiresAt <= Date.now()) return;
    if (profiles.size >= MAX_THREADS) {
      const first = profiles.keys().next().value;
      if (first !== undefined) profiles.delete(first);
    }
    profiles.set(conversationId, { viewerId, profile, expiresAt });
  };
}

export function readClubAdminInboxProfile(
  viewerId: string | undefined, conversationId: string | undefined, memberId: string, consume = false,
) {
  if (!viewerId || !conversationId || !canShowProfile()) return undefined;
  const entry = profiles.get(conversationId);
  if (!entry || entry.viewerId !== viewerId || entry.profile.id !== memberId) return undefined;
  if (consume || entry.expiresAt <= Date.now()) profiles.delete(conversationId);
  return entry.expiresAt > Date.now() ? entry : undefined;
}
