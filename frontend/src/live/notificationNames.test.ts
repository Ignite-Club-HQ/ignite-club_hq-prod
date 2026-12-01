import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
const mocks = vi.hoisted(() => ({ profiles: vi.fn(), window: vi.fn() }));
vi.mock('./features/identityAccessClient', () => ({ listLiveProfilesByIds: mocks.profiles }));
vi.mock('./features/messaging', () => ({ getLiveMessageWindow: mocks.window }));
vi.mock('./contentRouting', () => ({ readContentInScope: (ctx: unknown, _feature: unknown, _scope: unknown, read: (c: unknown) => unknown) => read(ctx) }));
import { hydrateNotificationNames } from './notificationNames';
import { retirePrivateProfileSession } from './privateProfileSession';
import type { FeatureBackendContext } from './featureRouter';

const sender = 'rrkah-fqaaa-aaaaa-aaaaq-cai';
const reference = `pii-display-name:v1:ekzhk-jaaaa-aaac5-aadya-cai:${sender}`;
const ctx = {} as FeatureBackendContext;
const row = { kind: 'message_chat', club: 'dm-1', idempotency_key: 'msg-dm-1-1', body: `${reference}\u001fTest` };
beforeEach(() => { vi.clearAllMocks(); mocks.profiles.mockResolvedValue([{ account_id: sender, display_name: 'Paul Cranwell' }]); });
describe('recipient-authorized ICP notification names', () => {
  it('unlocks the saved sender name without changing a stored notification', async () => {
    const result = await hydrateNotificationNames(ctx, [row]);
    expect(result[0].body).toBe('Paul Cranwell\u001fTest');
    expect(row.body).toBe(`${reference}\u001fTest`);
    expect(mocks.profiles).toHaveBeenCalledWith(ctx, [sender]);
    expect(mocks.window).not.toHaveBeenCalled();
  });
  it('repairs display of old truncated references using the exact message sender', async () => {
    mocks.window.mockResolvedValue({ messages: [{ id: row.idempotency_key, sender: Principal.fromText(sender) }] });
    const result = await hydrateNotificationNames(ctx, [{ ...row, body: `${reference.slice(0, 60)} · U12\u001fTest` }]);
    expect(result[0].body).toBe('Paul Cranwell · U12\u001fTest');
    expect(mocks.window).toHaveBeenCalledWith(ctx, 'dm-1', 'msg-dm-1-1');
  });
  it('never displays a private reference when authorized name reads fail', async () => {
    mocks.profiles.mockRejectedValue(new Error('denied'));
    expect((await hydrateNotificationNames(ctx, [row]))[0].body).toBe('New message\u001fTest');
  });
  it('does not unlock ordinary plaintext alerts or message text', async () => {
    const ordinary = { ...row, body: 'Sam Lee\u001fpii-display-name:message-text' };
    expect(await hydrateNotificationNames(ctx, [ordinary])).toEqual([ordinary]);
    expect(mocks.profiles).not.toHaveBeenCalled();
  });
  it('discards names if the account session retires while reading', async () => {
    mocks.profiles.mockImplementation(async () => { retirePrivateProfileSession(); return [{ account_id: sender, display_name: 'Paul Cranwell' }]; });
    await expect(hydrateNotificationNames(ctx, [row])).rejects.toThrow('retired');
  });
});