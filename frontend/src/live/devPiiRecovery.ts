import { VetKey, verifyBlsSignature, type DerivedPublicKey } from '@icp-sdk/vetkeys';
import type {
  PiiRecoveryNameProof, Scope, _SERVICE,
} from '@/lab/bindings/pii_access_control/declarations/pii_access_control.did.js';
import { AccountWrappingKey } from './accountWrappingKey';
import { devNativeVetKeySlot } from './devNativeVetKeyCache';
import { connectLivePiiAccessControl } from './domains';
import type { FeatureBackendContext } from './featureRouter';
import { candidOpt, unwrapCandid, type ActorCalls } from './features/candid';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';
import { opencloudEnvironment, prodVetKeyRecoveryEnabled } from './opencloudEnvironment';
import { baseProdPii, isAutomaticProdTarget } from './chatAuthorities';

const recoveryRelay = 'ekzhk-jaaaa-aaac5-aadya-cai';
const domain = 'ignite-opencloud-dev-pii-recovery-wrap-v1';
const knownRelays = new Set([recoveryRelay, 'fjvom-5yaaa-aaac5-aad6q-cai']);
const lookupDeadlineMs = 3_000;
const wrapSize = 84; // The vetted SDK's versioned AES-GCM envelope for 48 key bytes.

type WrapActor = ActorCalls<_SERVICE, 'read_dev_pii_recovery_wrap' | 'save_dev_pii_recovery_wrap'>;
type Identity = FeatureBackendContext['identity'];
let roots = new WeakMap<Identity, Map<string, Promise<AccountWrappingKey>>>();
onPrivateProfileSessionRetired(() => { roots = new WeakMap(); });

function withDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: number | undefined;
  return Promise.race([
    work,
    new Promise<T>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('PII recovery lookup timed out')), lookupDeadlineMs);
    }),
  ]).finally(() => window.clearTimeout(timer));
}

/** Shared PII root for native recovery and the DEV versioned format. */
function devRecoveryAuthority(ctx: FeatureBackendContext): string | undefined {
  if (opencloudEnvironment() !== 'opencloud-dev' || ctx.target.host !== 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net' ||
      ctx.target.canisterIds.identity_access !== 'h5lly-yyaaa-aaac5-aadqq-cai' ||
      !knownRelays.has(ctx.target.canisterIds.pii_access_control) || ctx.identity.getPrincipal().isAnonymous()) {
    return undefined;
  }
  return recoveryRelay;
}

export function piiRecoveryAuthority(ctx: FeatureBackendContext) {
  return prodVetKeyRecoveryEnabled() && isAutomaticProdTarget(ctx.target) && !ctx.identity.getPrincipal().isAnonymous()
    ? baseProdPii : devRecoveryAuthority(ctx);
}

export function getDevPiiWrappingKey(ctx: FeatureBackendContext) {
  if (!devRecoveryAuthority(ctx)) throw new Error('DEV PII recovery authority unavailable');
  return getPiiWrappingKey(ctx);
}

export function getPiiWrappingKey(ctx: FeatureBackendContext) {
  const rootRelay = piiRecoveryAuthority(ctx);
  if (!rootRelay) throw new Error('PII recovery authority unavailable');
  const slot = devNativeVetKeySlot(ctx.identity, ctx.target, rootRelay, { kind: 'pii-recovery' });
  const activeRoots = roots.get(ctx.identity) ?? new Map<string, Promise<AccountWrappingKey>>();
  roots.set(ctx.identity, activeRoots);
  const promise = activeRoots.get(rootRelay);
  if (promise) return promise;
  const pending = connectLivePiiAccessControl({
    ...ctx.target, canisterIds: { ...ctx.target.canisterIds, pii_access_control: rootRelay },
  }, ctx.identity).then(({ actor, canisterId }) => {
    if (canisterId.toText() !== rootRelay) throw new Error('PII recovery authority changed');
    return new AccountWrappingKey({
      publicKey: () => actor.get_dev_pii_recovery_public_key(),
      derive: transport => actor.get_dev_pii_recovery_vetkey(transport),
    }, ctx.identity.getPrincipal(), 'PII recovery', slot);
  });
  activeRoots.set(rootRelay, pending);
  void pending.catch(() => { if (activeRoots.get(rootRelay) === pending) activeRoots.delete(rootRelay); });
  return pending;
}

/** Portable, account-owned copies of already authorised legacy PII keys.
 * The owning relay checks the exact subject/audience before releasing a wrap. */
export function devPiiRecovery(
  ctx: FeatureBackendContext, relay: string, actor: WrapActor, scope: Scope, input: Uint8Array,
  verification: () => Promise<DerivedPublicKey>, proof?: PiiRecoveryNameProof,
) {
  const rootRelay = piiRecoveryAuthority(ctx);
  if (!rootRelay || ctx.target.canisterIds.pii_access_control !== relay) return undefined;
  const slot = devNativeVetKeySlot(ctx.identity, ctx.target, rootRelay, { kind: 'pii-recovery' });
  if (!slot) return undefined;
  const active = capturePrivateProfileSession();
  const owner = ctx.identity.getPrincipal().toText();
  const wrapDomain = rootRelay === baseProdPii ? 'ignite-opencloud-prod-pii-recovery-wrap-v1' : domain;
  const data = JSON.stringify([ctx.target.host, rootRelay, relay, owner, Array.from(input)]);
  let available = false;

  async function keyMaterial() {
    await slot.assertActive?.();
    active();
    const root = await getPiiWrappingKey(ctx);
    const material = await (await root.unlock()).asDerivedKeyMaterial();
    active();
    return material;
  }

  return {
    async restore(): Promise<VetKey | undefined> {
      try {
        const rows = await withDeadline(unwrapCandid(actor.read_dev_pii_recovery_wrap(scope, candidOpt(proof)), 'Read PII key copy'));
        active();
        available = true;
        if (!rows.length) return undefined;
        const ciphertext = Uint8Array.from(rows[0]);
        if (ciphertext.length !== wrapSize) return undefined;
        const [material, verifier] = await Promise.all([keyMaterial(), verification()]);
        const bytes = await material.decryptMessage(ciphertext, wrapDomain, data);
        try {
          await slot.assertActive?.();
          active();
          if (bytes.length === 48 && verifyBlsSignature(verifier, input, bytes)) return VetKey.deserialize(bytes);
        } finally {
          bytes.fill(0);
        }
      } catch { /* An absent, denied or damaged copy uses the ordinary authorised relay. */ }
    },
    async save(key: VetKey): Promise<void> {
      if (!available) return;
      try {
        const material = await keyMaterial();
        const bytes = Uint8Array.from(key.serialize());
        let ciphertext: Uint8Array;
        try { ciphertext = await material.encryptMessage(bytes, wrapDomain, data); }
        finally { bytes.fill(0); }
        await slot.assertActive?.();
        active();
        await actor.save_dev_pii_recovery_wrap(scope, candidOpt(proof), ciphertext);
      } catch { /* An optional recovery copy must not hold up a PII read. */ }
    },
  };
}
