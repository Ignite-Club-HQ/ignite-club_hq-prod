import type { FeatureBackendContext } from './featureRouter';
import type { ClubMediaUsage } from './blobStoreUpload';
import { opencloudEnvironment } from './opencloudEnvironment';

export const MEDIA_PHOTO_CYCLE_LIMIT = 10;
const DEV_FREE_STORAGE_BYTES = 100n * 1024n * 1024n;
const DEV_FREE_PHOTO_BYTES = 1024 * 1024;
export const DEV_FREE_PHOTOS_FULL = "You've used all 10 shared gallery and chat photo uploads for this 30-day cycle.";
export const DEV_FREE_FILES_REQUIRE_PRO = "File uploads are a Pro feature. You can still share a link or attach a photo.";
type PhotoCategory = 'gallery_photo' | 'chat_photo';
type UploadCategory = PhotoCategory | 'vault' | 'chat_file';
const UNAVAILABLE = "We couldn't check your club's photo allowance. Please try again shortly.";

/** Match the store's category and team entitlement, never a viewer's personal Pro. */
function uploadScopeForPath(path: string): { clubId: string; teamId?: string; category: UploadCategory } | null {
  const segments = path.split('/');
  if (segments[0] !== 'clubs' || !segments[1] || segments.length < 3) return null;
  const branding = ['logos', 'sponsors', 'rewards', 'qr-codes', 'points-icon'];
  if (opencloudEnvironment() === 'opencloud-dev' ? branding.includes(segments[2]) : segments.some(segment => branding.includes(segment))) return null;
  const vault = segments[2] === 'vault';
  const teamId = segments[2] === 'teams' ? segments[3] : vault && segments[3] === 'teams' ? segments[4] : undefined;
  const chatFile = segments.some((segment, i) => segment === 'files' && segments[i - 1] === 'chat');
  const category = vault ? 'vault' : chatFile ? 'chat_file'
    : segments.some(segment => segment === 'chat' || segment === 'scheduled') ? 'chat_photo' : 'gallery_photo';
  return { clubId: segments[1], teamId, category };
}

export function photoScopeForPath(path: string): { clubId: string; teamId?: string; category: PhotoCategory } | null {
  const scope = uploadScopeForPath(path);
  if (scope?.category === 'gallery_photo' || scope?.category === 'chat_photo') return { ...scope, category: scope.category };
  return null;
}

async function readAllowance(ctx: FeatureBackendContext, clubId: string, teamId?: string) {
  const { connectLiveClubDomain } = await import('./domains');
  const { actor } = await connectLiveClubDomain(ctx.target, ctx.identity);
  const result = await actor.get_media_allowance(clubId, teamId ? [teamId] : []);
  if (!('Ok' in result)) throw new Error(UNAVAILABLE);
  return {
    isPro: result.Ok.premium,
    sharedFreeLimit: !result.Ok.premium && result.Ok.base_bytes === DEV_FREE_STORAGE_BYTES,
  };
}

export async function readLivePhotoAllowance(ctx: FeatureBackendContext, clubId: string, teamId?: string) {
  try {
    const { getLiveClubMediaUsage } = await import('./blobStoreUpload');
    const [allowance, media] = await Promise.all([
      readAllowance(ctx, clubId, teamId),
      getLiveClubMediaUsage(ctx.target, ctx.identity, clubId),
    ]);
    return { ...allowance, media };
  } catch (error) {
    console.warn('[media] photo allowance unavailable', error);
    throw new Error(UNAVAILABLE);
  }
}

export function assertPhotoAllowance(isPro: boolean, media: Record<string, ClubMediaUsage>, category: PhotoCategory, count = 1, sharedFreeLimit = false) {
  const rows = sharedFreeLimit ? [media.gallery_photo, media.chat_photo] : [media[category]];
  if (rows.some(row => !row || !Number.isSafeInteger(row.count) || row.count < 0) ||
      !Number.isSafeInteger(count) || count < 1) throw new Error(UNAVAILABLE);
  const used = rows.reduce((total, row) => total + row.count, 0);
  if (!isPro && used + count > MEDIA_PHOTO_CYCLE_LIMIT) {
    if (sharedFreeLimit) throw new Error(DEV_FREE_PHOTOS_FULL);
    throw new Error(category === 'gallery_photo'
      ? "You've used your 10 free photo uploads this cycle. Upgrade to Pro for unlimited uploads."
      : "You've used your 10 free chat photos this cycle. Upgrade to Pro for unlimited chat photos.");
  }
}

/** Fresh preflight only; the store still atomically enforces pending reservations. */
export async function checkLivePhotoUpload(ctx: FeatureBackendContext, path: string, count = 1, file?: { size: number; mime: string }) {
  const scope = uploadScopeForPath(path);
  if (!scope) return;
  if (scope.category === 'vault' || scope.category === 'chat_file') {
    if (file && opencloudEnvironment() === 'opencloud-dev') {
      const { sharedFreeLimit } = await readAllowance(ctx, scope.clubId, scope.teamId);
      if (sharedFreeLimit) throw new Error(DEV_FREE_FILES_REQUIRE_PRO);
    }
    return;
  }
  const { isPro, sharedFreeLimit, media } = await readLivePhotoAllowance(ctx, scope.clubId, scope.teamId);
  assertPhotoAllowance(isPro, media, scope.category, count, sharedFreeLimit);
  if (sharedFreeLimit && file) {
    if (!file.mime.startsWith('image/')) throw new Error("The Free plan supports photo uploads. Uploading videos requires Pro.");
    if (file.size > DEV_FREE_PHOTO_BYTES) throw new Error("Free photos can be up to 1 MiB after compression. Choose a smaller image.");
  }
}
