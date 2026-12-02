import { createHash } from 'node:crypto';
import { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import { Principal } from '@icp-sdk/core/principal';
import { describe, expect, it, vi } from 'vitest';
import { AccountEncryptionPilot, accountUnlockInput, accountUnlockMessage } from './accountEncryptionPilot';
import { retirePrivateProfileSession } from './privateProfileSession';
import { deviceApprovalCode, parseDeviceApproval, recoveryCode, recoverySeed } from './accountEncryptionDeviceCodes';
import type { MyEncryptionDevices } from '@/lab/bindings/identity_access/declarations/identity_access.did.js';
import type { EncryptionUnlockProof } from '@/lab/bindings/pii_access_control/declarations/pii_access_control.did.js';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), transport: vi.fn() }));
vi.mock('@icp-sdk/vetkeys', () => ({
  DerivedPublicKey: { deserialize: () => ({}) },
  EncryptedVetKey: { deserialize: () => ({ decryptAndVerify: mocks.verify }) },
  TransportSecretKey: { random: mocks.transport },
  VetKey: { deserialize: () => 'retained-material' },
  verifyBlsSignature: () => true,
}));

const principal = (byte: number) => Principal.fromUint8Array(Uint8Array.of(byte));
const scope = { identity: principal(8), relay: principal(1), principal: principal(9) };

function fixture() {
  const signer = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(19));
  const current: MyEncryptionDevices = {
    account_id: 'pilot-account', pilot_revision: 1n,
    registry: { key_generation: 2n, recovery_key: [], revision: 1n, devices: [
      { public_key: signer.getPublicKey().toRaw(), enrolled_by: scope.principal, unlock_counter: 3n },
    ] },
  };
  const identity = {
    read_my_encryption_devices: vi.fn(async () => ({ Ok: current })),
    change_my_encryption_devices: vi.fn(),
  };
  const material = {};
  const relay = {
    get_account_unlock_verification_key: vi.fn(async () => ({ Ok: Uint8Array.of(1) })),
    get_account_unlock_vetkey: vi.fn(async (_transport: Uint8Array | number[], _proof: EncryptionUnlockProof) =>
      ({ Ok: { encrypted_key: Uint8Array.of(2), account_id: current.account_id } })),
  };
  let call = 0;
  mocks.transport.mockReset().mockImplementation(() => {
    const result = new Uint8Array(48).fill(++call);
    return { publicKeyBytes: () => result };
  });
  mocks.verify.mockReset().mockReturnValue(material);
  return { session: new AccountEncryptionPilot(scope, identity, relay, () => {}), signer, current, material, relay, identity };
}

