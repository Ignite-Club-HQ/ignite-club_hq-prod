import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
  from: vi.fn(), positions: vi.fn(), preferences: vi.fn(), team: vi.fn(), fanOut: vi.fn(), route: vi.fn(), recipients: vi.fn(), schedule: vi.fn(), groupNotify: vi.fn(), group: vi.fn(), groupClub: vi.fn(), named: vi.fn(), seal: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: mocks.from } }));
vi.mock('@/live/featureRouter', () => ({ withFeatureBackend: mocks.route }));
vi.mock('@/live/features/club', () => ({ getLiveTeamPlayerPositionsV2: mocks.positions, getLiveTeam: mocks.team }));
vi.mock('@/components/pitch/hooks/livePitchNotifications', () => ({ livePitchRecipients: mocks.recipients }));
vi.mock('@/live/features/notifications', () => ({ getLiveNotificationPreferences: mocks.preferences, fanOutLiveNotifications: mocks.fanOut }));
vi.mock('@/live/domains', () => ({
  connectLiveNotificationQueue: async () => ({ actor: { schedule_pitch_sub_alerts: mocks.schedule } }),
  connectLiveEventsDomain: async () => ({ actor: { pitch_sub_push: mocks.named, read_account_read_event_group_club: mocks.groupClub } }),
}));
vi.mock('@/live/privateProfileSession', () => ({ capturePrivateProfileSession: () => () => undefined }));
vi.mock('@/live/nativeChatPreview', () => ({ prepareNativeChatPreviews: mocks.seal }));
vi.mock('@/live/features/events', () => ({ notifyLiveGroupPitch: mocks.groupNotify, getLiveEventGroup: mocks.group }));
import { pitchPlayerPositionsQuery, readPitchNotificationPreference, notifyIcpSubstitutionDue, scheduleIcpSubAlerts, pitchSubAlertKey } from './pitchBoardRepository';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.route.mockImplementation((_feature, branches) => branches.icp({ identity: { getPrincipal: () => ({ toText: () => 'caller' }) } }));
  mocks.positions.mockResolvedValue([]);
  mocks.team.mockResolvedValue([{ club_id: 'club-g2' }]);
  mocks.preferences.mockResolvedValue({ pitchBoardEnabled: false });
  mocks.fanOut.mockResolvedValue(1);
  mocks.schedule.mockResolvedValue({ Ok: 1 });
  mocks.groupNotify.mockResolvedValue(1);
  mocks.group.mockResolvedValue({ id: 'match-board', event_id: 'evt-match' });
  mocks.groupClub.mockResolvedValue({ Ok: ['club-g2'] });
  mocks.recipients.mockResolvedValue({ userIds: ['caller'], clubId: 'club-g2', event: null });
});

