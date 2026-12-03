import { Principal } from '@icp-sdk/core/principal';
import { createEncryptedAudience, openEncryptedAudience } from './accountEncryptionContent';
import { getDevPiiWrappingKey } from './devPiiRecovery';
import { connectLiveClubDomain } from './domains';
import type { FeatureBackendContext } from './featureRouter';
import { unwrapCandid } from './features/candid';
import { opencloudEnvironment } from './opencloudEnvironment';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';

const pairs = new Map([
  ['him2v-zqaaa-aaac5-aadta-cai', { pii: 'ekzhk-jaaaa-aaac5-aadya-cai', store: 'glatt-niaaa-aaac5-aadvq-cai' }],
  ['ed2mw-7iaaa-aaac5-aadzq-cai', { pii: 'fjvom-5yaaa-aaac5-aad6q-cai', store: 'fsqsj-haaaa-aaac5-aad4a-cai' }],
]);

export function versionedClubAuthority(ctx: FeatureBackendContext): Principal | undefined {
  const { club_domain: authority, pii_access_control: pii } = ctx.target.canisterIds;
  if (opencloudEnvironment() !== 'opencloud-dev' || ctx.target.host !== 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net' ||
      !authority || !pii || pairs.get(authority)?.pii !== pii) return undefined;
  return Principal.fromText(authority);
}

export function versionedGalleryStore(ctx: FeatureBackendContext): string | undefined {
  const authority = versionedClubAuthority(ctx);
  const store = ctx.target.canisterIds.media_blob_store;
  return authority && pairs.get(authority.toText())?.store === store ? store : undefined;
}

type Kind = 'names' | 'photos';
type AudienceKey = Awaited<ReturnType<typeof openEncryptedAudience>>;
let pendingOpens = new WeakMap<FeatureBackendContext['identity'], Map<string, Promise<AudienceKey | null>>>();
onPrivateProfileSessionRetired(() => { pendingOpens = new WeakMap(); });

export async function connectVersionedClubAudience(ctx: FeatureBackendContext, id: string, kind: Kind, active: () => void) {
  const authority = versionedClubAuthority(ctx);
  if (!authority) throw new Error('Versioned club authority unavailable');
  const { actor, canisterId } = await connectLiveClubDomain(ctx.target, ctx.identity);
  active();
  if (canisterId.toText() !== authority.toText()) throw new Error('Club encryption authority changed');
  const scope = { club: id, kind: kind === 'names' ? { names: null } : { photos: null } };
  const cryptoScope = (epoch: bigint) => ({ authority, kind, id, epoch });
  const me = ctx.identity.getPrincipal();
  const recipient = { account: me.toText(), generation: 1n };

  function plan() {
    return unwrapCandid(actor.plan_versioned_club_audience(scope), 'Plan club encryption key');
  }

  async function open(epoch: bigint): Promise<AudienceKey | null> {
    active();
    const slot = JSON.stringify([ctx.target.host, authority.toText(), recipient.account, kind, id, epoch.toString()]);
    let pending = pendingOpens.get(ctx.identity);
    if (!pending) {
      pending = new Map();
      pendingOpens.set(ctx.identity, pending);
    }
    let work = pending.get(slot);
    if (!work) {
      const session = capturePrivateProfileSession();
      const requests = pending;
      work = (async () => {
        const [wrap] = await unwrapCandid(actor.read_versioned_club_audience(scope, epoch), 'Read authorised club key');
        session();
        if (!wrap) return null;
        if (wrap.epoch !== epoch) throw new Error('Club encryption epoch changed');
        const root = await (await getDevPiiWrappingKey(ctx)).unlock();
        session();
        const key = await openEncryptedAudience(cryptoScope(epoch), recipient, Uint8Array.from(wrap.ciphertext), root);
        session();
        return key;
      })().finally(() => requests.delete(slot));
      requests.set(slot, work);
    }
    const key = await work;
    active();
    return key;
  }

  async function current(prepared?: Awaited<ReturnType<typeof plan>>) {
    const proposal = prepared ?? await plan();
    active();
    let [epoch] = proposal.current;
    if (epoch === undefined) {
      if (!proposal.recipients.some(p => p.toText() === me.toText())) throw new Error('A current club roster manager must open the app to rotate the club key');
      const root = await getDevPiiWrappingKey(ctx);
      const recipients = proposal.recipients.map(p => ({ account: p.toText(), generation: 1n }));
      const wrapped = await createEncryptedAudience(cryptoScope(proposal.previous + 1n), recipients, await root.publicKey());
      active();
      const accepted = await unwrapCandid(actor.publish_versioned_club_audience(scope, proposal.previous,
        wrapped.sealed.map(item => ({ recipient: Principal.fromText(item.account), ciphertext: item.ciphertext }))), 'Publish rotated club key');
      active();
      epoch = accepted.epoch;
    }
    const key = await open(epoch);
    active();
    if (!key) throw new Error('Current club key unavailable');
    return { epoch, key };
  }

  return { plan, open, current };
}
