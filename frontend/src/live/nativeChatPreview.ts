import { formatMessagePreview } from '@/lib/messagePreview';
import { onPrivateProfileSessionRetired } from './privateProfileSession';

type Target = { recipient: string; public_key: string; auth_secret: string };
export type SealedNativePreview = { recipient: string; public_key: string; payload: string };

const encode = new TextEncoder();
const maxTargets = 64;
const recordSize = 4096;
let directories = new WeakMap<object, Map<string, { until: number; rows: Promise<readonly Target[]> }>>();
onPrivateProfileSessionRetired(() => { directories = new WeakMap(); });

function previewTargets(owner: object, scope: string, load: () => Promise<readonly Target[]>) {
  let scopes = directories.get(owner);
  if (!scopes) directories.set(owner, scopes = new Map());
  const current = scopes.get(scope);
  if (current && current.until > Date.now()) return current.rows;
  if (scopes.size >= 24) scopes.delete(scopes.keys().next().value ?? '');
  const rows = load().catch(error => {
    if (scopes.get(scope)?.rows === rows) scopes.delete(scope);
    throw error;
  });
  scopes.set(scope, { rows, until: Date.now() + 30_000 });
  return rows;
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode64(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

function join(...parts: readonly Uint8Array[]) {
  const result = new Uint8Array(parts.reduce((n, item) => n + item.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

async function hkdf(key: CryptoKey, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number) {
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
}

/** RFC 8291 Web Push content encoding, using one final RFC 8188 record. */
async function seal(target: Target, scope: string, binding: string, text: string, expiresAtMs: number): Promise<SealedNativePreview | undefined> {
  if (!/^[A-Za-z0-9_-]{87}$/.test(target.public_key) || !/^[A-Za-z0-9_-]{22}$/.test(target.auth_secret)) return;
  const receiver = decode64(target.public_key);
  const auth = decode64(target.auth_secret);
  const algorithm = { name: 'ECDH', namedCurve: 'P-256' };
  const remote = await crypto.subtle.importKey('raw', receiver, algorithm, false, []);
  const ephemeral = await crypto.subtle.generateKey(algorithm, false, ['deriveBits']);
  const sender = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: remote }, ephemeral.privateKey, 256);
  const source = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const ikm = await hkdf(source, auth, join(encode.encode('WebPush: info\0'), receiver, sender), 32);
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const [cek, nonce] = await Promise.all([
    hkdf(key, salt, encode.encode('Content-Encoding: aes128gcm\0'), 16),
    hkdf(key, salt, encode.encode('Content-Encoding: nonce\0'), 12),
  ]);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = encode.encode(JSON.stringify([target.recipient, scope, binding, text, expiresAtMs]));
  if (body.length > 1000) return;
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, join(body, Uint8Array.of(2))));
  const header = new Uint8Array(5);
  new DataView(header.buffer).setUint32(0, recordSize);
  header[4] = sender.length;
  return { recipient: target.recipient, public_key: target.public_key, payload: base64url(join(salt, header, sender, ciphertext)) };
}

export async function prepareNativeChatPreviews(
  loadTargets: () => Promise<readonly Target[]>, scope: string, binding: string, body: string,
  directoryOwner?: object, expiresAtMs = Date.now() + 5 * 60_000, timeoutMs = 4000,
): Promise<SealedNativePreview[]> {
  const preview = Array.from(formatMessagePreview(body).trim()).slice(0, 140).join('');
  if (!preview || !scope || scope.length > 200 || !binding || binding.length > 128) return [];
  // Preview outages never stop or ambiguously retry the actual message send.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const targets = await (directoryOwner ? previewTargets(directoryOwner, scope, loadTargets) : loadTargets());
        const encrypted = await Promise.allSettled(targets.slice(0, maxTargets).map(target => seal(target, scope, binding, preview, expiresAtMs)));
        return encrypted.flatMap(value => value.status === 'fulfilled' && value.value ? [value.value] : []);
      })(),
      new Promise<SealedNativePreview[]>(resolve => { timer = setTimeout(() => resolve([]), timeoutMs); }),
    ]);
  } catch { return []; }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
