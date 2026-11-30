import { withFeatureBackend, type FeatureBackendContext } from './featureRouter';
import { onPrivateProfileSessionRetired } from './privateProfileSession';
import { capturePrivateProfileSession } from './privateProfileSession';
import { readRelationshipProfiles } from './relationshipProfileRead';
import { privateClubNameDisplaysEnabled } from './privateClubNameDisplayMode';
import { clubNameDisplaysActive } from './devCrossGroupTeamNameRoute';

const PRIVATE_PREFIX = 'pii-display-name:';
const BATCH = 25;
const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 1000;

/** Memory-only, club-scoped unlocked names. Never enters the shared,
 * audience-agnostic profile cache; dropped when the private session retires. */
const remembered = new Map<string, { name: string; at: number }>();
const inFlight = new Map<string, ReturnType<typeof readClubProfiles>>();
onPrivateProfileSessionRetired(() => { remembered.clear(); inFlight.clear(); });

async function readClubProfiles(ctx: FeatureBackendContext, clubId: string, ids: string[]) {
  const sessionActive = capturePrivateProfileSession();
  const identity = ctx.identity;
  const rows = await withFeatureBackend('membership', {
    supabase: async () => { throw new Error('Club names require Internet Identity.'); },
    icp: async owner => {
      if (owner.identity !== identity) throw new Error('Club name reader identity changed.');
      return readRelationshipProfiles(owner, ids, { kind: 'club', resource: clubId });
    },
  }, { clubId });
  sessionActive();
  return rows;
}

const key = (caller: string, clubId: string, id: string) => `${caller}|${clubId}|${id}`;

function recall(caller: string, clubId: string, id: string): string | undefined {
  const hit = remembered.get(key(caller, clubId, id));
  if (!hit) return undefined;
  if (Date.now() - hit.at > TTL_MS) { remembered.delete(key(caller, clubId, id)); return undefined; }
  return hit.name;
}

function remember(caller: string, clubId: string, id: string, name: string) {
  if (remembered.size >= MAX_ENTRIES) {
    const oldest = remembered.keys().next().value;
    if (oldest) remembered.delete(oldest);
  }
  remembered.set(key(caller, clubId, id), { name, at: Date.now() });
}

export function isPrivateNameReference(value: string | null | undefined): boolean {
  return !!value?.startsWith(PRIVATE_PREFIX);
}

/**
 * Unlock other people's protected names through the exact club they share
 * with the caller. The club's owning service and the PII verifier still
 * authorize every person; a refused person simply stays unnamed (split
 * batches isolate them) instead of blanking everyone else.
 */
