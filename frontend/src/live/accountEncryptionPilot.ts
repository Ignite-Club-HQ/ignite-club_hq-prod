import { DerivedPublicKey, EncryptedVetKey, TransportSecretKey, VetKey, verifyBlsSignature } from '@icp-sdk/vetkeys';
import type { Principal } from '@icp-sdk/core/principal';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import type { DeviceChange, DeviceChangeProof, MyEncryptionDevices, _SERVICE as IdentityService } from '@/lab/bindings/identity_access/declarations/identity_access.did.js';
import type { EncryptionUnlockProof, _SERVICE as PiiService } from '@/lab/bindings/pii_access_control/declarations/pii_access_control.did.js';
import { idlFactory as identityIdl } from '@/lab/bindings/identity_access/declarations/identity_access.did.js';
import type { FeatureBackendContext } from './featureRouter';
import { unwrapCandid } from './features/candid';
import { createLiveActor } from './icpAgent';
import { connectLivePiiAccessControl } from './domains';
import { opencloudEnvironment, opencloudPinnedTarget } from './opencloudEnvironment';
import { capturePrivateProfileSession, onPrivateProfileSessionRetired } from './privateProfileSession';
import type { DeviceVaultMaterial, EncryptionVaultScope } from './accountEncryptionDeviceVault';
import { installProtectedPiiDeviceVault, retireProtectedPiiDeviceVault } from './protectedPiiDeviceCache';

const encoder = new TextEncoder();
type Signer = Pick<Ed25519KeyIdentity, 'getPublicKey' | 'sign'>;
type ActorCalls<Service, Name extends keyof Service> = {
  [Key in Name]: Service[Key] extends (...args: infer Args) => infer Result ? (...args: Args) => Result : never;
};
type Identity = ActorCalls<IdentityService, 'read_my_encryption_devices' | 'change_my_encryption_devices'>;
type Relay = ActorCalls<PiiService, 'get_account_unlock_verification_key' | 'get_account_unlock_vetkey'>;
type Scope = { identity: Principal; relay: Principal; principal: Principal };

// The same versioned framing is used by identity_access::encryption_devices.
function frame(fields: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(fields.reduce((total, field) => total + 2 + field.length, 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const field of fields) {
    if (field.length > 65_535) throw new Error('Encryption device proof field is too large');
    view.setUint16(offset, field.length);
    bytes.set(field, offset + 2);
    offset += field.length + 2;
  }
  return bytes;
}

function counterBytes(counter: bigint): Uint8Array {
  if (counter < 0n || counter > 0xffff_ffff_ffff_ffffn) throw new Error('Invalid device proof counter');
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, counter);
  return bytes;
}

function expiresSoon(): bigint { return BigInt(Math.floor(Date.now() / 1000) + 90); }

function devicePublicKey(signer: Signer): Uint8Array {
  return signer.getPublicKey().toRaw();
}

function changeBytes(change: DeviceChange): Uint8Array {
  if ('Initialize' in change) return frame([encoder.encode('initialize'), Uint8Array.from(change.Initialize.device), Uint8Array.from(change.Initialize.recovery_key)]);
  if ('Add' in change) return frame([encoder.encode('add'), Uint8Array.from(change.Add.device)]);
  if ('Revoke' in change) return frame([encoder.encode('revoke'), Uint8Array.from(change.Revoke.device)]);
  if ('Recover' in change) return frame([encoder.encode('recover'), Uint8Array.from(change.Recover.device), Uint8Array.from(change.Recover.new_recovery_key)]);
  return frame([encoder.encode('rotate-recovery'), Uint8Array.from(change.RotateRecovery.new_recovery_key)]);
}

export function deviceChangeMessage(scope: Scope, accountId: string, pilotRevision: bigint, proof: Omit<DeviceChangeProof, 'signature' | 'device_signature'>): Uint8Array {
  return frame([encoder.encode('ignite-dev-encryption-device-change-v1'), scope.identity.toUint8Array(), scope.principal.toUint8Array(), encoder.encode(accountId),
    counterBytes(pilotRevision), counterBytes(proof.revision), counterBytes(proof.expires_at), changeBytes(proof.change), Uint8Array.from(proof.signer)]);
}

