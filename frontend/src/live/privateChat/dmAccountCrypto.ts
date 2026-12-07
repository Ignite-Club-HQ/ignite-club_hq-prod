import type { Principal } from '@icp-sdk/core/principal';
import type { _SERVICE } from '@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import { createEncryptedAudience, openEncryptedAudience, type EncryptedContentRecord } from '../accountEncryptionContent';
import { unwrapCandid, type ActorCalls } from '../features/candid';
import { getTrustedEncryptionDevice } from '../trustedEncryptionDevice';
import { DmAccessError, DmTrustedDeviceRequired } from './encryptedDmContent';
import type { DmSignInKeys } from './vetkeysDmRetrieval';

type Service = ActorCalls<_SERVICE, 'plan_dm_sign_in_audience' | 'publish_dm_sign_in_audience' | 'read_dm_sign_in_audience' | 'read_dm_account_audience'>;
type Device = NonNullable<ReturnType<typeof getTrustedEncryptionDevice>>;
type Cipher = Awaited<ReturnType<typeof openEncryptedAudience>>;
type Wrap = Extract<Awaited<ReturnType<Service['read_dm_sign_in_audience']>>, { Ok: unknown }>['Ok'];
type Version = 3 | 4;
const legacyTag = new TextEncoder().encode('IG DMEv1');
const signInTag = new TextEncoder().encode('IG DMEv2');

export function dmAudienceRecord(ciphertext: Uint8Array): { epoch: bigint; version: Version } | undefined {
  if (ciphertext.length < 44) return undefined;
  const version = signInTag.every((byte, at) => ciphertext[at] === byte) ? 4 :
    legacyTag.every((byte, at) => ciphertext[at] === byte) ? 3 : undefined;
  if (!version) return undefined;
  const epoch = new DataView(ciphertext.buffer, ciphertext.byteOffset, ciphertext.byteLength).getBigUint64(8);
  if (epoch !== 0n) return { epoch, version };
}

function withEpoch(epoch: bigint, ciphertext: Uint8Array): Uint8Array {
  const out = new Uint8Array(16 + ciphertext.length);
  out.set(signInTag);
  new DataView(out.buffer).setBigUint64(8, epoch);
  out.set(ciphertext, 16);
  return out;
}

export class DmAccountCrypto {
  private readonly keys = new Map<string, Promise<Cipher>>();
  private trusted?: Device;
  private usedTrustedDevice = false;
  private generation = 0;
  private pendingWrite?: Promise<{ epoch: bigint; cipher: Cipher }>;

  constructor(private readonly authority: Principal, private readonly principal: Principal, private readonly service: Service,
    private readonly id: string, private readonly signIn: Pick<DmSignInKeys, 'publicKey' | 'unlock'>) {}

  invalidate() {
    this.generation++;
    this.keys.clear();
    this.pendingWrite = undefined;
    this.trusted = undefined;
  }

  usedTrustedDeviceHistory(): boolean { return this.usedTrustedDevice; }

  private requireTrustedDevice() {
    const device = getTrustedEncryptionDevice(this.principal.toText());
    if (this.trusted?.pilot !== device?.pilot || this.trusted?.signer !== device?.signer) {
      for (const key of this.keys.keys()) if (key.startsWith('3:')) this.keys.delete(key);
    }
    this.trusted = device;
    if (!device) throw new DmTrustedDeviceRequired();
    this.usedTrustedDevice = true;
    return device;
  }

  private active(generation: number) {
    if (generation !== this.generation) throw new Error('DM session ended');
  }

  private scope(version: Version, epoch: bigint) {
    return { authority: this.authority, kind: version === 4 ? 'dm-sign-in' as const : 'dm' as const, id: this.id, epoch };
  }

  private remember(version: Version, epoch: bigint, read: () => Promise<Cipher>) {
    const slot = `${version}:${epoch}`;
    const existing = this.keys.get(slot);
    if (existing) return existing;
    if (this.keys.size >= 24) {
      const first = this.keys.keys().next().value;
      if (first !== undefined) this.keys.delete(first);
    }
    const pending = read();
    this.keys.set(slot, pending);
    void pending.catch(() => { if (this.keys.get(slot) === pending) this.keys.delete(slot); });
    return pending;
  }

  private async openSignedIn(generation: number, row: Wrap) {
    if (row.account !== this.principal.toText() || row.generation !== 1n) throw new Error('DM recipient changed');
    const key = await this.signIn.unlock();
    this.active(generation);
    return openEncryptedAudience(this.scope(4, row.epoch), row, Uint8Array.from(row.ciphertext), key);
  }