export async function unlockClubScopedNames(
  ctx: FeatureBackendContext, clubId: string, ids: readonly string[], signal?: AbortSignal,
  onUnavailable?: (id: string, error: unknown) => void,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (signal?.aborted) return out;
  const activeSession = capturePrivateProfileSession();
  const caller = JSON.stringify([ctx.identity.getPrincipal().toText(), ctx.target]);
  const wanted: string[] = [];
  for (const id of new Set(ids)) {
    const hit = recall(caller, clubId, id);
    if (hit) out.set(id, hit); else wanted.push(id);
  }
  if (!wanted.length || !clubId) return out;
  // Hold per-person refusals until the app-admin fallback has had its turn,
  // so a name it resolves never shows a stale "unavailable" reason.
  const unavailable = new Map<string, unknown>();
  const report = (id: string, error: unknown) => { unavailable.set(id, error); };
  const clubNamesOn = privateClubNameDisplaysEnabled() || clubNameDisplaysActive(ctx.target);
  const readChunk = async (chunk: string[], depth: number): Promise<void> => {
    if (!chunk.length || signal?.aborted) return;
    try {
      const slot = JSON.stringify([caller, clubId, [...chunk].sort()]);
      let pending = inFlight.get(slot);
      if (!pending) {
        // Share only overlapping authorized reads. A cancelled picker cannot
        // cancel another screen's warm-up or publish a late result itself.
        pending = readClubProfiles(ctx, clubId, chunk);
        inFlight.set(slot, pending);
        const release = () => { if (inFlight.get(slot) === pending) inFlight.delete(slot); };
        void pending.then(release, release);
      }
      const rows = await pending;
      activeSession();
      if (signal?.aborted) return;
      for (const row of rows) {
        const name = row.display_name;
        if (name && !isPrivateNameReference(name) && chunk.includes(row.account_id)) {
          out.set(row.account_id, name);
          remember(caller, clubId, row.account_id, name);
        } else if (chunk.includes(row.account_id)) {
          const error = 'name_error' in row ? row.name_error : 'No name saved on profile.';
          console.warn('Club-scoped name read unavailable', error);
          report(row.account_id, error);
        }
      }
      for (const id of chunk) {
        if (!rows.some(row => row.account_id === id)) report(id, 'No sign-in profile found.');
      }
    } catch (error) {
      if (signal?.aborted) return;
      // One person outside this club refuses the whole batch; isolate them.
      if (chunk.length === 1 || depth > 6) {
        console.warn('Club-scoped name read unavailable', error);
        chunk.forEach(id => report(id, error));
        return;
      }
      const mid = Math.ceil(chunk.length / 2);
      await Promise.all([readChunk(chunk.slice(0, mid), depth + 1), readChunk(chunk.slice(mid), depth + 1)]);
    }
  };

  // Bound concurrency to two batches so larger rosters do not serialize
  // every authorized read or flood the owning canister.
  if (clubNamesOn) for (let i = 0; i < wanted.length && !signal?.aborted; i += BATCH * 2) {
    await Promise.all([
      readChunk(wanted.slice(i, i + BATCH), 0),
      readChunk(wanted.slice(i + BATCH, i + BATCH * 2), 0),
    ]);
  }
  const missing = wanted.filter(id => !out.has(id));
  if (missing.length && !signal?.aborted) {
    try {
      const { unlockNamesAsAppAdmin } = await import('./adminNameFallback');
      const admin = await unlockNamesAsAppAdmin(ctx, missing, signal, (id, error) => { if (!unavailable.has(id)) report(id, error); });
      activeSession();
      for (const [id, name] of admin) {
        out.set(id, name);
        unavailable.delete(id);
        remember(caller, clubId, id, name);
      }
    } catch (error) {
      if (!signal?.aborted) console.warn('App-admin name fallback unavailable', error);
    }
  }
  if (!signal?.aborted) for (const [id, error] of unavailable) if (!out.has(id)) onUnavailable?.(id, error);
  return out;
}

/** Test-only reset. */
export function __resetClubScopedNames() { remembered.clear(); inFlight.clear(); myClubs.clear(); }

const MAX_FALLBACK_CLUBS = 12;
const myClubs = new Map<string, { ids: string[]; at: number }>();
onPrivateProfileSessionRetired(() => myClubs.clear());

async function callerClubIds(ctx: FeatureBackendContext): Promise<string[]> {
  const caller = ctx.identity.getPrincipal().toText();
  const hit = myClubs.get(caller);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.ids;
  const { getLiveMyRoleGrants } = await import('./features/membership');
  const { grantClubId } = await import('./crossGroupClubs');
  const grants = (await getLiveMyRoleGrants(ctx)) as unknown as Parameters<typeof grantClubId>[0][];
  const ids = [...new Set(grants.map(grantClubId).filter((c): c is string => !!c))].slice(0, MAX_FALLBACK_CLUBS);
  myClubs.set(caller, { ids, at: Date.now() });
  return ids;
}

/**
 * For screens that span clubs (leaderboards, admin lists, settings): try each
 * of the caller's own clubs until every person is named. Each club still
 * authorizes each person; people sharing no club with the caller stay unnamed.
 */
export async function unlockNamesThroughMyClubs(
  ctx: FeatureBackendContext, ids: readonly string[], signal?: AbortSignal,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let pending = [...new Set(ids)];
  if (!pending.length) return out;
  const clubs = await callerClubIds(ctx).catch(() => [] as string[]);
  for (const clubId of clubs) {
    if (!pending.length || signal?.aborted) break;
    const found = await unlockClubScopedNames(ctx, clubId, pending, signal).catch(() => new Map<string, string>());
    for (const [id, name] of found) out.set(id, name);
    pending = pending.filter(id => !out.has(id));
  }
  return out;
}
