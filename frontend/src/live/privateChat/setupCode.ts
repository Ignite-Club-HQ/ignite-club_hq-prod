import { boundedId, bytes, canonicalPrincipal, conversationKey, decimal, PrivateChatError, type PrivateChatScope } from './scope';

export type SetupOffer = Readonly<{ version: 1; conversation: string; principal: string; deviceId: string;
  registryRevision: string; signingKey: number[]; keyPackageDigest: number[]; keyPackage: number[] }>;

export function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return a.length === b.length && Array.from(a).every((value, i) => value === b[i]);
}
export async function packageDigest(value: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(value)));
}
export function encodeSetupOffer(offer: SetupOffer): string {
  const value = new TextEncoder().encode(JSON.stringify(offer));
  if (value.length > 65_536) throw new PrivateChatError('scope');
  return btoa(Array.from(value, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function decodeSetupOffer(code: string, scope: PrivateChatScope): Promise<SetupOffer> {
  let offer: SetupOffer;
  try {
    if (!/^[A-Za-z0-9_-]{1,87382}$/.test(code)) throw new Error();
    const raw = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    offer = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(raw, c => c.charCodeAt(0))));
    if (Object.keys(offer).sort().join(',') !== 'conversation,deviceId,keyPackage,keyPackageDigest,principal,registryRevision,signingKey,version' ||
      offer.version !== 1 || offer.conversation !== conversationKey(scope) || offer.principal === scope.principal) throw new Error();
    canonicalPrincipal(offer.principal); boundedId(offer.deviceId); decimal(offer.registryRevision);
    for (const [value, max] of [[offer.signingKey, 32], [offer.keyPackageDigest, 32], [offer.keyPackage, 16_384]] as const) {
      if (!Array.isArray(value) || value.length === 0 || value.length > max || !value.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) throw new Error();
    }
    if (offer.signingKey.length !== 32 || offer.keyPackageDigest.length !== 32) throw new Error();
    if (!sameBytes(await packageDigest(new Uint8Array(offer.keyPackage)), offer.keyPackageDigest)) throw new Error();
    return Object.freeze(structuredClone(offer));
  } catch { throw new PrivateChatError('link'); }
}