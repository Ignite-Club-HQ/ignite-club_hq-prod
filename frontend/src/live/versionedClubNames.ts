import type { Principal } from '@icp-sdk/core/principal';
import { connectLivePiiAccessControl } from './domains';
import type { FeatureBackendContext } from './featureRouter';
import { unwrapCandid } from './features/candid';
import type { PrivateProfileAudience } from './privateProfileAudience';
import { connectVersionedClubAudience, versionedClubAuthority } from './versionedClubAudience';

export function versionedClubNameScope(ctx: FeatureBackendContext, club: string): PrivateProfileAudience | undefined {
  if (import.meta.env.IGNITE_LIVE_DEV_VERSIONED_NAMES !== '1') return undefined;
  const authority = versionedClubAuthority(ctx);
  if (!authority) return undefined;
  return { kind: 'club', resource: club, authority, profile_revision: 0n };
}

function nameRecord(subject: Principal, epoch: bigint) {
  return { id: subject.toText(), author: subject, purpose: 'name' as const, revision: epoch };
}

export async function readVersionedClubNames(
  ctx: FeatureBackendContext, subjects: string[], audience: PrivateProfileAudience, active: () => void,
): Promise<Map<string, string>> {
  const [keys, { actor }] = await Promise.all([
    connectVersionedClubAudience(ctx, audience.resource, 'names', active),
    connectLivePiiAccessControl(ctx.target, ctx.identity),
  ]);
  active();
  const rows = await unwrapCandid(actor.read_versioned_club_names(subjects, audience), 'Read versioned club names');
  active();
  const out = new Map<string, string>();
  const seen = new Set<string>();
  const opened = new Map<bigint, Awaited<ReturnType<typeof keys.open>>>();
  for (const row of rows) {
    const id = row.subject.toText();
    if (!subjects.includes(id) || seen.has(id) || row.epoch <= 0n) throw new Error('Unexpected versioned club name');
    seen.add(id);
    if (!opened.has(row.epoch)) opened.set(row.epoch, await keys.open(row.epoch));
    const key = opened.get(row.epoch);
    if (!key) continue; // A member added later has no historical wrap.
    active();
    const bytes = await key.decrypt(nameRecord(row.subject, row.epoch), Uint8Array.from(row.ciphertext));
    try { active(); out.set(id, new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    finally { bytes.fill(0); }
  }
  return out;
}

/** Publish an owner-authored name under the current club key. Existing
 * roster-authorised staff can rotate; all current members can use it. */
export async function saveVersionedClubName(
  ctx: FeatureBackendContext, audience: PrivateProfileAudience, original: Uint8Array, name: string, active: () => void,
): Promise<void> {
  const [keys, { actor }] = await Promise.all([
    connectVersionedClubAudience(ctx, audience.resource, 'names', active),
    connectLivePiiAccessControl(ctx.target, ctx.identity),
  ]);
  active();
  const me = ctx.identity.getPrincipal();
  const plan = await keys.plan();
  active();
  const [current] = plan.current;
  if (current !== undefined) {
    const rows = await unwrapCandid(actor.read_versioned_club_names([me.toText()], audience), 'Check saved club name');
    active();
    if (rows.some(row => row.subject.toText() === me.toText() && row.epoch === current)) return;
  }
  const { epoch, key } = await keys.current(plan);
  const bytes = new TextEncoder().encode(name);
  let ciphertext: Uint8Array;
  try { ciphertext = await key.encrypt(nameRecord(me, epoch), bytes); }
  finally { bytes.fill(0); }
  active();
  await unwrapCandid(actor.save_versioned_club_name(audience, epoch, original, ciphertext), 'Save versioned club name');
  active();
}
