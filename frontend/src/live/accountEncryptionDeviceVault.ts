import { Capacitor } from '@capacitor/core';
import { AccessControl, NativeBiometric } from '@capgo/capacitor-native-biometric';

const utf8 = new TextEncoder();
const PREFIX = 'ignite.opencloud-dev.encryption-vault.v1';
const SLOT_BYTES = 32;
const PRF_BYTES = 32;

export type EncryptionVaultScope = { identity: string; relay: string; account: string; principal: string };
export type DeviceVaultMaterial = { signerSeed: Uint8Array; serializedUnlock: Uint8Array; generation: bigint };
export type BrowserVaultBinding = { credential: string; salt: string };
type BrowserVaultRecord = BrowserVaultBinding & { nonce: string; ciphertext: string };

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

function slot(scope: EncryptionVaultScope): string {
  if (Object.values(scope).some(part => !part || part.length > 128)) throw new Error('Invalid encryption device vault scope');
  return `${PREFIX}:${JSON.stringify([scope.identity, scope.relay, scope.account, scope.principal])}`;
}

function serialize({ signerSeed, serializedUnlock, generation }: DeviceVaultMaterial): Uint8Array<ArrayBuffer> {
  const vetKeySize = serializedUnlock.length;
  if (signerSeed.length !== SLOT_BYTES || (vetKeySize !== 0 && vetKeySize !== 48) ||
      (vetKeySize === 0 ? generation !== 0n : generation < 1n) || generation > 0xffff_ffff_ffff_ffffn) {
    throw new Error('Invalid account encryption material');
  }
  const bytes = new Uint8Array(8 + SLOT_BYTES + vetKeySize);
  new DataView(bytes.buffer).setBigUint64(0, generation);
  bytes.set(signerSeed, 8);
  bytes.set(serializedUnlock, 8 + SLOT_BYTES);
  return bytes;
}

function deserialize(bytes: Uint8Array): DeviceVaultMaterial {
  try {
    if (bytes.length !== 8 + SLOT_BYTES && bytes.length !== 8 + SLOT_BYTES + 48) throw new Error('Invalid encryption vault payload');
    const generation = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0);
    if ((bytes.length === 8 + SLOT_BYTES) !== (generation === 0n)) throw new Error('Invalid encryption vault generation');
    return { generation, signerSeed: bytes.slice(8, 8 + SLOT_BYTES), serializedUnlock: bytes.slice(8 + SLOT_BYTES) };
  } finally {
    bytes.fill(0);
  }
}

// The native API is distinct from the legacy email-biometric credential. It
// binds access to the current biometric set rather than a separate UI prompt.
export async function saveNativeEncryptionVault(scope: EncryptionVaultScope, material: DeviceVaultMaterial): Promise<void> {
  if (!Capacitor.isNativePlatform()) throw new Error('Native encryption vault unavailable');
  const server = slot(scope);
  const raw = serialize(material);
  try {
    await NativeBiometric.setCredentials({ server, username: server, password: toBase64(raw),
      accessControl: AccessControl.BIOMETRY_CURRENT_SET, authValidityDuration: 0, title: 'Protect your encryption keys' });
  } finally {
    raw.fill(0);
  }
}

export async function openNativeEncryptionVault(scope: EncryptionVaultScope): Promise<DeviceVaultMaterial> {
  if (!Capacitor.isNativePlatform()) throw new Error('Native encryption vault unavailable');
  const server = slot(scope);
  const data = await NativeBiometric.getSecureCredentials({ server, title: 'Unlock encrypted content' });
  if (data.username !== server) throw new Error('Encryption vault account changed');
  return deserialize(fromBase64(data.password));
}

export async function forgetNativeEncryptionVault(scope: EncryptionVaultScope): Promise<void> {
  if (!Capacitor.isNativePlatform()) throw new Error('Native encryption vault unavailable');
  await NativeBiometric.deleteCredentials({ server: slot(scope) });
}

function browserCredentials(): CredentialsContainer {
  if (Capacitor.isNativePlatform() || !globalThis.isSecureContext || !globalThis.PublicKeyCredential || !navigator.credentials) {
    throw new Error('Browser encryption vault unavailable');
  }
  return navigator.credentials;
}

function requireDeviceVerification(authenticatorData: ArrayBuffer): void {
  // UV is 0x04. BE is 0x08, and BS is 0x10. Synced credentials cannot bind
  // this vault to a single trusted physical device.
  const flags = new Uint8Array(authenticatorData)[32];
  if ((flags & 0x1c) !== 0x04) throw new Error('Device-bound user verification required');
}

