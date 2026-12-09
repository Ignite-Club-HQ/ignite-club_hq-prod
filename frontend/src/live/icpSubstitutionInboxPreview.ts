import type { FeatureBackendContext } from './featureRouter';
import type { IcpSubstitutionNotice } from './icpForegroundAlertPreview';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired, PRIVATE_PROFILE_DISPLAY_LIFETIME_MS } from './privateProfileSession';

type Preview = { pending: Promise<string | undefined>; text?: string; expiresAt: number };
const previews = new Map<string, Preview>();
const isVisible = () => typeof document !== 'undefined' && document.visibilityState === 'visible';
let previewReader: Promise<typeof import('./icpForegroundAlertPreview')> | undefined;

onPrivateProfileSessionRetired(() => previews.clear());
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  if (!isVisible()) previews.clear();
});

function keyFor(row: IcpSubstitutionNotice) {
  return JSON.stringify([row.user, row.id, row.club, row.kind, row.idempotency_key, Number(row.created_at_ms), row.related_id[0]]);
}

export function cachedIcpSubstitutionInboxPreview(row: IcpSubstitutionNotice) {
  const entry = isVisible() ? previews.get(keyFor(row)) : undefined;
  if (entry && entry.expiresAt > Date.now()) return entry.text;
}

export async function loadIcpSubstitutionInboxPreview(row: IcpSubstitutionNotice, ctx?: FeatureBackendContext) {
  if (!isVisible()) return;
  const key = keyFor(row);
  const existing = previews.get(key);
  if (existing && existing.expiresAt > Date.now()) return existing.pending;
  previews.delete(key);
  if (previews.size >= 24) previews.delete(previews.keys().next().value!);

  const session = capturePrivateProfileSession();
  const active = () => {
    session();
    if (!isVisible() || previews.get(key) !== entry) throw new Error('Substitution preview was retired');
  };
  previewReader ??= import('./icpForegroundAlertPreview').catch(error => {
    previewReader = undefined;
    throw error;
  });
  const pending = previewReader.then(async ({ readIcpSubstitutionNotice }) => {
    active();
    const read = (context: FeatureBackendContext) => readIcpSubstitutionNotice(context, row, active);
    const text = ctx ? await read(ctx) : await (await import('./featureRouter')).withFeatureBackend('notifications', {
      icp: read,
      supabase: () => undefined,
    }, { shared: 'person' });
    active();
    if (text) {
      entry.text = text;
      entry.expiresAt = Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS;
    }
    return text;
  }).catch(() => undefined).then(text => {
    if (!text && previews.get(key) === entry) previews.delete(key);
    return text;
  });
  const entry: Preview = { pending, expiresAt: Date.now() + PRIVATE_PROFILE_DISPLAY_LIFETIME_MS };
  previews.set(key, entry);
  return pending;
}

export function prefetchIcpSubstitutionInboxPreviews(ctx: FeatureBackendContext, rows: readonly (IcpSubstitutionNotice & { read: boolean })[]) {
  if (!isVisible()) return;
  // The header polls even when the bell is closed. Warm only new unread alerts
  // so a long inbox history doesn't cause background roster reads on each poll.
  const recent = Date.now() - 2 * 60_000;
  const candidates = rows.filter(row => row.kind === 'pitch_board_substitution' && !row.read && Number(row.created_at_ms) >= recent);
  for (const row of candidates.slice(0, 4)) void loadIcpSubstitutionInboxPreview(row, ctx);
}