export function accountUnlockMessage(scope: Scope, accountId: string, pilotRevision: bigint, transport: Uint8Array, proof: Omit<EncryptionUnlockProof, 'signature'>): Uint8Array {
  return frame([encoder.encode('ignite-dev-encryption-unlock-v1'), scope.identity.toUint8Array(), scope.relay.toUint8Array(), scope.principal.toUint8Array(),
    encoder.encode(accountId), counterBytes(pilotRevision), counterBytes(proof.revision), counterBytes(proof.generation), Uint8Array.from(proof.device),
    counterBytes(proof.counter), counterBytes(proof.expires_at), transport]);
}

export function accountUnlockInput(accountId: string, generation: bigint): Uint8Array {
  if (!accountId || accountId.includes('\u001f') || generation < 1n) throw new Error('Invalid encryption account scope');
  return encoder.encode(`${accountId}\u001f${generation}`);
}

/** Account-scoped in-memory client. Its owner retires it on logout, environment
 * changes and permission notifications. A single device signer can unlock
 * independently shared content keys without deriving per content item. */
export class AccountEncryptionPilot {
  private state?: MyEncryptionDevices;
  private pendingState?: Promise<MyEncryptionDevices>;
  private verification?: Promise<DerivedPublicKey>;
  private readonly keys = new Map<bigint, Promise<VetKey>>();
  private relayQueue: Promise<void> = Promise.resolve();
  private counter = 0n;
  private closed = false;
  private readonly stopListening: () => void;

  constructor(private readonly scope: Scope, private readonly identity: Identity, private readonly relay: Relay,
    private readonly assertActive: () => void, listenForRetirement = onPrivateProfileSessionRetired) {
    this.stopListening = listenForRetirement(() => this.close());
  }

  close(): void {
    this.closed = true;
    this.state = undefined;
    this.pendingState = undefined;
    this.verification = undefined;
    this.relayQueue = Promise.resolve();
    this.keys.clear();
    this.stopListening();
  }

  private active(): void {
    this.assertActive();
    if (this.closed) throw new Error('Encryption account session ended');
  }

  refresh(): Promise<MyEncryptionDevices> {
    this.active();
    if (this.pendingState) return this.pendingState;
    const pending = unwrapCandid(this.identity.read_my_encryption_devices(), 'Read encryption devices').then(state => {
      this.active();
      if (this.state?.account_id !== state.account_id || this.state.pilot_revision !== state.pilot_revision ||
          this.state.registry.revision !== state.registry.revision) this.keys.clear();
      this.state = state;
    return state;
    }).catch(error => {
      this.keys.clear();
      this.state = undefined;
      throw error;
    }).finally(() => { if (this.pendingState === pending) this.pendingState = undefined; });
    this.pendingState = pending;
    return pending;
  }

  async change(change: DeviceChange, signer: Signer, newDevice?: Signer): Promise<void> {
    const state = await this.refresh();
    const proof = { revision: state.registry.revision, expires_at: expiresSoon(), change, signer: devicePublicKey(signer) };
    const transcript = deviceChangeMessage(this.scope, state.account_id, state.pilot_revision, proof);
    const signature = await signer.sign(transcript);
    const device_signature: DeviceChangeProof['device_signature'] = newDevice ? [await newDevice.sign(transcript)] : [];
    await this.commitDeviceChange({ ...proof, signature, device_signature });
  }

  async requestDeviceApproval(device: Signer, approver: Uint8Array): Promise<DeviceApproval> {
    const state = await this.refresh();
    if (!this.enrolledDevice(state, approver)) throw new Error('Choose a trusted device for this sign-in');
    const publicKey = devicePublicKey(device);
    const proof = { revision: state.registry.revision, expires_at: expiresSoon(), change: { Add: { device: publicKey } }, signer: approver };
    const signature = await device.sign(deviceChangeMessage(this.scope, state.account_id, state.pilot_revision, proof));
    this.active();
    return { device: publicKey, approver, revision: proof.revision, expiresAt: proof.expires_at, signature };
  }

