import { describe, expect, it } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
import { encodeEnrollmentChallenge, decodeEnrollmentChallenge, encodeEnrollmentApproval, decodeEnrollmentApproval } from './enrollmentApproval';
import type { PrivateChatScope } from './scope';

const owner = Principal.fromUint8Array(new Uint8Array([1, 2, 3, 2])).toText();
const authority = 'gzgek-byaaa-aaac5-aadwq-cai';
const scope: PrivateChatScope = { environment: 'opencloud-dev', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net', identityCanister: 'h5lly-yyaaa-aaac5-aadqq-cai', messagingCanister: authority, principal: owner, deviceId: 'existing-device', conversationId: 'device-bootstrap' };
function challenge() {
  return { authority: Principal.fromText(authority), owner: Principal.fromText(owner), revision: 3n,
    request: { device_id: 'new-ios', signing_key: Array(32).fill(1), key_package_digest: Array(32).fill(2), approving_device_id: ['existing-device'] as [string] }, nonce: Array(32).fill(3), expires_at_ms: BigInt(Date.now() + 55_000) };
}
describe('exact approved-device challenge transfer', () => {
  it('retains the canonical challenge and public approval signature', () => {
    const c = challenge(); const decoded = decodeEnrollmentChallenge(encodeEnrollmentChallenge(c), scope);
    expect(decoded).toEqual(c);
    const signature = new Uint8Array(64).fill(4);
    const approval = decodeEnrollmentApproval(encodeEnrollmentApproval(c, signature), { ...scope, deviceId: 'new-ios' });
    expect(approval.challenge).toEqual(c); expect(approval.signature).toEqual(signature);
  });
  it('rejects another human account', () => {
    expect(() => decodeEnrollmentChallenge(encodeEnrollmentChallenge(challenge()), { ...scope, principal: Principal.fromUint8Array(new Uint8Array([4, 5, 6, 2])).toText() })).toThrow();
  });
  it('rejects another messaging authority', () => {
    expect(() => decodeEnrollmentChallenge(encodeEnrollmentChallenge(challenge()), { ...scope, messagingCanister: 'f4s7b-4qaaa-aaac5-aad5a-cai' })).toThrow();
  });
  it('rejects expired approvals without changing devices', () => {
    expect(() => decodeEnrollmentChallenge(encodeEnrollmentChallenge({ ...challenge(), expires_at_ms: BigInt(Date.now() - 1) }), scope)).toThrow();
  });
  it('rejects malformed public signature bytes', () => {
    const code = btoa(JSON.stringify({ challenge: JSON.parse(atob(encodeEnrollmentChallenge(challenge()))), signature: Array(64).fill(256) }));
    expect(() => decodeEnrollmentApproval(code, scope)).toThrow();
  });
});