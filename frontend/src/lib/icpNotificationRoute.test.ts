import { expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from '@/live/featureRouter';
import { getIcpNotificationRoute } from './icpNotificationRoute';

vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: (_feature: string, callbacks: { icp: (ctx: unknown) => unknown }) => callbacks.icp({}) }));
vi.mock('@/live/features/events', () => ({ getLiveEventGroup: async () => ({ event_id: 'evt-match' }) }));
vi.mock('@/live/features/messaging', () => ({ getLiveGroupMetadata: async () => ({ kind: 'direct' }) }));
const ctx = {} as FeatureBackendContext;
const base = { club: 'club-123', relatedId: null, messageId: null };

it.each([
  ['payment_reminder', null, '/pay-fees/club-123'],
  ['join_request', null, '/clubs/club-123'],
  ['role_assigned', null, '/roles'],
  ['event_note', 'evt-1', '/events/evt-1'],
  ['event_view_reminder', 'evt-1', '/events/evt-1'],
  ['duty_reminder', 'evt-1', '/events/evt-1'],
  ['team_approved', 'team-1', '/teams/team-1'],
  ['team_rejected', null, '/clubs/club-123'],
  ['season_published', 'season-1', '/clubs/club-123/seasons/season-1'],
  ['guardian_added', null, '/clubs/club-123'],
  ['competition_broadcast', 'comp-1', '/competitions/comp-1'],
  ['pitch_board_formation', 'team-1\u001fevt-1', '/events/evt-1'],
  ['pitch_board_half_time', 'evt-1', '/events/evt-1'],
  ['pitch_board_substitution', 'team-2', '/teams/team-2?pitchBoard=1'],
  ['pitch_board_substitution', 'event-group-grp-test', '/events/evt-match/groups/grp-test/pitch'],
])('opens %s at its authorized destination', async (kind, relatedId, expected) => {
  expect(await getIcpNotificationRoute(ctx, { ...base, kind, relatedId })).toBe(expected);
});

it('jumps to the original encrypted message when someone reacts', async () => {
  expect(await getIcpNotificationRoute(ctx, { ...base, club: 'dm-v2-a', kind: 'message_reaction', messageId: 'encrypted-dm-v2-a-original' }))
    .toBe('/messages/dm/dm-v2-a?message=original');
});
