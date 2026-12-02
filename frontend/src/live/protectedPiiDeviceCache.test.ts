import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAuthorizedDevicePiiKey, loadStoredClubKey, storeAuthorizedDevicePiiKey, storeClubKey } from './deviceMediaCache';
import { retirePrivateProfileSession } from './privateProfileSession';
import { installProtectedPiiDeviceVault } from './protectedPiiDeviceCache';

vi.mock('./opencloudEnvironment', () => ({ opencloudEnvironment: () => 'opencloud-dev' }));

const relay = 'ekzhk-jaaaa-aaac5-aadya-cai';
const slot = `ignite.clubkey.v1:${relay}:principal-a:club-1`;
const data = new Uint8Array(48).fill(50);

async function install(authorize = vi.fn(async () => true), generation = 1n) {
  const key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(4), 'AES-GCM', false, ['encrypt', 'decrypt']);
  installProtectedPiiDeviceVault({ account: 'account-a', principal: 'principal-a', key, generation, authorize });
  return authorize;
}

beforeEach(() => { localStorage.clear(); vi.stubGlobal('crypto', webcrypto); });
afterEach(() => { retirePrivateProfileSession(); vi.unstubAllGlobals(); });

describe('DEV saved PII keys', () => {
  it('purges unprotected DEV keys, leaving other origins and authorities alone', async () => {
    localStorage.setItem(slot, JSON.stringify({ k: 'old', exp: Date.now() + 100_000 }));
    const other = 'arbitrary-other-pii';
    storeClubKey(other, 'principal-a', 'club-1', data);
    await expect(loadAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1')).resolves.toBeNull();
    expect(localStorage.getItem(slot)).toBeNull();
    expect(loadStoredClubKey(other, 'principal-a', 'club-1')).toEqual(data);
    storeClubKey(relay, 'principal-a', 'club-1', data);
    expect(localStorage.getItem(slot)).toBeNull();
  });

  it('stores authenticated ciphertext, checks current device access and retires on logout', async () => {
    const authorize = await install();
    await storeAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1', data);
    expect(JSON.parse(localStorage.getItem(slot)!)).toEqual(expect.objectContaining({ v: 2, sealed: expect.any(String) }));
    expect(localStorage.getItem(slot)).not.toContain(btoa(String.fromCharCode(...data)));
    expect(loadStoredClubKey(relay, 'principal-a', 'club-1')).toBeNull();
    const copies = await Promise.all([
      loadAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1'),
      loadAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1'),
    ]);
    expect(copies.map(copy => Array.from(copy ?? []))).toEqual([Array.from(data), Array.from(data)]);
    expect(authorize).toHaveBeenCalledTimes(1);
    localStorage.setItem(slot.replace('club-1', 'club-2'), localStorage.getItem(slot)!);
    await expect(loadAuthorizedDevicePiiKey(relay, 'principal-a', 'club-2')).resolves.toBeNull();
    await expect(loadAuthorizedDevicePiiKey(relay, 'principal-b', 'club-1')).resolves.toBeNull();
    retirePrivateProfileSession();
    await expect(loadAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1')).resolves.toBeNull();
  });

  it('refuses saved keys after registry revocation or a generation change', async () => {
    const authorized = await install();
    await storeAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1', data);
    authorized.mockResolvedValueOnce(false);
    await expect(loadAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1')).resolves.toBeNull();
    const rotated = await install(undefined, 2n);
    await expect(loadAuthorizedDevicePiiKey(relay, 'principal-a', 'club-1')).resolves.toBeNull();
    expect(rotated).not.toHaveBeenCalled();
  });
});
