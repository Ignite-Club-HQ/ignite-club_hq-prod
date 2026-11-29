import { beforeAll, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { bytes, decimal, PrivateChatError, requirePrivateChatRelease, scopeKey, type PrivateChatScope } from './scope';
import { linkFingerprint, linkSigningBytes, verifyDeviceLinkProof, type DeviceLinkChallenge } from './deviceLink';
import { openState, sealState, type SealedState, type StateStore } from './sealedState';
import { CandidateCommitSession, type CandidateFactory, type ProtocolCandidate } from './candidateCommit';
import { newPersonalRecoverySecret, recoverRetainedHistory, sealHistoryBackup } from './historyRecovery';
import { requireCiphertextSafeFeature, validateEnvelope, type CiphertextEnvelope } from './envelope';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
const principal = Principal.fromUint8Array(new Uint8Array([7, 8, 9, 2])).toText();
const otherPrincipal = Principal.fromUint8Array(new Uint8Array([9, 8, 7, 2])).toText();
const scope: PrivateChatScope = {
  environment: 'opencloud-dev', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
  identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai', messagingCanister: 'gzgek-byaaa-aaac5-aadwq-cai',
  principal, deviceId: 'device-a', conversationId: 'dm-a',
};
const data = new TextEncoder().encode('private state, retained history and exact ciphertext outbox');
const storageKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

class MemoryStore implements StateStore {
  record?: SealedState;
  fail = false;
  unknown = false;
  async read() { return this.record; }
  async compareAndSwap(bound: string, previous: string | null, next: SealedState, signal: AbortSignal) {
    if (signal.aborted) throw new PrivateChatError('session');
    if ((this.record?.revision ?? null) !== previous || next.scope !== bound) throw new PrivateChatError('conflict');
    if (this.fail) throw new PrivateChatError('storage');
    this.record = structuredClone(next);
    if (this.unknown) { this.unknown = false; throw new PrivateChatError('storage'); }
  }
}

function factory(options: { fail?: boolean; pause?: Promise<void> } = {}) {
  const disposed = vi.fn();
  const originals: Uint8Array[] = [];
  const impl: CandidateFactory = {
    async restore(original) {
      originals.push(original.slice());
      let state = original.slice();
      const candidate: ProtocolCandidate = {
        async mutate(operation) {
          if (options.pause) await options.pause;
          state = operation.slice();
          if (options.fail) throw new Error('test mutation refused');
        },
        async exportSealedPayload() { return state.slice(); },
        dispose() { state.fill(0); disposed(); },
      };
      return candidate;
    },
  };
  return { impl, disposed, originals };
}

describe('private-chat release and scoping', () => {
  it('keeps even DEV live activation held', () => expect(requirePrivateChatRelease).toThrow(PrivateChatError));
  it('rejects PROD, foreign host, authority and anonymous users', () => {
    for (const patch of [{ environment: 'opencloud-prod' }, { host: 'https://icp-api.io' },
      { identityCanister: 'fyeax-jqaaa-aaac5-aaeaq-cai' }, { messagingCanister: 'aaaaa-aa' },
      { principal: '2vxsx-fae' }]) {
      expect(() => scopeKey({ ...scope, ...patch } as PrivateChatScope)).toThrow(PrivateChatError);
    }
  });
  it('separates accounts, devices, conversations and both DEV groups', () => {
    const keys = [scope, { ...scope, principal: otherPrincipal }, { ...scope, deviceId: 'device-b' },
      { ...scope, conversationId: 'dm-b' }, { ...scope, messagingCanister: 'f4s7b-4qaaa-aaac5-aad5a-cai' }].map(scopeKey);
    expect(new Set(keys).size).toBe(5);
  });
  it('retains Nat64 precision and rejects ambiguous generation representations', () => {
    expect(decimal('9007199254740993')).toBe(9007199254740993n);
    for (const value of ['01', '-1', '1.5', '18446744073709551616']) expect(() => decimal(value)).toThrow();
  });
});

describe('ciphertext-only proposed envelope boundary', () => {
  const expected = { scope, membershipRevision: '4', generation: '2', senderPrincipal: principal, senderDeviceId: 'device-a' };
  const envelope: CiphertextEnvelope = { version: 1, protocol: 'MLS10', scope: scopeKey(scope),
    membershipRevision: '4', generation: '2', senderPrincipal: principal, senderDeviceId: 'device-a',
    messageId: 'message-a', kind: 'application', ciphertext: new Uint8Array(32) };
  it('accepts bounded ciphertext and protects it from source buffer mutation', () => {
    const source = { ...envelope, ciphertext: envelope.ciphertext.slice() };
    const result = validateEnvelope(source, expected);
    source.ciphertext[0] = 9;
    expect(result.ciphertext[0]).toBe(0);
  });
  it('rejects stale generation/revision, wrong sender/device and unknown protocol', () => {
    for (const patch of [{ generation: '1' }, { membershipRevision: '3' }, { senderPrincipal: otherPrincipal },
      { senderDeviceId: 'device-b' }, { protocol: 'plaintext' }]) {
      expect(() => validateEnvelope({ ...envelope, ...patch } as CiphertextEnvelope, expected)).toThrow();
    }
  });
  it('rejects plaintext extra fields, oversized payloads and unsupported message types', () => {
    expect(() => validateEnvelope({ ...envelope, body: 'plaintext' } as unknown as CiphertextEnvelope, expected)).toThrow();
    expect(() => validateEnvelope({ ...envelope, ciphertext: new Uint8Array(65537) }, expected)).toThrow();
    expect(() => validateEnvelope({ ...envelope, kind: 'poll' } as unknown as CiphertextEnvelope, expected)).toThrow();
  });
  it('holds text-processing, attachments and poll features until safe implementations exist', () => {
    for (const feature of ['search', 'forward', 'schedule', 'recap', 'transcript', 'file', 'poll', 'report']) {
      expect(() => requireCiphertextSafeFeature(feature)).toThrow();
    }
  });
});

describe('device linking cryptographic proof (not server admission)', () => {
  async function fixture() {
    const device = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const approver = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const challenge: DeviceLinkChallenge = {
      scope, membershipRevision: '9007199254740993', generation: '3',
      nonce: crypto.getRandomValues(new Uint8Array(32)), expiresAtMs: 160_000,
      deviceSigningPublicKey: new Uint8Array(await crypto.subtle.exportKey('raw', device.publicKey)),
      keyPackageDigest: crypto.getRandomValues(new Uint8Array(32)),
      approvingPrincipal: otherPrincipal, approvingDeviceId: 'peer-device',
    };
    const payload = bytes(linkSigningBytes(challenge));
    const proof = { challenge,
      newDeviceSignature: new Uint8Array(await crypto.subtle.sign('Ed25519', device.privateKey, payload)),
      approvingDeviceSignature: new Uint8Array(await crypto.subtle.sign('Ed25519', approver.privateKey, payload)) };
    const pinnedKey = new Uint8Array(await crypto.subtle.exportKey('raw', approver.publicKey));
    return { challenge, proof, pinnedKey, fingerprint: await linkFingerprint(challenge) };
  }
  it('requires possession and explicit approval signatures on the exact challenge', async () => {
    const f = await fixture();
    await expect(verifyDeviceLinkProof(f.proof, f.challenge, f.pinnedKey, f.fingerprint, 100_001)).resolves.toBeUndefined();
  });
  it('refuses silent key-package substitution', async () => {
    const f = await fixture();
    const challenge = { ...f.challenge, keyPackageDigest: crypto.getRandomValues(new Uint8Array(32)) };
    await expect(verifyDeviceLinkProof({ ...f.proof, challenge }, f.challenge, f.pinnedKey, f.fingerprint, 100_001)).rejects.toThrow();
  });
  it('refuses stale membership, epoch and nonce', async () => {
    const f = await fixture();
    for (const patch of [{ membershipRevision: '9007199254740994' }, { generation: '4' },
      { nonce: crypto.getRandomValues(new Uint8Array(32)) }]) {
      await expect(verifyDeviceLinkProof(f.proof, { ...f.challenge, ...patch }, f.pinnedKey, f.fingerprint, 100_001)).rejects.toThrow();
    }
  });
  it('refuses expired proof and unconfirmed or wrong fingerprint', async () => {
    const f = await fixture();
    await expect(verifyDeviceLinkProof(f.proof, f.challenge, f.pinnedKey, f.fingerprint, 160_000)).rejects.toThrow();
    for (const fingerprint of ['', '0'.repeat(64)]) {
      await expect(verifyDeviceLinkProof(f.proof, f.challenge, f.pinnedKey, fingerprint, 100_001)).rejects.toThrow();
    }
  });
  it('refuses approval by an unpinned key or tampered device signature', async () => {
    const f = await fixture();
    await expect(verifyDeviceLinkProof(f.proof, f.challenge, f.challenge.deviceSigningPublicKey, f.fingerprint, 100_001)).rejects.toThrow();
    f.proof.newDeviceSignature[0] ^= 1;
    await expect(verifyDeviceLinkProof(f.proof, f.challenge, f.pinnedKey, f.fingerprint, 100_001)).rejects.toThrow();
  });
});

describe('sealed state integrity', () => {
  it('roundtrips exact state only under the account/device/scope/revision key', async () => {
    const key = await storageKey();
    const sealed = await sealState(scope, '5', key, data);
    expect(Array.from(await openState(scope, '5', key, sealed))).toEqual(Array.from(data));
    await expect(openState({ ...scope, principal: otherPrincipal }, '5', key, sealed)).rejects.toThrow();
    await expect(openState(scope, '6', key, { ...sealed, revision: '6' })).rejects.toThrow();
    await expect(openState(scope, '5', await storageKey(), sealed)).rejects.toThrow();
  });
  it('refuses modified ciphertext and extractable keys', async () => {
    const key = await storageKey();
    const sealed = await sealState(scope, '5', key, data);
    sealed.ciphertext[0] ^= 1;
    await expect(openState(scope, '5', key, sealed)).rejects.toThrow();
    const unsafe = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    await expect(sealState(scope, '5', unsafe, data)).rejects.toThrow();
  });
});

describe('failure-safe candidate state commit', () => {
  async function setup(options = {}) {
    const store = new MemoryStore();
    const key = await storageKey();
    const f = factory(options);
    const session = new CandidateCommitSession(scope, key, store, f.impl);
    await session.initialize(data);
    return { store, key, f, session };
  }
  const allow = async () => undefined;
  it('commits once after authorization before and after mutation and disposes the candidate', async () => {
    const s = await setup();
    const auth = vi.fn(allow);
    await expect(s.session.commit(new Uint8Array([1, 2]), auth)).resolves.toBe('1');
    expect(auth).toHaveBeenCalledTimes(2);
    expect(s.f.disposed).toHaveBeenCalledTimes(1);
    expect(await openState(scope, '1', s.key, s.store.record as SealedState)).toEqual(new Uint8Array([1, 2]));
  });
  it('an authorizer refusal never opens or mutates state (adapter test, not live lifecycle acceptance)', async () => {
    const s = await setup();
    await expect(s.session.commit(new Uint8Array([1]), async () => { throw new Error('denied'); })).rejects.toThrow();
    expect(s.store.record?.revision).toBe('0');
    expect(s.f.originals).toHaveLength(0);
  });
  it('membership loss during encryption discards the candidate', async () => {
    const s = await setup();
    let reads = 0;
    await expect(s.session.commit(new Uint8Array([1]), async () => { if (++reads === 2) throw new Error('revoked'); })).rejects.toThrow();
    expect(s.store.record?.revision).toBe('0');
    expect(s.f.disposed).toHaveBeenCalledTimes(1);
  });
  it('failed protocol mutation leaves acknowledged state intact', async () => {
    const s = await setup({ fail: true });
    await expect(s.session.commit(new Uint8Array([1]), allow)).rejects.toThrow();
    expect(s.store.record?.revision).toBe('0');
    expect(Array.from(await openState(scope, '0', s.key, s.store.record as SealedState))).toEqual(Array.from(data));
    expect(s.f.disposed).toHaveBeenCalledTimes(1);
  });
  it('failed storage never exposes the mutated candidate', async () => {
    const s = await setup(); s.store.fail = true;
    await expect(s.session.commit(new Uint8Array([1]), allow)).rejects.toThrow();
    expect(s.store.record?.revision).toBe('0');
    expect(s.f.disposed).toHaveBeenCalledTimes(1);
  });
  it('unknown storage outcome reads committed state next time rather than replaying mutation', async () => {
    const s = await setup(); s.store.unknown = true;
    await expect(s.session.commit(new Uint8Array([7]), allow)).rejects.toThrow();
    expect(s.store.record?.revision).toBe('1');
    await expect(s.session.commit(new Uint8Array([8]), allow)).resolves.toBe('2');
    expect(s.f.originals[1]).toEqual(new Uint8Array([7]));
  });
  it('serializes operations within one device session', async () => {
    const s = await setup();
    expect(await Promise.all([s.session.commit(new Uint8Array([1]), allow),
      s.session.commit(new Uint8Array([2]), allow)])).toEqual(['1', '2']);
  });
  it('two tab sessions cannot commit from the same revision', async () => {
    const s = await setup();
    const f = factory();
    const other = new CandidateCommitSession(scope, s.key, s.store, f.impl);
    const rendezvous = deferred(); let reads = 0;
    const authorize = async () => { if (++reads === 4) rendezvous.resolve(); if (reads >= 3) await rendezvous.promise; };
    const results = await Promise.allSettled([s.session.commit(new Uint8Array([1]), authorize), other.commit(new Uint8Array([2]), authorize)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(s.store.record?.revision).toBe('1');
  });
  it('account change during mutation cancels and disposes before persistence', async () => {
    const wait = deferred();
    const s = await setup({ pause: wait.promise });
    const started = deferred();
    const auth = async () => started.resolve();
    const work = s.session.commit(new Uint8Array([1]), auth);
    await started.promise;
    s.session.close(); wait.resolve();
    await expect(work).rejects.toThrow();
    expect(s.store.record?.revision).toBe('0');
    await expect(s.session.commit(new Uint8Array([2]), allow)).rejects.toThrow();
  });
  it('pre-cancelled calls never derive or mutate state', async () => {
    const s = await setup(); const abort = new AbortController(); abort.abort();
    await expect(s.session.commit(new Uint8Array([1]), allow, abort.signal)).rejects.toThrow();
    expect(s.f.originals).toHaveLength(0);
  });
});

describe('history-only personal-secret recovery', () => {
  const messages = [{ id: 'msg-1', author: principal, sentAtMs: 1000, body: 'Retained private text ⚽' }];
  it('recovers retained history, never live keys or epoch authority', async () => {
    const secret = newPersonalRecoverySecret();
    const backup = await sealHistoryBackup(scope, messages, secret);
    expect(await recoverRetainedHistory(scope, backup, secret)).toEqual(messages);
    expect(Object.keys(backup).sort()).toEqual(['ciphertext', 'nonce', 'salt', 'scope', 'version']);
  });
  it('rejects records carrying live signing/epoch state', async () => {
    const invalidHistory = [{ ...messages[0], signingKey: 'forbidden' }];
    await expect(sealHistoryBackup(scope, invalidHistory, newPersonalRecoverySecret())).rejects.toThrow();
  });
  it('cannot unlock without the member secret or under administrator identity', async () => {
    const secret = newPersonalRecoverySecret(); const backup = await sealHistoryBackup(scope, messages, secret);
    await expect(recoverRetainedHistory(scope, backup, newPersonalRecoverySecret())).rejects.toThrow();
    await expect(recoverRetainedHistory({ ...scope, principal: otherPrincipal }, backup, secret)).rejects.toThrow();
    await expect(recoverRetainedHistory(scope, backup, new Uint8Array(8))).rejects.toThrow();
  });
  it('rejects tampering and other conversation scopes', async () => {
    const secret = newPersonalRecoverySecret(); const backup = await sealHistoryBackup(scope, messages, secret);
    await expect(recoverRetainedHistory({ ...scope, conversationId: 'dm-b' }, backup, secret)).rejects.toThrow();
    backup.ciphertext[0] ^= 1;
    await expect(recoverRetainedHistory(scope, backup, secret)).rejects.toThrow();
  });
});