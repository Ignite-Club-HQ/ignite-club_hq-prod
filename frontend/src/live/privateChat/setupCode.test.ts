import { beforeAll, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { decodeSetupOffer, encodeSetupOffer, packageDigest, type SetupOffer } from './setupCode';
import { conversationKey, type PrivateChatScope } from './scope';
import { enrollmentSigningBytes } from './browserSetup';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
const owner = Principal.fromUint8Array(new Uint8Array([1, 7, 8, 2]));
const peer = Principal.fromUint8Array(new Uint8Array([2, 7, 8, 2]));
const scope: PrivateChatScope = { environment: 'opencloud-dev', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
  identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai', messagingCanister: 'gzgek-byaaa-aaac5-aadwq-cai',
  principal: owner.toText(), deviceId: 'browser-1', conversationId: 'new-dm' };
async function offer(): Promise<SetupOffer> {
  const keyPackage = new Uint8Array([1, 2, 3, 4]);
  return { version: 1, conversation: conversationKey(scope), principal: peer.toText(), deviceId: 'browser-2',
    registryRevision: '9007199254740993', signingKey: Array(32).fill(7), keyPackageDigest: Array.from(await packageDigest(keyPackage)), keyPackage: Array.from(keyPackage) };
}

describe('public DEV setup code and canonical enrollment binding', () => {
  it('preserves exact bytes and lossless revision without carrying a private signer', async () => {
    const o = await offer(); expect(await decodeSetupOffer(encodeSetupOffer(o), scope)).toEqual(o);
    expect(Object.keys(o).sort()).toEqual(['conversation', 'deviceId', 'keyPackage', 'keyPackageDigest', 'principal', 'registryRevision', 'signingKey', 'version']);
  });
  it('rejects a changed package even when the rest of the public code is unchanged', async () => {
    const o = await offer(); o.keyPackage[0] = 9;
    await expect(decodeSetupOffer(encodeSetupOffer(o), scope)).rejects.toMatchObject({ stage: 'link' });
  });
  it('rejects the wrong account, conversation, environment and foreign service scope', async () => {
    const o = await offer();
    for (const changed of [{ ...o, principal: scope.principal }, { ...o, conversation: conversationKey({ ...scope, conversationId: 'other-dm' }) },
      { ...o, conversation: o.conversation.replace('opencloud-dev', 'opencloud-prod') }, { ...o, conversation: o.conversation.replace(scope.messagingCanister, 'fyeax-jqaaa-aaac5-aaeaq-cai') }]) {
      await expect(decodeSetupOffer(encodeSetupOffer(changed), scope)).rejects.toMatchObject({ stage: 'link' });
    }
  });
  it('rejects malformed and oversized packages and a noncanonical revision', async () => {
    const o = await offer();
    for (const changed of [{ ...o, registryRevision: '01' }, { ...o, signingKey: [0] }, { ...o, keyPackage: Array(16385).fill(1) }]) {
      await expect(decodeSetupOffer(encodeSetupOffer(changed), scope)).rejects.toMatchObject({ stage: 'link' });
    }
    await expect(decodeSetupOffer('not a setup code', scope)).rejects.toMatchObject({ stage: 'link' });
  });
  it('reconstructs the server UTF-8 signature bytes with exact field order, hex and decimal values', () => {
    const challenge = { authority: Principal.fromText(scope.messagingCanister), owner, revision: 9007199254740993n,
      request: { device_id: scope.deviceId, signing_key: new Uint8Array(32).fill(7), key_package_digest: new Uint8Array(32).fill(8), approving_device_id: [] as [] },
      nonce: new Uint8Array(32).fill(9), expires_at_ms: 1795939200000n };
    expect(new TextDecoder().decode(enrollmentSigningBytes(challenge))).toBe([
      'ignite-private-device-enrollment-v1', scope.messagingCanister, owner.toText(), '9007199254740993', 'browser-1',
      '07'.repeat(32), '08'.repeat(32), 'none', '09'.repeat(32), '1795939200000',
    ].join('\n'));
  });
});