  async approveDevice(request: DeviceApproval, signer: Signer): Promise<void> {
    const state = await this.refresh();
    const signerKey = devicePublicKey(signer);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (!this.enrolledDevice(state, signerKey) || !sameBytes(signerKey, request.approver) ||
        request.revision !== state.registry.revision || request.expiresAt <= now || request.expiresAt > now + 120n) {
      throw new Error('This device approval request has expired or names a different device');
    }
    const proof = { revision: request.revision, expires_at: request.expiresAt, change: { Add: { device: request.device } }, signer: request.approver };
    const message = deviceChangeMessage(this.scope, state.account_id, state.pilot_revision, proof);
    if (!Ed25519KeyIdentity.verify(request.signature, message, request.device)) throw new Error('Invalid device approval request');
    await this.commitDeviceChange({ ...proof, signature: await signer.sign(message), device_signature: [request.signature] });
  }

  private async commitDeviceChange(proof: DeviceChangeProof): Promise<void> {
    this.active();
    retireProtectedPiiDeviceVault();
    this.keys.clear();
    this.state = undefined;
    await unwrapCandid(this.identity.change_my_encryption_devices(proof), 'Update encryption devices');
    this.active();
    await this.refresh();
  }

  publicKey(): Promise<DerivedPublicKey> {
    this.active();
    if (!this.verification) {
      const pending = unwrapCandid(this.relay.get_account_unlock_verification_key(), 'Get encryption verification key')
        .then(bytes => { this.active(); return DerivedPublicKey.deserialize(Uint8Array.from(bytes)); });
      this.verification = pending;
      void pending.catch(() => { if (this.verification === pending) this.verification = undefined; });
    }
    return this.verification;
  }

  async deviceVaultScope(): Promise<EncryptionVaultScope> {
    const { account_id } = this.state ?? await this.refresh();
    this.active();
    return { identity: this.scope.identity.toText(), relay: this.scope.relay.toText(), principal: this.scope.principal.toText(), account: account_id };
  }

  /** Only repopulates the in-memory cache after a fresh, authorized registry
   * read. An old generation can never become this device's active key. */
  async restoreDeviceVault(material: DeviceVaultMaterial): Promise<Signer> {
    try {
      const state = await this.refresh();
      const signer = Ed25519KeyIdentity.generate(material.signerSeed);
      if (!this.enrolledDevice(state, devicePublicKey(signer))) throw new Error('Saved encryption device has been revoked');
      this.active();
      if (material.generation === state.registry.key_generation && material.serializedUnlock.length) {
        const verification = await this.publicKey();
        this.active();
        if (this.state !== state || !verifyBlsSignature(verification, accountUnlockInput(state.account_id, material.generation), material.serializedUnlock)) {
          throw new Error('Saved encryption account key could not be verified');
        }
        this.keys.set(material.generation, Promise.resolve(VetKey.deserialize(material.serializedUnlock)));
      }
      return signer;
    } finally {
      material.signerSeed.fill(0);
      material.serializedUnlock.fill(0);
    }
  }

  private enrolledDevice(state: MyEncryptionDevices, device: Uint8Array) {
    return state.registry.devices.find(entry => entry.enrolled_by.compareTo(this.scope.principal) === 'eq' && sameBytes(entry.public_key, device));
  }

  async prepareDeviceVault(seed: Uint8Array): Promise<DeviceVaultMaterial> {
    const state = await this.refresh();
    const signer = Ed25519KeyIdentity.generate(seed);
    const key = await this.unlock(signer, state.registry.key_generation);
    this.active();
    if (this.state !== state) throw new Error('Encryption permissions changed');
    return { signerSeed: Uint8Array.from(seed), serializedUnlock: key.serialize(), generation: state.registry.key_generation };
  }

  /** Install the cache only after the user used or saved a protected vault. */
  async enablePiiDeviceCache(signer: Signer): Promise<void> {
    const state = this.state ?? await this.refresh();
    const key = await this.unlock(signer, state.registry.key_generation);
    const raw = Uint8Array.from(key.deriveSymmetricKey('ignite-dev-protected-pii-v2', 32));
    try {
      const wrappingKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      this.active();
      if (this.state !== state) throw new Error('Encryption permissions changed');
      const authority = this.identity;
      const active = this.assertActive;
      const principal = this.scope.principal.toText();
      const device = devicePublicKey(signer);
      installProtectedPiiDeviceVault({ principal, account: state.account_id, generation: state.registry.key_generation, key: wrappingKey,
        authorize: async () => {
          active();
          const latest = await unwrapCandid(authority.read_my_encryption_devices(), 'Verify saved device');
          active();
          return latest.account_id === state.account_id && latest.pilot_revision === state.pilot_revision && latest.registry.key_generation === state.registry.key_generation &&
            latest.registry.devices.some(row => row.enrolled_by.toText() === principal && sameBytes(row.public_key, device));
        } });
    } finally { raw.fill(0); }
  }

