import { Capacitor } from '@capacitor/core';
import { PrivateChatError } from './scope';

/**
 * Device storage key custody.
 * - Web: nonextractable WebCrypto key kept by IndexedDB structured clone.
 * - Android/iPhone: 32 random bytes held in the platform secure store
 *   (Android Keystore-encrypted storage / iOS Keychain) through the native
 *   credentials plugin; only a nonextractable imported key lives in memory.
 * The raw bytes never reach IndexedDB, logs or the server.
 */
export const usesNativeKeyCustody = () => Capacitor.isNativePlatform();

async function entryName(slot: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(slot)));
  return `ignite-private-chat-${Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')}`;
}
const importRaw = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw as unknown as ArrayBuffer, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const b64 = (v: Uint8Array) => btoa(String.fromCharCode(...v));

export async function createDeviceKey(slot: string): Promise<CryptoKey> {
  if (!usesNativeKeyCustody()) return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const { NativeBiometric } = await import('@capgo/capacitor-native-biometric');
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const server = await entryName(slot);
    await NativeBiometric.setCredentials({ server, username: 'device-key', password: b64(raw) });
    const back = await NativeBiometric.getCredentials({ server });
    if (back.password !== b64(raw)) throw new PrivateChatError('storage');
    return await importRaw(raw);
  } catch (e) { throw e instanceof PrivateChatError ? e : new PrivateChatError('storage'); }
  finally { raw.fill(0); }
}

export async function loadDeviceKey(slot: string): Promise<CryptoKey> {
  const { NativeBiometric } = await import('@capgo/capacitor-native-biometric');
  let raw: Uint8Array | undefined;
  try {
    const { password } = await NativeBiometric.getCredentials({ server: await entryName(slot) });
    raw = Uint8Array.from(atob(password), c => c.charCodeAt(0));
    if (raw.length !== 32) throw new PrivateChatError('storage');
    return await importRaw(raw);
  } catch (e) { throw e instanceof PrivateChatError ? e : new PrivateChatError('storage'); }
  finally { raw?.fill(0); }
}
