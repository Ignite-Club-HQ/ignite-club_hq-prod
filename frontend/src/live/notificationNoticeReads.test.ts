import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from './featureRouter';

const mocks = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), hydrate: vi.fn(), scope: vi.fn(), prefetch: vi.fn() }));
vi.mock('./domains', () => ({ connectLiveNotificationQueue: async () => ({ actor: { list_inbox: mocks.list, get_notification: mocks.get } }) }));
vi.mock('./notificationNames', () => ({ hydrateNotificationNames: mocks.hydrate }));
vi.mock('./notificationInboxScope', () => ({ scopeNotificationInbox: mocks.scope }));
vi.mock('./icpSubstitutionInboxPreview', () => ({ prefetchIcpSubstitutionInboxPreviews: mocks.prefetch }));
vi.mock('@/lib/pushTokenHandover', () => ({ markSecurePushRegistered: vi.fn() }));
import { getLiveNotification, listLiveInbox, listLiveInboxRows } from './features/notifications';

const ctx = {} as FeatureBackendContext;
const row = { id: 'alert-1', user: 'recipient', club: 'dm-1', kind: 'message_chat', body: 'private-name-reference\u001fTest',
  idempotency_key: 'msg-1', related_id: ['dm-1'], read: false, created_at_ms: 123n };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.hydrate.mockImplementation(async (_ctx, rows) => rows.map((item: typeof row) => ({ ...item, body: 'Paul Cranwell\u001fTest' })));
  mocks.list.mockResolvedValue({ Ok: [row] });
  mocks.get.mockResolvedValue([row]);
  mocks.scope.mockImplementation(async (_ctx, rows) => rows);
});
describe('ICP notice reads', () => {
  it('reads conversation-scoped encrypted alerts before applying the selected club filter', async () => {
    const [notice] = await listLiveInbox(ctx, 'recipient', 'club-a', 40);
    expect(notice.id).toBe(row.id);
    expect(mocks.list).toHaveBeenCalledWith('recipient', [], 500);
    expect(mocks.scope).toHaveBeenCalledWith(ctx, [row], 'club-a');
  });
  it('formats the list after recipient-authorized names without changing read state or navigation', async () => {
    const [notice] = await listLiveInbox(ctx, 'recipient', null);
    expect(notice.body).toContain('Paul Cranwell');
    expect(notice.body).not.toContain('Test');
    expect(notice.body).not.toContain('private-name-reference');
    expect({ ...notice, body: row.body }).toEqual(row);
    expect(mocks.list).toHaveBeenCalledWith('recipient', [], 500);
    expect(mocks.hydrate).toHaveBeenCalledWith(ctx, [row]);
    expect(mocks.prefetch).toHaveBeenCalledBefore(mocks.hydrate);
    expect(mocks.prefetch).toHaveBeenCalledWith(ctx, [row]);
  });
  it('reads inbox metadata without unlocking private names for badge and delivery recovery callers', async () => {
    expect(await listLiveInboxRows(ctx, 'recipient', 'club-a')).toEqual([row]);
    expect(mocks.scope).toHaveBeenCalledWith(ctx, [row], 'club-a');
    expect(mocks.hydrate).not.toHaveBeenCalled();
    expect(mocks.prefetch).not.toHaveBeenCalled();
  });
  it('uses the identical notice for single-row reads and the list', async () => {
    const single = await getLiveNotification(ctx, row.id);
    const [listed] = await listLiveInbox(ctx, 'recipient', null);
    expect(single).toEqual(listed);
    expect(row.body).toContain('Test');
  });
  it('does not fabricate a missing notification', async () => {
    mocks.get.mockResolvedValue([]);
    await expect(getLiveNotification(ctx, row.id)).rejects.toThrow('not found');
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });
  it('does not replace a denied read with an empty inbox or unverified data', async () => {
    mocks.list.mockResolvedValue({ Err: 'Access denied' });
    await expect(listLiveInbox(ctx, 'recipient', null)).rejects.toThrow();
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });
});
