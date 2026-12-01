// Isolated prototype: no production routing or key retrieval changes.
export type DmCipherScope = Readonly<{
  authority: string;
  conversation: string;
  message: string;
  sender: string;
}>;
export type DmCipherEnvelope = Readonly<{
  version: 1;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}>;
const encoder = new TextEncoder();
function aad(scope: DmCipherScope): Uint8Array<ArrayBuffer> {
  const parts = [scope.authority, scope.conversation, scope.message, scope.sender];
  if (parts.some(p => !p || p.length > 512)) throw new Error("Invalid DM cipher scope");
  return encoder.encode(JSON.stringify(["ignite-dm-vetkeys-v1", ...parts]));
}
function validateKey(key: CryptoKey): void {
  const algorithm = key.algorithm as AesKeyAlgorithm;
  if (key.type !== "secret" || key.extractable || algorithm.name !== "AES-GCM" || algorithm.length !== 256) {
    throw new Error("Expected non-extractable AES-256-GCM key");
  }
}
export async function encryptDmMessage(key: CryptoKey, scope: DmCipherScope, plaintext: Uint8Array): Promise<DmCipherEnvelope> {
  validateKey(key);
  if (plaintext.byteLength > 16384) throw new Error("DM message too large");
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad(scope), tagLength: 128 },
    key, new Uint8Array(plaintext)
  );
  return { version: 1, nonce, ciphertext: new Uint8Array(ciphertext) };
}
export async function decryptDmMessage(key: CryptoKey, scope: DmCipherScope, envelope: DmCipherEnvelope): Promise<Uint8Array> {
  validateKey(key);
  if (envelope.version !== 1 || envelope.nonce.byteLength !== 12 ||
      envelope.ciphertext.byteLength < 16 || envelope.ciphertext.byteLength > 16400) {
    throw new Error("Invalid DM cipher envelope");
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(envelope.nonce), additionalData: aad(scope), tagLength: 128 },
    key, new Uint8Array(envelope.ciphertext)
  );
  return new Uint8Array(plaintext);
}
