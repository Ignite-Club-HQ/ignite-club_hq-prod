import type { Principal } from '@icp-sdk/core/principal';
import type { _SERVICE } from '@/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import { createEncryptedAudience, openEncryptedAudience, type EncryptedContentRecord } from '../accountEncryptionContent';
import { unwrapCandid } from '../features/candid';
import { getTrustedEncryptionDevice } from '../trustedEncryptionDevice';
import { DmTrustedDeviceRequired } from './encryptedDmContent';

type Service = Pick<_SERVICE, 'plan_dm_account_audience' | 'publish_dm_account_audience' | 'read_dm_account_audience'>;
type Device = NonNullable<ReturnType<typeof getTrustedEncryptionDevice>>;
type Cipher = Awaited<ReturnType<typeof openEncryptedAudience>>;
const tag = new TextEncoder().encode('IG DMEv1');

export function dmAccountEpoch(ciphertext: Uint8Array): bigint | undefined {
  if (ciphertext.length < 44 || !tag.every((byte, at) => ciphertext[at] === byte)) return undefined;
  const epoch = new DataView(ciphertext.buffer, ciphertext.byteOffset, ciphertext.byteLength).getBigUint64(8);
  return epoch === 0n ? undefined : epoch;
}

function withEpoch(epoch: bigint, ciphertext: Uint8Array): Uint8Array {
  const out = new Uint8Array(16 + ciphertext.length);
  out.set(tag);
  new DataView(out.buffer).setBigUint64(8, epoch);
  out.set(ciphertext, 16);
  return out;
}

export class DmAccountCrypto {
  private readonly keys = new Map<bigint, Promise<Cipher>>();
  private trusted?: Device;
  private generation = 0;
  private pendingWrite?: Promise<{ epoch: bigint; cipher: Cipher }>;

  constructor(private readonly authority: Principal, private readonly principal: Principal, private readonly service: Service,
    private readonly id: string) {}

  canDecode(ciphertext: Uint8Array): boolean { return dmAccountEpoch(ciphertext) !== undefined; }
  hasTrustedDevice(): boolean { return !!this.currentDevice(); }

  invalidate() {
    this.generation++;
    this.keys.clear();
    this.pendingWrite = undefined;
    this.trusted = undefined;
  }

  private currentDevice() {
    const trusted = getTrustedEncryptionDevice(this.principal.toText());
    if (this.trusted?.pilot !== trusted?.pilot || this.trusted?.signer !== trusted?.signer) this.invalidate();
    this.trusted = trusted;
    return trusted;
  }

  private active(device: Device, generation: number) {
    const current = getTrustedEncryptionDevice(this.principal.toText());
    if (generation !== this.generation || current?.pilot !== device.pilot || current.signer !== device.signer) throw new DmTrustedDeviceRequired();
  }

  private scope(epoch: bigint) { return { authority: this.authority, kind: 'dm' as const, id: this.id, epoch }; }

  private remember(epoch: bigint, read: () => Promise<Cipher>) {
    const existing = this.keys.get(epoch);
    if (existing) return existing;
    if (this.keys.size >= 24) {
      const first = this.keys.keys().next().value;
      if (first !== undefined) this.keys.delete(first);
    }
    const pending = read();
    this.keys.set(epoch, pending);
    void pending.catch(() => { if (this.keys.get(epoch) === pending) this.keys.delete(epoch); });
    return pending;
  }

  private async open(device: Device, generation: number, row: { epoch: bigint; account: string; generation: bigint; ciphertext: Uint8Array | number[] }) {
    const state = await device.pilot.refresh();
    this.active(device, generation);
    if (row.account !== state.account_id) throw new Error('DM account changed');
    const unlocked = await device.pilot.unlock(device.signer, row.generation);
    this.active(device, generation);
    return openEncryptedAudience(this.scope(row.epoch), { account: row.account, generation: row.generation }, Uint8Array.from(row.ciphertext), unlocked);
  }

  private writeKey(device: Device, generation: number) {
    if (this.pendingWrite) return this.pendingWrite;
    const pending = (async () => {
      const [plan] = await unwrapCandid(this.service.plan_dm_account_audience(this.id), 'Read DM encryption audience');
      this.active(device, generation);
      if (!plan) throw new Error('Account encryption is unavailable for this DM');
      const [epoch] = plan.current;
      if (epoch !== undefined) {
        const cipher = await this.remember(epoch, async () => {
          const row = await unwrapCandid(this.service.read_dm_account_audience(this.id, epoch, []), 'Read DM encryption key');
          if (row.epoch !== epoch) throw new Error('DM audience changed');
          return this.open(device, generation, row);
        });
        return { epoch, cipher };
      }
      const next = plan.previous + 1n;
      const publicKey = await device.pilot.publicKey();
      this.active(device, generation);
      const sealed = await createEncryptedAudience(this.scope(next), plan.recipients, publicKey);
      this.active(device, generation);
      const row = await unwrapCandid(this.service.publish_dm_account_audience(this.id, plan.previous, sealed.sealed.map((wrap, at) => ({
        recipient: plan.recipients[at], ciphertext: wrap.ciphertext,
      }))), 'Publish DM encryption audience');
      this.active(device, generation);
      // Another participant may have published first. Open only the wrap
      // the canister actually saved, even when the epoch number is the same.
      const cipher = await this.remember(row.epoch, () => this.open(device, generation, row));
      return { epoch: row.epoch, cipher };
    })().finally(() => { if (this.pendingWrite === pending) this.pendingWrite = undefined; });
    this.pendingWrite = pending;
    return pending;
  }

  async encrypt(record: Omit<EncryptedContentRecord, 'author'>, bytes: Uint8Array): Promise<Uint8Array> {
    const device = this.currentDevice();
    if (!device) throw new DmTrustedDeviceRequired();
    if (bytes.length === 0 || bytes.length > 16_384) throw new Error('Invalid DM message length');
    const generation = this.generation;
    const current = await this.writeKey(device, generation);
    this.active(device, generation);
    const ciphertext = await current.cipher.encrypt({ ...record, author: this.principal }, bytes);
    this.active(device, generation);
    return withEpoch(current.epoch, ciphertext);
  }

  async decrypt(record: EncryptedContentRecord, ciphertext: Uint8Array): Promise<Uint8Array> {
    const epoch = dmAccountEpoch(ciphertext);
    if (epoch === undefined) throw new Error('Invalid account-encrypted DM');
    const device = this.currentDevice();
    if (!device) throw new DmTrustedDeviceRequired();
    const generation = this.generation;
    const cipher = await this.remember(epoch, async () => {
      const row = await unwrapCandid(this.service.read_dm_account_audience(this.id, epoch, [record.id]), 'Read DM history key');
      if (row.epoch !== epoch) throw new Error('DM audience changed');
      return this.open(device, generation, row);
    });
    this.active(device, generation);
    const plaintext = await cipher.decrypt(record, ciphertext.subarray(16));
    this.active(device, generation);
    return plaintext;
  }
}