  private async openLegacy(generation: number, row: Wrap, device: Device) {
    const state = await device.pilot.refresh();
    this.active(generation);
    if (row.account !== state.account_id) throw new Error('DM account changed');
    const key = await device.pilot.unlock(device.signer, row.generation);
    this.active(generation);
    return openEncryptedAudience(this.scope(3, row.epoch), row, Uint8Array.from(row.ciphertext), key);
  }

  private writeKey(generation: number) {
    if (this.pendingWrite) return this.pendingWrite;
    const pending = (async () => {
      const [plan] = await unwrapCandid(this.service.plan_dm_sign_in_audience(this.id), 'Read DM encryption audience');
      this.active(generation);
      if (!plan) throw new Error('Account encryption is unavailable for this DM');
      const [epoch] = plan.current;
      if (epoch !== undefined) {
        const cipher = await this.remember(4, epoch, async () => {
          const row = await unwrapCandid(this.service.read_dm_sign_in_audience(this.id, epoch, []), 'Read DM encryption key');
          if (row.epoch !== epoch) throw new Error('DM audience changed');
          this.active(generation);
          return this.openSignedIn(generation, row);
        });
        return { epoch, cipher };
      }
      if (plan.recipients.length !== 2 || !plan.recipients.some(row => row.principal.compareTo(this.principal) === 'eq') ||
          plan.recipients.some(row => row.account !== row.principal.toText() || row.generation !== 1n)) throw new Error('Invalid DM recipients');
      const next = plan.previous + 1n;
      const publicKey = await this.signIn.publicKey();
      this.active(generation);
      const sealed = await createEncryptedAudience(this.scope(4, next), plan.recipients, publicKey);
      this.active(generation);
      const row = await unwrapCandid(this.service.publish_dm_sign_in_audience(this.id, plan.previous, sealed.sealed.map((wrap, at) => ({
        recipient: plan.recipients[at], ciphertext: wrap.ciphertext,
      }))), 'Publish DM encryption audience');
      this.active(generation);
      if (row.epoch !== next) throw new Error('DM audience changed');
      // Open the server's saved wrap in case the other participant published first.
      const cipher = await this.remember(4, row.epoch, () => this.openSignedIn(generation, row));
      return { epoch: row.epoch, cipher };
    })().finally(() => { if (this.pendingWrite === pending) this.pendingWrite = undefined; });
    this.pendingWrite = pending;
    return pending;
  }

  async encrypt(record: Omit<EncryptedContentRecord, 'author'>, bytes: Uint8Array): Promise<Uint8Array> {
    if (bytes.length === 0 || bytes.length > 16_384) throw new Error('Invalid DM message length');
    const generation = this.generation;
    const current = await this.writeKey(generation);
    this.active(generation);
    const ciphertext = await current.cipher.encrypt({ ...record, author: this.principal }, bytes);
    this.active(generation);
    return withEpoch(current.epoch, ciphertext);
  }

  async decryptCached(record: EncryptedContentRecord, ciphertext: Uint8Array): Promise<Uint8Array | undefined> {
    const header = dmAudienceRecord(ciphertext);
    // Trusted-device history requires a device check and stays available in the conversation view.
    if (header?.version !== 4) return undefined;
    const slot = `4:${header.epoch}`;
    const pending = this.keys.get(slot);
    if (!pending) return undefined;
    const cipher = await pending;
    const plaintext = await cipher.decrypt(record, ciphertext.subarray(16));
    if (this.keys.get(slot) === pending) return plaintext;
  }

  async decrypt(record: EncryptedContentRecord, ciphertext: Uint8Array, expected?: Version): Promise<Uint8Array> {
    const header = dmAudienceRecord(ciphertext);
    if (!header || (expected && header.version !== expected)) throw new Error('Invalid account-encrypted DM');
    const { version, epoch } = header;
    const device = version === 3 ? this.requireTrustedDevice() : undefined;
    const generation = this.generation;
    const cipher = await this.remember(version, epoch, async () => {
      const wrap = device ? this.service.read_dm_account_audience(this.id, epoch, [record.id])
        : this.service.read_dm_sign_in_audience(this.id, epoch, [record.id]);
      // Authorize the participant's wrap before paying to unlock their account key.
      const reply = await wrap;
      if ('Err' in reply) throw new DmAccessError(`Read DM history key failed: ${reply.Err}`);
      const row = reply.Ok;
      if (row.epoch !== epoch) throw new Error('DM audience changed');
      this.active(generation);
      return device ? this.openLegacy(generation, row, device) : this.openSignedIn(generation, row);
    });
    this.active(generation);
    const plaintext = await cipher.decrypt(record, ciphertext.subarray(16));
    this.active(generation);
    if (device) {
      const current = this.requireTrustedDevice();
      if (current.pilot !== device.pilot || current.signer !== device.signer) throw new DmTrustedDeviceRequired();
    }
    return plaintext;
  }
}
