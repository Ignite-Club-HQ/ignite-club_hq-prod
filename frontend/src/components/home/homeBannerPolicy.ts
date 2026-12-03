export interface HomeBannerSettings {
  enabled: boolean;
  imageUrl: string | null;
}

export const EMPTY_HOME_BANNER: HomeBannerSettings = { enabled: false, imageUrl: null };

export function homeBannerImage(clubId: string | null, settings?: HomeBannerSettings, clubHasPro = true): string | null {
  if (!clubId || !clubHasPro || !settings?.enabled || !settings.imageUrl) return null;
  try {
    return new URL(settings.imageUrl).protocol === "https:" ? settings.imageUrl : null;
  } catch {
    return null;
  }
}

export function canManageHomeBanner(_isAppAdmin: boolean, clubId: string | null, roles?: Array<{ role: string; club_id?: string | null; team_id?: string | null }>, clubHasPro = false): boolean {
  return !!clubId && clubHasPro && !!roles?.some(role => role.role === "club_admin" && role.club_id === clubId && !role.team_id);
}