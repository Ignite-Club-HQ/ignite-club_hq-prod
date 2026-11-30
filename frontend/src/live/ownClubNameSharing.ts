import type { FeatureBackendContext } from './featureRouter';
import { connectLivePiiAccessControl } from './domains';
import { unwrapCandid } from './features/candid';
import { CLUB_NAME_SCHEME_PREFIX } from './piiVetKeys';
import { capturePrivateProfileSession } from './privateProfileSession';

export { ownNameShareProblem, type OwnNameShareProblem } from '@/lib/ownNameShareProblem';

export type OwnClubNameStatus = { clubId: string; shared: boolean; error?: unknown };

/** Owner-only check: which of the caller's clubs already hold the caller's
 * club-encrypted name copy. Reads only the caller's own records. */
export async function readOwnClubNameSharing(ctx: FeatureBackendContext): Promise<OwnClubNameStatus[]> {
  const active = capturePrivateProfileSession();
  const [{ getLiveMyRoleGrants }, { grantClubId }] = await Promise.all([
    import('./features/membership'), import('./crossGroupClubs'),
  ]);
  const grants = (await getLiveMyRoleGrants(ctx)) as unknown as Parameters<typeof grantClubId>[0][];
  active();
  const clubs = [...new Set(grants.map(grantClubId).filter((club): club is string => !!club))].slice(0, 100);
  if (!clubs.length) return [];
  const subject = ctx.identity.getPrincipal();
  const { actor } = await connectLivePiiAccessControl(ctx.target, ctx.identity);
  active();
  const originals = await unwrapCandid(actor.get_encrypted_pii_batch([subject.toText()], 'display_name', 'profile_display', 'Check own name sharing'), 'Read own saved name');
  active();
  const original = originals[0];
  if (!original) return clubs.map(clubId => ({ clubId, shared: false, error: new Error('Exact original private name required.') }));
  const bytes = Uint8Array.from(original.ciphertext);
  return Promise.all(clubs.map(async clubId => {
    try {
      const rows = await unwrapCandid(actor.read_private_club_name_lifecycle(subject, clubId, [bytes]), 'Check own club name copy');
      const row = rows[0];
      return { clubId, shared: !!row && row.master_key_id === `${CLUB_NAME_SCHEME_PREFIX}${clubId}` };
    } catch (error) {
      return { clubId, shared: false, error };
    }
  }));
}

/** Create any missing copies now (same owner-only path as the automatic one). */
export async function shareOwnNameWithClubsNow(ctx: FeatureBackendContext, name: string): Promise<void> {
  const [{ refreshPrivateOwnClubNames }, { getLiveMyRoleGrants }, { grantClubId }] = await Promise.all([
    import('./privateProfileNames'), import('./features/membership'), import('./crossGroupClubs'),
  ]);
  await refreshPrivateOwnClubNames(ctx, name, async () => {
    const grants = (await getLiveMyRoleGrants(ctx)) as unknown as Parameters<typeof grantClubId>[0][];
    return [...new Set(grants.map(grantClubId).filter((club): club is string => !!club))];
  });
}