describe('DEV account encryption pilot client', () => {
  it('matches the Rust signing transcript byte for byte', () => {
    const proof = { revision: 1n, generation: 1n, device: Uint8Array.from({ length: 32 }, (_, i) => i), counter: 1n, expires_at: 120n };
    const message = accountUnlockMessage(scope, 'pilot-account', 1n, new Uint8Array(48).fill(4), proof);
    expect(createHash('sha256').update(message).digest('hex')).toBe('2c4bd6634cce3b68205c171e630dd1a8bb402565c42c8662299e0bd8b988ed40');
  });

  it('deduplicates a generation and signs a fresh distinct transport for another', async () => {
    const { session, signer, material, relay, identity } = fixture();
    await expect(Promise.all([session.unlock(signer), session.unlock(signer), session.unlock(signer, 1n)])).resolves.toEqual([material, material, material]);
    expect(identity.read_my_encryption_devices).toHaveBeenCalledTimes(1);
    expect(relay.get_account_unlock_verification_key).toHaveBeenCalledTimes(1);
    expect(relay.get_account_unlock_vetkey).toHaveBeenCalledTimes(2);
    expect(mocks.verify.mock.calls.map(call => call[2])).toEqual([accountUnlockInput('pilot-account', 2n), accountUnlockInput('pilot-account', 1n)]);
    const [[firstTransport, first], [secondTransport, second]] = relay.get_account_unlock_vetkey.mock.calls;
    expect(firstTransport).not.toEqual(secondTransport);
    expect([first.counter, second.counter]).toEqual([4n, 5n]);
    expect(Ed25519KeyIdentity.verify(Uint8Array.from(first.signature), accountUnlockMessage(scope, 'pilot-account', 1n, Uint8Array.from(firstTransport), first), signer.getPublicKey().toRaw())).toBe(true);
    session.close();
  });

  it('discards work and cached material on account retirement', async () => {
    const { session, signer, relay } = fixture();
    let release: () => void = () => {};
    relay.get_account_unlock_vetkey.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ Ok: { encrypted_key: Uint8Array.of(2), account_id: 'pilot-account' } });
    }));
    const pending = session.unlock(signer);
    const rejected = expect(pending).rejects.toThrow('session ended');
    await vi.waitFor(() => expect(relay.get_account_unlock_vetkey).toHaveBeenCalledTimes(1));
    retirePrivateProfileSession();
    release();
    await rejected;
    expect(mocks.verify).not.toHaveBeenCalled();
    await expect(session.unlock(signer)).rejects.toThrow('session ended');
  });

  it('refuses a revoked device after a registry refresh', async () => {
    const { session, signer, current, identity, relay } = fixture();
    await session.unlock(signer);
    identity.read_my_encryption_devices.mockResolvedValueOnce({ Ok: {
      ...current, registry: { ...current.registry, revision: 2n, key_generation: 3n, devices: [] },
    } });
    await session.refresh();
    await expect(session.unlock(signer, 2n)).rejects.toThrow('Trusted encryption device required');
    expect(relay.get_account_unlock_vetkey).toHaveBeenCalledTimes(1);
    session.close();
  });

  it('requires the new device and the chosen trusted device for a one-time approval', async () => {
    const { session, signer, identity } = fixture();
    identity.change_my_encryption_devices.mockResolvedValue({ Ok: {} });
    const newDevice = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(31));
    const request = await session.requestDeviceApproval(newDevice, signer.getPublicKey().toRaw());
    const parsed = parseDeviceApproval(deviceApprovalCode(request));
    expect(parsed).toEqual(request);
    await expect(session.approveDevice({ ...parsed, revision: 2n }, signer)).rejects.toThrow('expired');
    const forged = { ...parsed, signature: Uint8Array.from(parsed.signature) };
    forged.signature[0] ^= 1;
    await expect(session.approveDevice(forged, signer)).rejects.toThrow('Invalid device approval');
    expect(identity.change_my_encryption_devices).not.toHaveBeenCalled();
    await session.approveDevice(parsed, signer);
    expect(identity.change_my_encryption_devices).toHaveBeenCalledWith(expect.objectContaining({
      change: { Add: { device: newDevice.getPublicKey().toRaw() } }, device_signature: [request.signature],
    }));
    session.close();
  });

  it('keeps recovery codes separate from portable public approval requests', () => {
    const seed = new Uint8Array(32).fill(77);
    expect(recoverySeed(recoveryCode(seed))).toEqual(seed);
    expect(() => parseDeviceApproval(recoveryCode(seed))).toThrow('Invalid encryption device code');
    expect(() => recoverySeed('IGR1-' + 'X'.repeat(43))).toThrow('Invalid encryption device code');
  });

  it('resumes a verified current device key without a new paid derivation', async () => {
    const { session, relay } = fixture();
    const vault = { signerSeed: new Uint8Array(32).fill(19), serializedUnlock: new Uint8Array(48).fill(29), generation: 2n };
    const signer = await session.restoreDeviceVault(vault);
    expect(vault.signerSeed.every(value => value === 0)).toBe(true);
    expect(vault.serializedUnlock.every(value => value === 0)).toBe(true);
    await expect(session.unlock(signer)).resolves.toBe('retained-material');
    expect(relay.get_account_unlock_vetkey).not.toHaveBeenCalled();
    session.close();
  });
});
