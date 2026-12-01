import { Principal } from '@icp-sdk/core/principal';
import type { _SERVICE } from '../../lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import { decimal, boundedId, PrivateChatError, type PrivateChatScope } from './scope';

type Challenge = Parameters<_SERVICE['complete_private_chat_device_enrollment']>[0];
type Wire = { version: 1; authority: string; owner: string; revision: string; device: string; signer: number[]; digest: number[]; approver: string; nonce: number[]; expires: string };
const bytes = (v: unknown, length: number): number[] => {
  if (!Array.isArray(v) || v.length !== length || v.some(n => !Number.isInteger(n) || n < 0 || n > 255)) throw new PrivateChatError('link');
  return v;
};
function wire(c: Challenge): Wire {
  return { version: 1, authority: c.authority.toText(), owner: c.owner.toText(), revision: c.revision.toString(), device: c.request.device_id,
    signer: Array.from(c.request.signing_key), digest: Array.from(c.request.key_package_digest), approver: c.request.approving_device_id[0] ?? '', nonce: Array.from(c.nonce), expires: c.expires_at_ms.toString() };
}
function pack(value: unknown): string { return btoa(JSON.stringify(value)); }
function unpack(code: string): unknown { try { if (code.length > 6000) throw new Error(); return JSON.parse(atob(code.trim())); } catch { throw new PrivateChatError('link'); } }
export function encodeEnrollmentChallenge(c: Challenge): string { return pack(wire(c)); }
function checked(w: Wire, scope: PrivateChatScope): Challenge {
  if (!w || w.version !== 1 || Object.keys(w).sort().join(',') !== 'approver,authority,device,digest,expires,nonce,owner,revision,signer,version' ||
    w.authority !== scope.messagingCanister || w.owner !== scope.principal || decimal(w.expires) <= BigInt(Date.now()) || decimal(w.expires) - BigInt(Date.now()) > 60_000n) throw new PrivateChatError('link');
  return { authority: Principal.fromText(w.authority), owner: Principal.fromText(w.owner), revision: decimal(w.revision),
    request: { device_id: boundedId(w.device), signing_key: bytes(w.signer, 32), key_package_digest: bytes(w.digest, 32), approving_device_id: [boundedId(w.approver)] },
    nonce: bytes(w.nonce, 32), expires_at_ms: decimal(w.expires) };
}
export function decodeEnrollmentChallenge(code: string, scope: PrivateChatScope): Challenge { return checked(unpack(code) as Wire, scope); }
export function encodeEnrollmentApproval(c: Challenge, signature: Uint8Array): string { return pack({ challenge: wire(c), signature: bytes(Array.from(signature), 64) }); }
export function decodeEnrollmentApproval(code: string, scope: PrivateChatScope) {
  const v = unpack(code) as { challenge: Wire; signature: number[] };
  if (!v || Object.keys(v).sort().join(',') !== 'challenge,signature') throw new PrivateChatError('link');
  return { challenge: checked(v.challenge, scope), signature: new Uint8Array(bytes(v.signature, 64)) };
}