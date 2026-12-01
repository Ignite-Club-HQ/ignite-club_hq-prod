import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ latest: vi.fn(), recent: vi.fn(), activity: vi.fn(), preview: vi.fn() }));
vi.mock('@/lab/fixtureDataLayer', () => ({}));
vi.mock('@/lib/profileCache', () => ({}));
vi.mock('@/live/internetIdentityAuth', () => ({ getCurrentInternetIdentity: async () => ({ getPrincipal: () => ({ toText: () => 'me' }) }) }));
vi.mock('@/live/targetRegistry', () => ({ getActiveIcpTarget: () => ({}) }));
vi.mock('@/live/features/identityAccessClient', () => ({ listLiveProfilesByIds: vi.fn() }));
vi.mock('@/live/features/membership', () => ({ getLiveMyRoleGrants: async () => [], listLiveMembershipTeams: vi.fn() }));
vi.mock('@/live/features/messaging', () => ({ listLiveLatestMessagesPage: f.latest, readMyRecentLiveConversations: f.recent,
  getLiveDirectConversation: async (_ctx: unknown, id: string) => ({ id, participant_1: 'me', participant_2: 'peer' }) }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: (_feature: string, handlers: { icp: (ctx: unknown) => unknown }) => handlers.icp({ target: {}, identity: { getPrincipal: () => ({ toText: () => 'me' }) } }) }));
vi.mock('@/live/messagingCandidates', () => ({ fetchLiveMessagingCandidates: vi.fn() }));
vi.mock('@/live/clubScopedNames', () => ({ unlockClubScopedNames: vi.fn(), unlockNamesThroughMyClubs: async () => new Map([['peer', 'Paul']]) }));
vi.mock('@/live/privateChat/automaticSetup', () => ({ isAutomaticDevTarget: () => true }));
vi.mock('@/live/domains', () => ({ connectLiveMessagingDomain: async () => ({ actor: { read_dm_vetkeys_activity: f.activity } }) }));
vi.mock('@/live/privateChat/latestInboxPreview', async importOriginal => ({ ...await importOriginal<typeof import('@/live/privateChat/latestInboxPreview')>(), latestEncryptedInboxPreview: f.preview }));
import { fetchIcpDirectConversations } from './inboxPreviewSources';

describe('encrypted DM inbox preview reads', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    f.recent.mockResolvedValue([{ kind: 'direct', conversation_id: 'dm' }]);
    f.latest.mockResolvedValue({ messages: [] });
    f.activity.mockResolvedValue([{ conversation_id: 'dm', last_message_at_ms: [2000n], message_count: 2n }]);
  });
  it('puts the latest decrypted message in the row before returning the inbox', async () => {
    f.preview.mockResolvedValue({ text: 'Latest reply', authorId: 'peer', sentAtMs: 1900, count: 2 });
    const [row] = await fetchIcpDirectConversations('me', () => []);
    expect(f.preview).toHaveBeenCalledWith(expect.anything(), 'me', 'dm', 2000, 2);
    expect(row.last_message).toMatchObject({ text: 'Latest reply', author_id: 'peer', encrypted_message_count: 2 });
    expect(row.updated_at).toBe(new Date(2000).toISOString());
  });
  it('keeps the conversation and latest activity but no fake content when decryption is unavailable', async () => {
    f.preview.mockRejectedValue(new Error('Not a participant'));
    const [row] = await fetchIcpDirectConversations('me', () => []);
    expect(row.id).toBe('dm');
    expect(row.last_message).toMatchObject({ text: '', author_id: null, encrypted_message_count: 2 });
    expect(row.updated_at).toBe(new Date(2000).toISOString());
  });
  it('keeps native ICP activity separate from the ordinary message path', async () => {
    f.latest.mockResolvedValue({ messages: [{ body: 'Ordinary reply', created_at_ms: 3000n, sender: { toText: () => 'peer' } }] });
    f.preview.mockResolvedValue({ text: 'Encrypted reply', authorId: 'peer', sentAtMs: 2000, count: 2 });
    const [row] = await fetchIcpDirectConversations('me', () => []);
    expect(row.last_message.text).toBe('Encrypted reply');
    expect(f.latest).not.toHaveBeenCalled();
  });
  it('keeps prior confirmed text and its timestamp while ordering by the newer activity', async () => {
    f.preview.mockResolvedValue({ text: 'Last confirmed reply', authorId: 'peer', sentAtMs: 1000, count: 1 });
    const [row] = await fetchIcpDirectConversations('me', () => []);
    expect(row.last_message).toMatchObject({ text: 'Last confirmed reply', created_at: new Date(1000).toISOString(), encrypted_preview_loading: true });
    expect(row.updated_at).toBe(new Date(2000).toISOString());
  });
});