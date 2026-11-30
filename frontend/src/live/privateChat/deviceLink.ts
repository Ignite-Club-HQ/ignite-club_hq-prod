import { boundedId, bytes, canonicalPrincipal, decimal, PrivateChatError, scopeKey, type PrivateChatScope } from './scope';

export type DeviceLinkChallenge = Readonly<{
  scope: PrivateChatScope;
  membershipRevision: string;
  generation: string;
  nonce: Uint8Array;
  expiresAtMs: number;
  deviceSigningPublicKey: Uint8Array;
  keyPackageDigest: Uint8Array;
  approvingPrincipal: string;
  approvingDeviceId: string;
}>;

// These are proofs of key possession/explicit linking, NOT canister authorization.
// The future server must issue/bind/consume the nonce, verify II caller + current
// account/membership and pin the approver's current device key, before and after awaits.
export type DeviceLinkProof = Readonly<{
  challenge: DeviceLinkChallenge;
  newDeviceSignature: Uint8Array;
  approvingDeviceSignature: Uint8Array;
}>;

function encode(challenge: DeviceLinkChallenge): Uint8Array {
  if (challenge.nonce.length !== 32 || challenge.deviceSigningPublicKey.length !== 32 ||
      challenge.keyPackageDigest.length !== 32 || !Number.isSafeInteger(challenge.expiresAtMs) || challenge.expiresAtMs < 0) {
    throw new PrivateChatError('link');
  }
  return new TextEncoder().encode(JSON.stringify(['ignite-private-device-link', 1, scopeKey(challenge.scope),
    decimal(challenge.membershipRevision).toString(), decimal(challenge.generation).toString(),
    Array.from(challenge.nonce), challenge.expiresAtMs, Array.from(challenge.deviceSigningPublicKey),
    Array.from(challenge.keyPackageDigest), canonicalPrincipal(challenge.approvingPrincipal),
    boundedId(challenge.approvingDeviceId)]));
}

export function linkSigningBytes(challenge: DeviceLinkChallenge): Uint8Array {
  return encode(challenge);
}

export async function linkFingerprint(challenge: DeviceLinkChallenge): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(encode(challenge))));
  return Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
}

export async function verifyDeviceLinkProof(
  proof: DeviceLinkProof,
  expected: DeviceLinkChallenge,
  pinnedApprovingPublicKey: Uint8Array,
  explicitlyConfirmedFingerprint: string,
  nowMs: number,
): Promise<void> {
  // Snapshot mutable byte arrays before the first await to prevent substitution.
  const payload = encode(proof.challenge);
  const wanted = encode(expected);
  const newKeyBytes = bytes(proof.challenge.deviceSigningPublicKey);
  const approvingKeyBytes = bytes(pinnedApprovingPublicKey);
  const newSignature = bytes(proof.newDeviceSignature);
  const approvingSignature = bytes(proof.approvingDeviceSignature);
  if (payload.length !== wanted.length || payload.some((value, index) => value !== wanted[index]) ||
      pinnedApprovingPublicKey.length !== 32 || proof.newDeviceSignature.length !== 64 ||
      proof.approvingDeviceSignature.length !== 64 || !Number.isSafeInteger(nowMs) ||
      expected.expiresAtMs <= nowMs || expected.expiresAtMs - nowMs > 60_000 ||
      !/^[0-9a-f]{64}$/.test(explicitlyConfirmedFingerprint)) throw new PrivateChatError('link');
  try {
    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(payload))),
      value => value.toString(16).padStart(2, '0')).join('');
    if (fingerprint !== explicitlyConfirmedFingerprint) throw new PrivateChatError('link');
    const [newKey, approvingKey] = await Promise.all([
      crypto.subtle.importKey('raw', newKeyBytes, 'Ed25519', false, ['verify']),
      crypto.subtle.importKey('raw', approvingKeyBytes, 'Ed25519', false, ['verify']),
    ]);
    const valid = await Promise.all([
      crypto.subtle.verify('Ed25519', newKey, newSignature, bytes(payload)),
      crypto.subtle.verify('Ed25519', approvingKey, approvingSignature, bytes(payload)),
    ]);
    if (valid.some(value => !value)) throw new PrivateChatError('link');
  } catch { throw new PrivateChatError('link'); }
}