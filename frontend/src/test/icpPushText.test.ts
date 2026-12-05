import { describe, expect, it } from 'vitest';
import { createNativeQueueAuthority, pushText } from '../../../supabase/functions/icp-dev-push-sender/authority.ts';

describe('ICP phone alert wording', () => {
  it('uses the stored message text instead of a generic update', () => {
    expect(pushText('message_chat', ['See you at 9'][0])).toEqual({ title: 'New message', body: 'See you at 9' });
  });
  it('labels sub alerts', () => {
    expect(pushText('pitch_board_substitution', 'A planned substitution is due').title).toBe('Sub due');
  });
  it('falls back only when no text was stored', () => {
    expect(pushText('event_invite', undefined).body).toBe('You have a new update.');
  });
});

describe('ICP chat alert names', () => {
  it('never sends a private name reference as a phone-alert title', () => {
    expect(pushText('message_chat', 'pii-display-name:v1:authority:subject\u001fTest')).toEqual({ title: 'New message', body: 'Test' });
    expect(pushText('message_chat', 'pii-display-name:v1:authority:subject · U12\u001fTest')).toEqual({ title: 'U12', body: 'Test' });
  });
  it('puts sender and chat name in the title like email mode', () => {
    expect(pushText('message_chat', 'Sam Lee · U12 Riverdogs\u001fSee you at 9')).toEqual({ title: 'Sam Lee · U12 Riverdogs', body: 'See you at 9' });
  });
});

describe('ICP mention and reply alerts', () => {
  it('keeps only title and text from the stored body', () => {
    expect(pushText('message_mention', 'Sam Lee · U12\u001f@Paul see you at 9')).toEqual({ title: 'Sam Lee · U12', body: '@Paul see you at 9' });
  });
  it('labels a reply without a stored name', () => {
    expect(pushText('message_reply', 'Thanks').title).toBe('New reply to you');
  });
});

describe('ICP event alerts', () => {
  it('uses the event name as the title', () => {
    expect(pushText('event_updated', 'Game vs Bulldogs\u001fEvent details have changed')).toEqual({ title: 'Game vs Bulldogs', body: 'Event details have changed' });
  });
});

describe('ICP role and reward alerts', () => {
  it('titles role and reward alerts', () => {
    expect(pushText('role_assigned', 'You have been given the coach role').title).toBe('New role');
    expect(pushText('reward_redeemed', 'You redeemed Free drink').title).toBe('Reward redeemed');
  });
});

describe('Native reward and comment reaction reservations', () => {
  const row = { receipt: 'receipt', user: 'recipient', token: 'token', platform: 'ios', notification_id: 'notice',
    key: 'notice', scope: 'club', related_id: [] as string[], kind: '', body: ['Someone reacted to your gallery comment.'] };
  it.each([
    ['reward_redeemed', '/profile?section=points-history', 'Reward redeemed'],
    ['points_awarded', '/profile?section=points-history', 'Points awarded'],
    ['streak_bonus', '/leaderboard', 'Streak bonus'],
    ['leaderboard_update', '/leaderboard', 'Leaderboard update'],
    ['comment_reaction', '/media?photo=asset-1&comments=1', 'New comment reaction'],
  ])('routes %s to its mobile destination', async (kind, url, title) => {
    const authority = createNativeQueueAuthority({
      reserve_native_push: async () => ({ Ok: [{ ...row, kind, related_id: kind === 'comment_reaction' ? ['asset-1'] : [] }] }),
      settle_native_push: async () => ({ Ok: null }),
    });
    expect(await authority.reserveNext()).toMatchObject({
      device: { user: 'recipient' }, payload: { notification: { title }, data: { url } },
    });
  });

  it.each([
    ['pitch_board_formation', ['team-1\u001fevt-1'], '/events/evt-1', 'Formation changed'],
    ['pitch_board_team_size', ['team-1'], '/teams/team-1?pitchBoard=1', 'Team size changed'],
    ['competition_broadcast', ['comp-1'], '/competitions/comp-1', 'Competition update'],
    ['season_archived', ['season-1'], '/clubs/club/seasons/season-1', 'Season ended'],
    ['team_rejected', [], '/clubs/club', 'Team request declined'],
    ['guardian_added', [], '/clubs/club', 'Guardian access'],
    ['player_of_match', [], '/profile?section=points-history', 'Player of the match'],
    ['update_reminder', [], '/notifications?open=notice', 'App update available'],
  ] as const)('uses the native title and destination for %s', async (kind, related, url, title) => {
    const authority = createNativeQueueAuthority({
      reserve_native_push: async () => ({ Ok: [{ ...row, kind, related_id: [...related] }] }),
      settle_native_push: async () => ({ Ok: null }),
    });
    expect(await authority.reserveNext()).toMatchObject({ payload: { notification: { title }, data: { url } } });
  });

  it('holds an internal refresh reservation without passing it to Firebase', async () => {
    const settled: string[][] = [];
    const authority = createNativeQueueAuthority({
      reserve_native_push: async () => ({ Ok: [{ ...row, kind: 'schedule_refresh' }] }),
      settle_native_push: async (receipt, outcome) => { settled.push([receipt, outcome]); return { Ok: null }; },
    });
    expect(await authority.reserveNext()).toBeUndefined();
    expect(settled).toEqual([['receipt', 'held']]);
  });
});
