import { privateProfileSearchRehearsalEnabled } from './privateProfileSearchMode';
import { clubNameDisplaysActive } from './devCrossGroupTeamNameRoute';
import { getActiveIcpTarget, type IcpTargetConfig } from './targetRegistry';

/** Display-only cutover; this is not authorization or a search release.
 * Identity/PII/owning club still independently check the exact audience.
 * Include pinned OpenCloud DEV/PROD targets so every chat surface uses the
 * same released club-name path, not only screens with the older build flag. */
export function privateClubNameDisplaysEnabled(target?: IcpTargetConfig): boolean {
  if (privateProfileSearchRehearsalEnabled() || import.meta.env.IGNITE_LIVE_PRIVATE_CLUB_NAME_DISPLAYS === '1') return true;
  try { return clubNameDisplaysActive(target ?? getActiveIcpTarget()); } catch { return false; }
}