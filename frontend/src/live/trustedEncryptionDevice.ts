import type { Ed25519KeyIdentity } from '@icp-sdk/core/identity';
import type { AccountEncryptionPilot } from './accountEncryptionPilot';
import { onPrivateProfileSessionRetired } from './privateProfileSession';

let current: { principal: string; pilot: AccountEncryptionPilot; signer: Ed25519KeyIdentity; seed: Uint8Array } | undefined;

export function getTrustedEncryptionDevice(principal: string) {
  if (current?.principal !== principal) return undefined;
  return { pilot: current.pilot, signer: current.signer };
}

export function copyTrustedEncryptionDeviceSeed(principal: string): Uint8Array | undefined {
  return current?.principal === principal ? Uint8Array.from(current.seed) : undefined;
}

export function keepTrustedEncryptionDevice(principal: string, pilot: AccountEncryptionPilot, signer: Ed25519KeyIdentity, seed: Uint8Array): void {
  if (current?.pilot === pilot && current.principal === principal && current.seed.every((value, index) => value === seed[index])) return;
  current?.seed.fill(0);
  if (current?.pilot !== pilot) current?.pilot.close();
  current = { principal, pilot, signer, seed: Uint8Array.from(seed) };
}

export function clearTrustedEncryptionDevice(principal?: string, close = true): void {
  if (!current || (principal && current.principal !== principal)) return;
  current.seed.fill(0);
  if (close) current.pilot.close();
  current = undefined;
}

onPrivateProfileSessionRetired(() => clearTrustedEncryptionDevice());
