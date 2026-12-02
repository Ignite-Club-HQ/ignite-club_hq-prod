import { describe, expect, it, vi } from 'vitest';
import { trackEncryptedSend, withEncryptedSendLogout } from './sendLogout';

function deferred() {
  let resolve: (ok: boolean) => void = () => undefined;
  const promise = new Promise<boolean>(done => { resolve = done; });
  return { promise, resolve };
}

describe('encrypted sends and explicit logout', () => {
  it('waits for all already-started sends before retiring the account', async () => {
    const a = deferred(); const b = deferred(); const cleanup = vi.fn(async () => undefined);
    const first = trackEncryptedSend('owner', () => a.promise);
    const second = trackEncryptedSend('owner', () => b.promise);
    const logout = withEncryptedSendLogout('owner', cleanup);
    a.resolve(true); await first;
    expect(cleanup).not.toHaveBeenCalled();
    b.resolve(true); await second; await logout;
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('refuses new sends while logout drains but does not affect another account', async () => {
    const wait = deferred(); const cleanup = deferred(); const send = vi.fn(async () => true);
    const first = trackEncryptedSend('owner', () => wait.promise);
    const logout = withEncryptedSendLogout('owner', () => cleanup.promise);
    expect(await trackEncryptedSend('owner', send)).toBe(false); expect(send).not.toHaveBeenCalled();
    expect(await trackEncryptedSend('other', send)).toBe(true);
    wait.resolve(true); await first;
    await Promise.resolve();
    expect(await trackEncryptedSend('owner', send)).toBe(false);
    cleanup.resolve(true); await logout;
    expect(await trackEncryptedSend('owner', send)).toBe(true);
  });

  it('keeps the account open when a sending message fails, without replaying it', async () => {
    const wait = deferred(); const cleanup = vi.fn(async () => undefined);
    const send = vi.fn(() => wait.promise);
    const first = trackEncryptedSend('owner', send);
    const logout = withEncryptedSendLogout('owner', cleanup);
    const failed = expect(logout).rejects.toThrow('could not be confirmed');
    wait.resolve(false); await first; await failed;
    expect(cleanup).not.toHaveBeenCalled(); expect(send).toHaveBeenCalledTimes(1);
    expect(await trackEncryptedSend('owner', async () => true)).toBe(true);
  });

  it('keeps a stuck send alive after the bounded logout wait', async () => {
    vi.useFakeTimers();
    try {
      const wait = deferred(); const cleanup = vi.fn(async () => undefined);
      const first = trackEncryptedSend('owner', () => wait.promise);
      const logout = withEncryptedSendLogout('owner', cleanup);
      const timedOut = expect(logout).rejects.toThrow('still sending');
      await vi.advanceTimersByTimeAsync(30_000); await timedOut;
      expect(cleanup).not.toHaveBeenCalled();
      wait.resolve(true); expect(await first).toBe(true);
      await withEncryptedSendLogout('owner', cleanup);
      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});