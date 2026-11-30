import { beforeAll, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { mergeRestored, newRecoveryKey, openChatBackup, parseRecoveryKey, sealChatBackup } from './chatBackup';

beforeAll(() => vi.stubGlobal('crypto', webcrypto));
const threads = { c1: [{ id: 'm1', author: 'a', body: 'hello 👋', sentAtMs: 10 }] };

describe('encrypted chat backup', () => {
  it('restores with the personal recovery key', async () => {
    const key = newRecoveryKey();
    const file = await sealChatBackup('acct', threads, key);
    expect(file).not.toContain('hello');
    expect(await openChatBackup('acct', file, key)).toEqual(threads);
  });
  it('refuses a different key', async () => {
    const file = await sealChatBackup('acct', threads, newRecoveryKey());
    await expect(openChatBackup('acct', file, newRecoveryKey())).rejects.toThrow();
  });
  it('refuses another account', async () => {
    const key = newRecoveryKey();
    const file = await sealChatBackup('acct', threads, key);
    await expect(openChatBackup('other', file.replace('"acct"', '"other"'), key)).rejects.toThrow();
  });
  it('accepts keys with spaces and rejects short keys', () => {
    expect(parseRecoveryKey(newRecoveryKey())).toHaveLength(32);
    expect(() => parseRecoveryKey('abcd')).toThrow();
  });
  it('merges restored history without duplicates', () => {
    const live = [{ id: 'm1', author: 'a', body: 'hello 👋', sentAtMs: 10 }, { id: 'm2', author: 'b', body: 'x', sentAtMs: 20 }];
    const merged = mergeRestored(live, [...threads.c1, { id: 'm0', author: 'b', body: 'old', sentAtMs: 1 }], m => m);
    expect(merged.map(m => m.id)).toEqual(['m0', 'm1', 'm2']);
  });
});
