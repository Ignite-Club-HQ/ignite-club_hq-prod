import { Principal } from '@icp-sdk/core/principal';
import type { FeatureBackendContext } from './featureRouter';
import { connectLiveIdentityAccessClientWithIdentity } from './identityAccess';
import { hydratePrivateProfileNames } from './privateProfileNames';

type Options = NonNullable<Parameters<typeof hydratePrivateProfileNames>[2]>;

function senderPrincipal(id: string): Principal | undefined {
  const text = id.startsWith('principal:') ? id.slice('principal:'.length) : id;
  try {
    const parsed = Principal.fromText(text);
    if (!parsed.isAnonymous() && parsed.toText() === text && text !== 'aaaaa-aa') return parsed;
  } catch { /* Account IDs are not signed sender aliases. */ }
}

/** Only missing chat senders reach this reader. Identity binds the alias and
 * opaque reference to one active account; PII still validates the original
 * owner's display-name reference and the exact club before any decryption. */
export async function readLinkedClubProfileNames(
  ctx: FeatureBackendContext, ids: readonly string[], options: Options, active: () => void,
) {
  const audience = options.audience;
  if (audience?.kind !== 'club' || !ids.length) return [];
  const requested = new Map<string, { principal: Principal; ids: string[] }>();
  for (const id of ids) {
    const principal = senderPrincipal(id);
    if (!principal) continue;
    const key = principal.toText();
    const existing = requested.get(key);
    if (existing) existing.ids.push(id);
    else requested.set(key, { principal, ids: [id] });
  }
  if (!requested.size) return [];

  const subjects = [...requested.values()].map(value => value.principal);
  try {
    const { client } = await connectLiveIdentityAccessClientWithIdentity(ctx.target, ctx.identity);
    try {
      const read = async () => {
        active();
        const rows = await client.readClubLinkedProfileRefs(audience.authority, audience.resource, subjects);
        active();
        const bySender = new Map(rows.map(row => [row.principal.toText(), row]));
        if (bySender.size !== rows.length || [...bySender.keys()].some(id => !requested.has(id))) {
          throw new Error('Invalid linked club display reply.');
        }
        return bySender;
      };
      const opening = await read();
      if (!opening.size) return [];

      // The Candid principal identifies the message sender. The embedded
      // reference identifies the independently authorized encryption owner.
      const rows = [...opening].flatMap(([sender, row]) => row.display_name.startsWith('pii-display-name:v1:')
        ? [{ sender, display_name: row.display_name, avatar_ref: row.avatar_ref }] : []);
      if (!rows.length) return [];
      const hydrated = await hydratePrivateProfileNames(ctx, rows, options);
      active();
      const closing = await read();
      return hydrated.flatMap(row => {
        const initial = opening.get(row.sender);
        const current = closing.get(row.sender);
        const sender = requested.get(row.sender);
        if (!initial || !current || !sender || current.account_id !== initial.account_id ||
          current.display_name !== initial.display_name || current.avatar_ref[0] !== initial.avatar_ref[0]) return [];
        return sender.ids.map(id => ({
          account_id: id, display_name: row.display_name, avatar_ref: row.avatar_ref,
        }));
      });
    } finally {
      client.dispose();
    }
  } catch {
    // A denied or unavailable linked profile must not blank the regular
    // rows already authorized by the same club. Cancellation still escapes.
    active();
    return [];
  }
}