describe('pitch-board on-chain gaps', () => {
  it('seals the personal window only for the caller and never fans it out on an older queue', async () => {
    const move = { half: 1, time: 300, playerOut: { id: 'mock-1' }, playerIn: { id: 'mock-2' } };
    const key = pitchSubAlertKey('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', move, true);
    const names = 'Player off: Alex Smith · Player on: Jordan Lee';
    const targets = [{ recipient: 'caller' }, { recipient: 'coach' }];
    mocks.named.mockResolvedValueOnce({ Ok: { Targets: targets } }).mockResolvedValueOnce({ Ok: { Queued: 1n } });
    mocks.seal.mockImplementationOnce(async readTargets => {
      expect(await readTargets()).toEqual([targets[0]]);
      return [];
    });
    await expect(notifyIcpSubstitutionDue('team-g2', null, 'caller', key, names)).resolves.toBe(1);
    expect(mocks.seal.mock.calls[0].slice(1, 4)).toEqual(['club-g2', key, names]);

    mocks.named.mockRejectedValue(new Error('has no update method pitch_sub_push'));
    mocks.seal.mockResolvedValue([]);
    await expect(notifyIcpSubstitutionDue('team-g2', null, 'caller', key, names)).rejects.toThrow('updated queue');
    await expect(scheduleIcpSubAlerts('team-g2', null, 'caller', [{ key, dueMs: 1000, preview: names }]))
      .rejects.toThrow('updated queue');
    expect(mocks.fanOut).not.toHaveBeenCalled();
    expect(mocks.schedule).not.toHaveBeenCalled();
  });

  it('registers two simultaneous changes as one server alert using the open-board key', async () => {
    const key = pitchSubAlertKey('run', { half: 1, time: 300, playerOut: { id: 'a' }, playerIn: { id: 'b' } });
    await scheduleIcpSubAlerts('team-g2', 'event', 'caller', [{ key, dueMs: 1000 }, { key, dueMs: 1000 }]);
    await notifyIcpSubstitutionDue('team-g2', 'event', 'caller', key);
    expect(mocks.schedule.mock.calls[0][4]).toEqual([{ key, due_ms: 1000n }]);
    expect(mocks.fanOut.mock.calls[0][1].idempotencyKeyPrefix).toBe(key);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('matches the shared-match relay namespace instead of producing a second alert', async () => {
    await scheduleIcpSubAlerts('event-group-match', 'event', 'caller', [{ key: 'window', dueMs: 1000 }]);
    await notifyIcpSubstitutionDue('event-group-match', 'event', 'caller', 'window');
    expect(mocks.schedule.mock.calls[0][4]).toEqual([{ key: 'pitch-match-window', due_ms: 1000n }]);
    expect(mocks.groupNotify).toHaveBeenCalledWith(expect.any(Object), 'match', 'substitution', '', 'window');
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it('uses the owning match for an unlinked group board when scheduling, firing and cancelling', async () => {
    const board = 'event-group-match-board';
    const key = 'pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-1-600';
    const namespaced = `pitch-match-board-${key}`;
    const players = [{ off: 'out-id', on: 'in-id' }];
    const dueMs = 30000;
    mocks.seal.mockResolvedValue([]);
    mocks.named.mockImplementation(async (_scope, request) => {
      if ('Targets' in request) return { Ok: { Targets: [] } };
      if ('Queue' in request) return { Ok: { Queued: 1n } };
      return { Ok: { Scheduled: BigInt(request.Schedule.length) } };
    });
    const scope = { board, club: 'club-g2', event: ['evt-match'] };

    await expect(scheduleIcpSubAlerts(board, null, 'caller', [{ key, dueMs, preview: 'Player change', players }])).resolves.toBe(1);
    await expect(notifyIcpSubstitutionDue(board, null, 'caller', key, 'Player change', players)).resolves.toBe(1);
    await expect(scheduleIcpSubAlerts(board, null, 'caller', [])).resolves.toBe(0);
    expect(mocks.group).toHaveBeenCalledWith(expect.any(Object), 'match-board');
    expect(mocks.groupClub).toHaveBeenCalledWith('match-board');
    expect(mocks.named).toHaveBeenCalledWith(scope, { Schedule: [{ key: namespaced, due_ms: BigInt(dueMs), sealed: [], players: [players] }] });
    expect(mocks.named).toHaveBeenCalledWith(scope, { Queue: { key: namespaced, due_ms: expect.any(BigInt), sealed: [], players: [players] } });
    expect(mocks.named).toHaveBeenLastCalledWith(scope, { Schedule: [] });
  });

  it('refuses group alerts for a different match before contacting the device directory or queue', async () => {
    await expect(notifyIcpSubstitutionDue('event-group-match-board', 'evt-other', 'caller', 'window', 'Player change'))
      .rejects.toThrow('outside this Pitch Board');
    expect(mocks.named).not.toHaveBeenCalled();
    expect(mocks.groupNotify).not.toHaveBeenCalled();
  });

  it('starts the device lookup while scheduling and attaches ciphertext only after the schedule is confirmed', async () => {
    const key = 'pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-1-600';
    const display = 'Player off: Alex · Player on: Sam';
    const targets = [{ recipient: 'caller', public_key: 'device', auth_secret: 'auth' }];
    const sealed = [{ recipient: 'caller', public_key: 'device', payload: 'sealed-record' }];
    let confirmSchedule!: (value: { Ok: { Scheduled: bigint } }) => void;
    const confirmation = new Promise<{ Ok: { Scheduled: bigint } }>(resolve => { confirmSchedule = resolve; });
    mocks.named.mockReturnValueOnce(confirmation).mockResolvedValueOnce({ Ok: { Targets: targets } })
      .mockResolvedValueOnce({ Ok: { Scheduled: 1n } });
    mocks.seal.mockImplementation(async load => {
      expect(await load()).toEqual(targets);
      return sealed;
    });
    const due = Date.now() + 600_000;
    const pending = scheduleIcpSubAlerts('team-g2', 'event', 'caller', [{ key, dueMs: due, preview: display }]);
    const scope = { board: 'team-g2', club: 'club-g2', event: ['event'] };
    const alert = { key, due_ms: BigInt(due), players: [] };
    await vi.waitFor(() => expect(mocks.named.mock.calls).toEqual([
      [scope, { Schedule: [{ ...alert, sealed: [] }] }], [scope, { Targets: null }],
    ]));
    confirmSchedule({ Ok: { Scheduled: 1n } });
    await expect(pending).resolves.toBe(1);
    await vi.waitFor(() => expect(mocks.named.mock.calls).toEqual([
      [scope, { Schedule: [{ ...alert, sealed: [] }] }], [scope, { Targets: null }],
      [scope, { Previews: [{ ...alert, sealed }] }],
    ]));
    expect(mocks.seal).toHaveBeenCalledWith(expect.any(Function), 'club-g2', key, display, undefined, due + 300_000, 15_000);
    expect(mocks.schedule).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('recovers the encrypted preview after a transient device directory rejection', async () => {
    const key = 'pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-2-0';
    const device = { recipient: 'caller', public_key: 'device', auth_secret: 'auth' };
    const sealed = [{ recipient: 'caller', public_key: 'device', payload: 'sealed-record' }];
    mocks.named.mockRejectedValueOnce(new Error('directory unavailable'))
      .mockResolvedValueOnce({ Ok: { Targets: [device] } }).mockResolvedValueOnce({ Ok: { Queued: 1n } });
    mocks.seal.mockImplementation(async load => (await load()).length ? sealed : []);
    await expect(notifyIcpSubstitutionDue('team-g2', null, 'caller', key, 'Player off: Alex · Player on: Sam')).resolves.toBe(1);
    expect(mocks.named.mock.calls.map(([, request]) => request)).toEqual([
      { Targets: null }, { Targets: null }, { Queue: { key, due_ms: expect.any(BigInt), sealed, players: [] } },
    ]);
  });

  it('keeps an unavailable device directory generic and never retries a denied write on the old API', async () => {
    const key = 'pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-2-0';
    mocks.named.mockRejectedValueOnce(new Error('directory unavailable'))
      .mockRejectedValueOnce(new Error('directory still unavailable'))
      .mockResolvedValueOnce({ Err: 'Pitch Board access required' });
    mocks.seal.mockImplementation(async load => await load());
    await expect(notifyIcpSubstitutionDue('team-g2', null, 'caller', key, 'Player off: Alex · Player on: Sam'))
      .rejects.toThrow('Pitch Board access required');
    expect(mocks.named.mock.calls.at(-1)?.[1]).toEqual({ Queue: { key, due_ms: expect.any(BigInt), sealed: [], players: [] } });
    expect(mocks.fanOut).not.toHaveBeenCalled();
  });

  it('loads jerseys and canonical preferred positions from the exact team, including child IDs', async () => {
    mocks.positions.mockResolvedValue([
      { member_id: 'principal:caller', positions: ['GK', 'invalid', 'DEF'], jersey_number: [12] },
      { member_id: 'child-1', positions: ['MID'], jersey_number: 7 },
      { member_id: 'child-2', positions: [], jersey_number: [] },
    ]);
    const client = new QueryClient();
    const rows = await client.fetchQuery(pitchPlayerPositionsQuery('team-g2', 'caller', true));
    expect(rows).toEqual([
      { user_id: 'caller', child_id: null, preferred_positions: ['GK', 'DEF'], jersey_number: 12 },
      { user_id: 'child-1', child_id: null, preferred_positions: ['MID'], jersey_number: 7 },
      { user_id: 'child-2', child_id: null, preferred_positions: [], jersey_number: null },
    ]);
    expect(mocks.route).toHaveBeenCalledWith('membership', expect.any(Object), { teamId: 'team-g2' });
    expect(mocks.from).not.toHaveBeenCalled();
    client.clear();
  });

  it('shares concurrent team reads while isolating accounts and backends', async () => {
    const client = new QueryClient();
    await Promise.all([client.fetchQuery(pitchPlayerPositionsQuery('team', 'a', true)), client.fetchQuery(pitchPlayerPositionsQuery('team', 'a', true))]);
    expect(mocks.positions).toHaveBeenCalledTimes(1);
    await client.fetchQuery(pitchPlayerPositionsQuery('team', 'b', true));
    expect(mocks.positions).toHaveBeenCalledTimes(2);
    expect(pitchPlayerPositionsQuery('team', 'a', false).queryKey).not.toEqual(pitchPlayerPositionsQuery('team', 'a', true).queryKey);
    client.clear();
  });

  it('does not turn denied roster access into an empty result', async () => {
    mocks.positions.mockRejectedValue(new Error('denied'));
    const client = new QueryClient();
    await expect(client.fetchQuery({ ...pitchPlayerPositionsQuery('team', 'caller', true), retry: false })).rejects.toThrow('denied');
    expect(mocks.from).not.toHaveBeenCalled();
    client.clear();
  });

  it('uses on-chain pitch notification preferences with personal scope', async () => {
    expect(await readPitchNotificationPreference('caller', true)).toBe(false);
    expect(mocks.route).toHaveBeenCalledWith('notifications', expect.any(Object), { shared: 'person' });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('alerts the runner plus match staff once each, in the owning club, with no player names', async () => {
    mocks.recipients.mockResolvedValue({ userIds: ['caller', 'principal:coach', 'coach'], clubId: 'club-g2', event: null });
    await notifyIcpSubstitutionDue('team-g2', 'event', 'caller', 'operation-1');
    expect(mocks.recipients).toHaveBeenCalledWith(expect.any(Object), 'team-g2', 'event', 'caller', true, true);
    expect(mocks.fanOut).toHaveBeenCalledWith(expect.any(Object), {
      userIds: ['caller', 'coach'], clubId: 'club-g2', kind: 'pitch_board_substitution',
      body: 'A planned substitution is due', relatedId: 'team-g2\u001fevent', idempotencyKeyPrefix: 'operation-1',
    });
    expect(mocks.route.mock.calls[0][2]).toMatchObject({ teamId: 'team-g2', attempts: 1 });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('rejects a changed caller and does not retry an unknown notification write', async () => {
    await expect(notifyIcpSubstitutionDue('team', null, 'other', 'key')).rejects.toThrow('account changed');
    expect(mocks.fanOut).not.toHaveBeenCalled();
    mocks.fanOut.mockRejectedValue(new Error('unknown outcome'));
    await expect(notifyIcpSubstitutionDue('team', null, 'caller', 'key')).rejects.toThrow('unknown outcome');
    expect(mocks.fanOut).toHaveBeenCalledTimes(1);
  });

  it('retains Supabase player records and errors', async () => {
    const eq = vi.fn().mockResolvedValue({ data: [{ user_id: null, child_id: 'child', preferred_positions: ['FWD', 'bad'], jersey_number: 9 }], error: null });
    mocks.from.mockReturnValue({ select: () => ({ eq }) });
    const client = new QueryClient();
    expect(await client.fetchQuery(pitchPlayerPositionsQuery('team', 'user', false))).toEqual([
      { user_id: null, child_id: 'child', preferred_positions: ['FWD'], jersey_number: 9 },
    ]);
    expect(mocks.route).not.toHaveBeenCalled();
    client.clear();
  });
});
