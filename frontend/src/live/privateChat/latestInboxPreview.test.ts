import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ read: vi.fn(), remember: vi.fn(), acquire: vi.fn() }));
vi.mock('./encryptedPreviewMemory', () => ({ readEncryptedPreview: f.read, rememberEncryptedPreview: f.remember }));
vi.mock('./automaticSetup', () => ({ acquireAutomaticDevSetup: f.acquire }));
import { isLatestEncryptedPreview, latestEncryptedInboxPreview, lastConfirmedEncryptedPreview, encryptedInboxPreviewState } from './latestInboxPreview';

describe('latest encrypted inbox content', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  const preview = { text: 'Latest reply', sentAtMs: 1000, authorId: 'peer', count: 2 };
  function connection(phase = 'ready', messages = [{ body: preview.text, sentAtMs: 1000, author: 'peer', delivery: 'confirmed' as const }]) {
    const session = { scope: { principal: 'me', conversationId: 'dm' }, refresh: vi.fn(), getSnapshot: () => ({ phase, messages }) };
    const lease = { setup: { inspect: vi.fn().mockResolvedValue({ empty: false, session: [{}] }), advance: vi.fn().mockResolvedValue({ kind: 'ready', session }) }, release: vi.fn() };
    f.acquire.mockResolvedValue(lease);
    return { lease, session };
  }
  it('uses the latest account-scoped decrypted content without another setup', async () => {
    f.read.mockReturnValue(preview);
    expect(await latestEncryptedInboxPreview('me', 'dm', 1000, 2)).toEqual(preview);
    expect(f.read).toHaveBeenCalledWith('me', 'dm');
    expect(f.acquire).not.toHaveBeenCalled();
  });
  it('does not mistake an older message within five seconds for the latest', () => {
    expect(isLatestEncryptedPreview(preview, 2000, 3)).toBe(false);
    expect(isLatestEncryptedPreview(preview, 2000, 2)).toBe(true);
  });
  it('decrypts the latest reply through the existing session and releases the lease', async () => {
    const { lease, session } = connection();
    expect(await latestEncryptedInboxPreview('me', 'dm', 1000, 1)).toMatchObject({ text: 'Latest reply', authorId: 'peer' });
    expect(session.refresh).toHaveBeenCalledOnce();
    expect(f.remember).toHaveBeenCalledWith('me', 'dm', expect.objectContaining({ text: 'Latest reply' }));
    expect(lease.release).toHaveBeenCalledOnce();
  });
  it('retains the last confirmed message with its actual date while a newer unread message loads', async () => {
    const { lease } = connection();
    const saved = await latestEncryptedInboxPreview('me', 'dm', 2000, 3);
    expect(saved).toMatchObject({ text: 'Latest reply', sentAtMs: 1000 });
    expect(encryptedInboxPreviewState(saved, 2000, 3)).toMatchObject({ text: 'Latest reply', created_at: new Date(1000).toISOString(), encrypted_preview_loading: true });
    expect(lease.release).toHaveBeenCalledOnce();
  });
  it('returns the account-scoped prior confirmed preview without waiting for newer decryption', async () => {
    f.read.mockReturnValue(preview);
    const { session } = connection();
    let finish: () => void = () => undefined;
    session.refresh.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    expect(await latestEncryptedInboxPreview('me', 'dm', 2000, 3)).toEqual(preview);
    await vi.waitFor(() => expect(session.refresh).toHaveBeenCalledOnce());
    finish(); await vi.waitFor(() => expect(f.remember).toHaveBeenCalled());
  });
  it('never selects an unconfirmed outgoing message instead of confirmed history', () => {
    const saved = lastConfirmedEncryptedPreview([
      { body: 'Confirmed reply', sentAtMs: 1000, author: 'peer', delivery: 'confirmed' },
      { body: 'Not yet sent', sentAtMs: 2000, author: 'me', delivery: 'unconfirmed' },
    ]);
    expect(saved).toEqual({ text: 'Confirmed reply', sentAtMs: 1000, authorId: 'peer', count: 1 });
    expect(lastConfirmedEncryptedPreview([{ body: 'Not yet sent', sentAtMs: 2000, author: 'me', delivery: 'unconfirmed' }])).toBeUndefined();
  });
  it.each(['locked', 'error', 'closed'])('does not reveal content from a %s session', async phase => {
    connection(phase);
    expect(await latestEncryptedInboxPreview('me', 'dm', 1000, 1)).toBeUndefined();
    expect(f.remember).not.toHaveBeenCalled();
  });
  it('preserves authorization failures and releases the lease', async () => {
    const { lease } = connection();
    lease.setup.inspect.mockRejectedValue(new Error('Not a participant'));
    await expect(latestEncryptedInboxPreview('me', 'dm', 1000, 1)).rejects.toThrow('Not a participant');
    expect(lease.release).toHaveBeenCalledOnce();
    expect(f.remember).not.toHaveBeenCalled();
  });
  it('does not reveal another account session', async () => {
    const { session } = connection(); session.scope.principal = 'someone-else';
    expect(await latestEncryptedInboxPreview('me', 'dm', 1000, 1)).toBeUndefined();
    expect(session.refresh).not.toHaveBeenCalled();
  });
});