/** Call from explicit browser opt-in. Call save from a separate user action
 * where the browser requires a new gesture for a PRF assertion. */
export async function createBrowserVaultBinding(): Promise<BrowserVaultBinding> {
  const salt = random(PRF_BYTES);
  const credential = await browserCredentials().create({ publicKey: {
    challenge: random(PRF_BYTES),
    rp: { name: 'Ignite Club HQ' },
    user: { id: random(SLOT_BYTES), name: 'Ignite encryption vault', displayName: 'Ignite encryption vault' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
    attestation: 'none', timeout: 60_000, extensions: { prf: { eval: { first: salt } } },
  } });
  if (!(credential instanceof PublicKeyCredential) || !credential.getClientExtensionResults().prf?.enabled) {
    throw new Error('Device-bound browser PRF unavailable');
  }
  const response = credential.response as AuthenticatorAttestationResponse;
  requireDeviceVerification(response.getAuthenticatorData());
  return { credential: toBase64(new Uint8Array(credential.rawId)), salt: toBase64(salt) };
}

async function browserWrappingKey(binding: BrowserVaultBinding): Promise<CryptoKey> {
  const salt = fromBase64(binding.salt);
  if (salt.length !== PRF_BYTES) throw new Error('Invalid encryption vault binding');
  const credential = await browserCredentials().get({ publicKey: {
    challenge: random(PRF_BYTES), userVerification: 'required', timeout: 60_000,
    allowCredentials: [{ id: fromBase64(binding.credential), type: 'public-key', transports: ['internal'] }],
    extensions: { prf: { eval: { first: salt } } },
  } });
  if (!(credential instanceof PublicKeyCredential) || toBase64(new Uint8Array(credential.rawId)) !== binding.credential) {
    throw new Error('Encryption vault credential changed');
  }
  requireDeviceVerification((credential.response as AuthenticatorAssertionResponse).authenticatorData);
  const result = credential.getClientExtensionResults().prf?.results?.first;
  if (!result || result.byteLength !== PRF_BYTES) throw new Error('Device-bound browser PRF unavailable');
  const secret = result instanceof ArrayBuffer ? new Uint8Array(result) : new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  const material = Uint8Array.from(secret);
  try {
    return await crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    material.fill(0);
    secret.fill(0);
  }
}

const browserAad = (key: string, binding: string) => utf8.encode(JSON.stringify([location.origin, key, binding]));

/** Persists only AES-GCM ciphertext and public credential metadata. */
export async function saveBrowserEncryptionVault(scope: EncryptionVaultScope, binding: BrowserVaultBinding, material: DeviceVaultMaterial | (() => Promise<DeviceVaultMaterial>)): Promise<void> {
  const key = slot(scope);
  const wrappingKey = await browserWrappingKey(binding);
  const nonce = random(12);
  const source = typeof material === 'function' ? await material() : material;
  let raw: Uint8Array<ArrayBuffer> | undefined;
  try {
    raw = serialize(source);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: browserAad(key, binding.credential) }, wrappingKey, raw);
    const record: BrowserVaultRecord = { ...binding, nonce: toBase64(nonce), ciphertext: toBase64(new Uint8Array(ciphertext)) };
    localStorage.setItem(key, JSON.stringify(record));
  } finally {
    raw?.fill(0);
    if (typeof material === 'function') clearDeviceVaultMaterial(source);
  }
}

export async function openBrowserEncryptionVault(scope: EncryptionVaultScope): Promise<DeviceVaultMaterial> {
  const key = slot(scope);
  const stored = localStorage.getItem(key);
  if (!stored) throw new Error('Encryption vault unavailable on this device');
  const record = JSON.parse(stored) as BrowserVaultRecord;
  const nonce = fromBase64(record.nonce);
  const ciphertext = fromBase64(record.ciphertext);
  if (nonce.length !== 12 || (ciphertext.length !== 56 && ciphertext.length !== 104)) throw new Error('Invalid encryption vault ciphertext');
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: browserAad(key, record.credential) },
    await browserWrappingKey(record), ciphertext);
  return deserialize(new Uint8Array(raw));
}

export function forgetBrowserEncryptionVault(scope: EncryptionVaultScope): void { localStorage.removeItem(slot(scope)); }

export function clearDeviceVaultMaterial(material: DeviceVaultMaterial): void {
  material.signerSeed.fill(0);
  material.serializedUnlock.fill(0);
}
