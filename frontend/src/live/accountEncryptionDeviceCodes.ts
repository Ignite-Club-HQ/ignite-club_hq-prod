import type { DeviceApproval } from './accountEncryptionPilot';

function encode(prefix: string, bytes: Uint8Array): string {
  return prefix + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(prefix: string, text: string, length: number): Uint8Array {
  const code = text.trim();
  const value = code.slice(prefix.length);
  if (!code.startsWith(prefix) || value.length !== Math.ceil(length * 4 / 3) || !/^[\w-]+$/.test(value)) throw new Error('Invalid encryption device code');
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
  if (bytes.length !== length || encode(prefix, bytes) !== code) throw new Error('Invalid encryption device code');
  return bytes;
}

export const recoveryCode = (seed: Uint8Array) => encode('IGR1-', seed);
export const recoverySeed = (code: string) => decode('IGR1-', code, 32);

export function deviceApprovalCode(request: DeviceApproval): string {
  const bytes = new Uint8Array(144);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(0, request.revision);
  view.setBigUint64(8, request.expiresAt);
  bytes.set(request.device, 16);
  bytes.set(request.approver, 48);
  bytes.set(request.signature, 80);
  return encode('IGA1-', bytes);
}

export function parseDeviceApproval(code: string): DeviceApproval {
  const bytes = decode('IGA1-', code, 144);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { revision: view.getBigUint64(0), expiresAt: view.getBigUint64(8), device: bytes.slice(16, 48),
    approver: bytes.slice(48, 80), signature: bytes.slice(80) };
}
