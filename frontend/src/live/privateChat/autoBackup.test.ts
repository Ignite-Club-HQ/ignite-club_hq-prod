import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { backupNow, loadCloudBackup, mergeThreads, resetAutoBackup, setBackupCloudForTests } from './autoBackup';
import { clearRestoredThreads, newRecoveryKey, readAllRestored, saveRecoveryKey } from './chatBackup';
import { rememberEncryptedThread } from './encryptedPreviewMemory';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
let stored: Uint8Array | undefined;
beforeEach(() => { stored = undefined; localStorage.clear(); clearRestoredThreads(); resetAutoBackup();
  setBackupCloudForTests({ put: async b => { stored = b; }, read: async () => stored }); });
const msg = (id: string, at: number) => ({ id, author: 'a', body: id, sentAtMs: at, delivery: 'confirmed' as const });

describe('automatic encrypted backup', () => {
  it('stores only ciphertext and restores on a new device with the key', async () => {
    const key = newRecoveryKey(); saveRecoveryKey('acct', key);
    rememberEncryptedThread('acct', 'c1', [msg('secret hello', 1)]);
    expect(await backupNow('acct')).toBe(1);
    expect(new TextDecoder().decode(stored)).not.toContain('secret hello');
    clearRestoredThreads(); resetAutoBackup(); localStorage.clear();
    await loadCloudBackup('acct', key);
    expect(readAllRestored('acct').c1.map(m => m.body)).toEqual(['secret hello']);
  });
  it('keeps chats already in the backup that this device has not opened', async () => {
    const key = newRecoveryKey(); saveRecoveryKey('acct', key);
    rememberEncryptedThread('acct', 'c1', [msg('one', 1)]);
    await backupNow('acct');
    clearRestoredThreads(); resetAutoBackup();
    rememberEncryptedThread('acct', 'c2', [msg('two', 2)]);
    await backupNow('acct');
    clearRestoredThreads(); resetAutoBackup();
    await loadCloudBackup('acct', key);
    expect(Object.keys(readAllRestored('acct')).sort()).toEqual(['c1', 'c2']);
  });
  it('does nothing until backup is turned on', async () => {
    rememberEncryptedThread('acct', 'c1', [msg('x', 1)]);
    expect(await backupNow('acct')).toBe(0);
    expect(stored).toBeUndefined();
  });
  it('merges without duplicates', () => {
    const m = { id: 'm', author: 'a', body: 'b', sentAtMs: 1 };
    expect(mergeThreads({ c: [m] }, { c: [{ ...m, id: 'other' }] }).c).toHaveLength(1);
  });
});
