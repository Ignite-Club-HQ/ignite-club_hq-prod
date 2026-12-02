import { Principal } from '@icp-sdk/core/principal';
import type { FeatureBackendContext } from './featureRouter';
import { capturePrivateProfileSession } from './privateProfileSession';
import { connectVersionedClubAudience, versionedGalleryStore } from './versionedClubAudience';

const tag = new TextEncoder().encode('IG PHEv1');

export function versionedGalleryClub(path: string): string | undefined {
  const [root, club, folder, leaf, extra] = path.split('/');
  if (root !== 'clubs' || !club || club.length > 64 || folder !== 'gallery-v2' || !leaf || extra !== undefined) return undefined;
  return club;
}

export function galleryUploadPath(ctx: FeatureBackendContext, club: string, leaf: string): string {
  return import.meta.env.IGNITE_LIVE_DEV_VERSIONED_GALLERY === '1' && versionedGalleryStore(ctx)
    ? `clubs/${club}/gallery-v2/${leaf}` : `clubs/${club}/${leaf}`;
}

function record(path: string, owner: Principal, epoch: bigint) {
  return { id: path, author: owner, purpose: 'photo' as const, revision: epoch };
}

export async function encryptVersionedGalleryPhoto(ctx: FeatureBackendContext, path: string, plaintext: Uint8Array): Promise<Uint8Array> {
  const club = versionedGalleryClub(path);
  if (!club || !versionedGalleryStore(ctx) || import.meta.env.IGNITE_LIVE_DEV_VERSIONED_GALLERY !== '1') throw new Error('Versioned gallery unavailable');
  const active = capturePrivateProfileSession();
  const owner = ctx.identity.getPrincipal();
  const keys = await connectVersionedClubAudience(ctx, club, 'photos', active);
  const { epoch, key } = await keys.current();
  const ciphertext = await key.encrypt(record(path, owner, epoch), plaintext);
  active();
  const sender = owner.toUint8Array();
  const out = new Uint8Array(17 + sender.length + ciphertext.length);
  out.set(tag);
  new DataView(out.buffer).setBigUint64(8, epoch);
  out[16] = sender.length;
  out.set(sender, 17);
  out.set(ciphertext, 17 + sender.length);
  return out;
}

export async function decryptVersionedGalleryPhoto(ctx: FeatureBackendContext, store: string, path: string, frame: Uint8Array): Promise<Uint8Array> {
  const club = versionedGalleryClub(path);
  if (!club || versionedGalleryStore(ctx) !== store || frame.length < 47 || !tag.every((byte, i) => frame[i] === byte)) {
    throw new Error('Invalid versioned gallery photo');
  }
  const size = frame[16];
  if (size < 1 || size > 29 || frame.length < 17 + size + 29) throw new Error('Invalid gallery photo author');
  const author = Principal.fromUint8Array(frame.subarray(17, 17 + size));
  const epoch = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getBigUint64(8);
  if (author.isAnonymous() || epoch === 0n) throw new Error('Invalid gallery photo scope');
  const active = capturePrivateProfileSession();
  const keys = await connectVersionedClubAudience(ctx, club, 'photos', active);
  const key = await keys.open(epoch);
  if (!key) throw new Error('This photo is outside your encrypted gallery history');
  const clear = await key.decrypt(record(path, author, epoch), frame.subarray(17 + size));
  try { active(); return clear; }
  catch (error) { clear.fill(0); throw error; }
}
