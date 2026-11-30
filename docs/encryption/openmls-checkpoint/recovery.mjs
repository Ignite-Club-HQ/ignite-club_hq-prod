// Synthetic-only personal-secret backup checkpoint; never import into the app.
// High-entropy 32-byte client secret, not a password or a canister-derived key.
const encoder = new TextEncoder();
const MAX_BACKUP = 4 * 1024 * 1024;

export function syntheticSecret() {
  return crypto.getRandomValues(new Uint8Array(32));
}

function scopeBytes(scope) {
  if (!Array.isArray(scope) || scope.length !== 4 ||
      scope.some(value => typeof value !== 'string' || !value.startsWith('synthetic:') || value.length > 128)) {
    throw new Error('Backup requires a bounded synthetic environment/member/conversation/device scope');
  }
  return encoder.encode(JSON.stringify(['ignite-private-chat-backup', 1, ...scope]));
}

async function backupKey(secret, salt, scope) {
  if (!(secret instanceof Uint8Array) || secret.byteLength !== 32) {
    throw new Error('Recovery requires a 32-byte personal secret, not a password');
  }
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: scopeBytes(scope) },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function sealSyntheticBackup(plaintext, secret, scope) {
  if (!(plaintext instanceof Uint8Array) || plaintext.byteLength > MAX_BACKUP) {
    throw new Error('Backup exceeds the checkpoint limit');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await backupKey(secret, salt, scope);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv,
    additionalData: scopeBytes(scope), tagLength: 128 }, key, plaintext);
  return { format: 1, salt, iv, ciphertext: new Uint8Array(ciphertext) };
}

export async function openSyntheticBackup(record, secret, expectedScope) {
  if (record?.format !== 1 || !(record.salt instanceof Uint8Array) || record.salt.length !== 16 ||
      !(record.iv instanceof Uint8Array) || record.iv.length !== 12 ||
      !(record.ciphertext instanceof Uint8Array) || record.ciphertext.length < 16 ||
      record.ciphertext.length > MAX_BACKUP + 16) {
    throw new Error('Backup format or size is invalid');
  }
  const key = await backupKey(secret, record.salt, expectedScope);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.iv,
      additionalData: scopeBytes(expectedScope), tagLength: 128 }, key, record.ciphertext));
  } catch {
    throw new Error('Backup could not be unlocked with this personal secret and scope');
  }
}