  async unlock(signer: Signer, generation?: bigint): Promise<VetKey> {
    const state = this.state ?? await this.refresh();
    const current = generation ?? state.registry.key_generation;
    const device = devicePublicKey(signer);
    const enrolled = this.enrolledDevice(state, device);
    this.active();
    if (!enrolled || current < 1n || current > state.registry.key_generation) throw new Error('Trusted encryption device required');
    let request = this.keys.get(current);
    if (!request) {
      const currentRequest = () => {
        if (this.keys.get(current) !== pending) throw new Error('Encryption permissions changed');
      };
      const pending: Promise<VetKey> = this.relayQueue.then(() => {
        currentRequest();
        return this.derive(state, current, device, enrolled.unlock_counter, signer, currentRequest);
      }).then(key => {
        currentRequest();
        return key;
      });
      this.keys.set(current, pending);
      this.relayQueue = pending.then(() => undefined, () => undefined);
      void pending.catch(() => { if (this.keys.get(current) === pending) this.keys.delete(current); });
      request = pending;
    }
    const key = await request;
    this.active();
    if (this.keys.get(current) !== request) throw new Error('Encryption permissions changed');
    return key;
  }

  private async derive(state: MyEncryptionDevices, generation: bigint, device: Uint8Array, lastCounter: bigint,
    signer: Signer, currentRequest: () => void): Promise<VetKey> {
    const verification = await this.publicKey();
    this.active();
    const transport = TransportSecretKey.random();
    const publicTransport = transport.publicKeyBytes();
    this.counter = (this.counter > lastCounter ? this.counter : lastCounter) + 1n;
    const proof = { revision: state.registry.revision, generation, device, counter: this.counter, expires_at: expiresSoon() };
    const signature = await signer.sign(accountUnlockMessage(this.scope, state.account_id, state.pilot_revision, publicTransport, proof));
    this.active();
    currentRequest();
    const result = await unwrapCandid(this.relay.get_account_unlock_vetkey(publicTransport, { ...proof, signature }), 'Unlock encryption account');
    this.active();
    currentRequest();
    if (result.account_id !== state.account_id) throw new Error('Encryption account changed');
    return EncryptedVetKey.deserialize(Uint8Array.from(result.encrypted_key))
      .decryptAndVerify(transport, verification, accountUnlockInput(result.account_id, generation));
  }
}

export type DeviceApproval = { device: Uint8Array; approver: Uint8Array; revision: bigint; expiresAt: bigint; signature: Uint8Array };

export function sameBytes(a: Uint8Array | number[], b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Use the common base identity and PII authorities in both DEV groups. */
export async function connectAccountEncryptionPilot(ctx: FeatureBackendContext): Promise<AccountEncryptionPilot> {
  const active = capturePrivateProfileSession();
  if (opencloudEnvironment() !== 'opencloud-dev') throw new Error('DEV trusted devices unavailable');
  const pinned = opencloudPinnedTarget();
  if (!pinned || pinned.host !== ctx.target.host || pinned.canisterIds.identity_access !== ctx.target.canisterIds.identity_access) {
    throw new Error('Unexpected DEV encryption authority');
  }
  const principal = ctx.identity.getPrincipal();
  if (principal.isAnonymous()) throw new Error('Encryption account sign-in required');
  const target = { ...ctx.target, ...pinned };
  const [identity, relay] = await Promise.all([
    createLiveActor<IdentityService>(target, ctx.identity, 'identity_access', 'DEV trusted device identity', identityIdl),
    connectLivePiiAccessControl(target, ctx.identity),
  ]);
  const current = () => {
    active();
    if (ctx.identity.getPrincipal().compareTo(principal) !== 'eq') throw new Error('Encryption account changed');
  };
  current();
  return new AccountEncryptionPilot({ identity: identity.canisterId, relay: relay.canisterId, principal }, identity.actor, relay.actor, current);
}
