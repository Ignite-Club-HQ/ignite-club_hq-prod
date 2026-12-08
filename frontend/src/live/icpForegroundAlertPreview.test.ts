import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from './featureRouter';
import { retirePrivateProfileSession } from './privateProfileSession';
import { readIcpSubstitutionNotice, resolveIcpForegroundAlert, substitutionWindow } from './icpForegroundAlertPreview';

const mocks = vi.hoisted(() => ({
  preferences: vi.fn(), notification: vi.fn(), dm: vi.fn(), thread: vi.fn(), board: vi.fn(), group: vi.fn(), names: vi.fn(), events: vi.fn(), league: vi.fn(),
}));
vi.mock('./features/notifications', () => ({ getLiveNotification: mocks.notification, getLiveNotificationPreferences: mocks.preferences }));
vi.mock('./privateChat/automaticSetup', () => ({ readEncryptedDmAlertMessage: mocks.dm }));
vi.mock('./features/messaging', () => ({ readLiveMessageAlertPreview: mocks.thread }));
vi.mock('./features/events', () => ({ getLiveEventGroup: mocks.group, listLiveEvents: mocks.events, readLiveSharedBoardSnapshot: mocks.board }));
vi.mock('./features/miniLeagues', () => ({ listLivePlayers: mocks.league }));
vi.mock('./features/vault', () => ({ resolveLivePiiTextBatch: mocks.names }));
vi.mock('./contentRouting', () => ({ readContentInScope: (ctx: unknown, _area: string, _scope: unknown, read: (ctx: unknown) => unknown) => read(ctx) }));

const context = { identity: { getPrincipal: () => ({ toText: () => 'account-a' }) } } as FeatureBackendContext;
const dmAlert = { id: 'chat-encrypted-dm-id-sent-id-account-a', kind: 'message_chat', url: '/messages/dm/dm-id?message=sent-id' };
const preview = (alert = dmAlert) => resolveIcpForegroundAlert([context], 'account-a', alert, () => true);
const run = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const subKey = `pitch-sub-${run}-2-0`;
const subAlert = { id: `${subKey}-account-a`, kind: 'pitch_board_substitution', url: '/teams/team-1?pitchBoard=1' };
const pair = { half: 2, time: 0, playerOut: { name: 'Player A' }, playerIn: { name: 'Player B' } };
const pitch = { subAlertRunId: run, linkedEventId: 'evt-1', autoSubPlan: [pair] };
const notice = () => ({ id: subAlert.id, user: 'account-a', club: 'club-1', related_id: ['team-1\u001fevt-1'],
  created_at_ms: Date.now(), idempotency_key: subKey, kind: subAlert.kind });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  mocks.preferences.mockResolvedValue({ messagesEnabled: true, showMessagePreview: true, pitchBoardEnabled: true });
  mocks.dm.mockResolvedValue({ author: 'account-b', body: 'Hi @[Alex](private-id)' });
  mocks.thread.mockResolvedValue({ sender: { toText: () => 'account-b' }, body: 'The team message', attachment: [] });
  mocks.notification.mockResolvedValue(notice());
  mocks.board.mockResolvedValue({ pitch });
});
afterEach(() => vi.restoreAllMocks());

it('loads only the exact DM from the authorised transport and formats the preview in the app', async () => {
  expect(await preview()).toEqual({ title: 'New message', description: 'Hi @Alex' });
  expect(mocks.dm).toHaveBeenCalledWith('account-a', 'dm-id', 'sent-id');
  expect(mocks.thread).not.toHaveBeenCalled();
});

it('loads the exact shared-thread reply instead of using push text or the latest message', async () => {
  expect(await preview({ id: 'chat-msg-45-account-a', kind: 'message_reply', url: '/messages?conversation=team-1&message=msg-45' }))
    .toEqual({ title: 'New reply', description: 'The team message' });
  expect(mocks.thread).toHaveBeenCalledWith(context, 'team-1', 'msg-45');
});

it.each(['messagesEnabled', 'showMessagePreview'])('does not decrypt message details when %s is off', async setting => {
  mocks.preferences.mockResolvedValue({ messagesEnabled: true, showMessagePreview: true, [setting]: false });
  expect(await preview()).toBeUndefined();
  expect(mocks.dm).not.toHaveBeenCalled();
});

it('refuses another alert id and drops content resolved after the session retires', async () => {
  expect(await preview({ ...dmAlert, id: 'chat-something-else-account-a' })).toBeUndefined();
  expect(mocks.dm).not.toHaveBeenCalled();
  mocks.dm.mockImplementation(async () => { retirePrivateProfileSession(); return { author: 'account-b', body: 'Private message' }; });
  expect(await preview()).toBeUndefined();
});

it('shows the matched substitution only on a board with the matching plan run and match', async () => {
  expect(await preview(subAlert)).toEqual({ title: 'Sub due', description: 'Player off: Player A · Player on: Player B' });
  expect(mocks.board).toHaveBeenCalledWith(context, 'club-1', 'team-1');
  mocks.board.mockResolvedValueOnce({ pitch: { ...pitch, linkedEventId: 'evt-2' } });
  expect(await preview(subAlert)).toBeUndefined();
  mocks.board.mockResolvedValueOnce({ pitch: { ...pitch, subAlertRunId: 'another-run' } });
  expect(await preview(subAlert)).toBeUndefined();
  expect(substitutionWindow({ ...pitch, autoSubPlan: [{ ...pair, skipped: true }] }, subKey)).toEqual([]);
});

it('does not show private substitutions for another recipient or when the app is hidden', async () => {
  mocks.notification.mockImplementationOnce(async () => ({ user: 'someone-else', id: subAlert.id, kind: subAlert.kind }));
  expect(await preview(subAlert)).toBeUndefined();
  expect(mocks.board).not.toHaveBeenCalled();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  expect(await preview()).toBeUndefined();
  expect(mocks.dm).not.toHaveBeenCalled();
});

it('hides old mock substitution previews from the inbox and foreground alerts', async () => {
  const mockPair = { ...pair, playerOut: { id: 'mock-1', name: 'Alex Smith' } };
  mocks.board.mockResolvedValue({ pitch: { ...pitch, autoSubPlan: [mockPair] } });
  expect(await readIcpSubstitutionNotice(context, notice(), () => {})).toBe('');
  expect(await preview(subAlert)).toBeUndefined();

  mocks.board.mockResolvedValue({ pitch: { ...pitch, autoSubPlan: [mockPair, pair] } });
  expect(await preview(subAlert)).toEqual({ title: 'Sub due', description: 'Player off: Player A · Player on: Player B' });
  mocks.board.mockResolvedValue({ pitch: { ...pitch, mockMode: true } });
  expect(await preview(subAlert)).toBeUndefined();
});

it('shows both mock names through the ordinary inbox and foreground alert for a personal window', async () => {
  const personal = subKey + '-self';
  const row = { ...notice(), idempotency_key: personal, id: `${personal}-account-a` };
  mocks.notification.mockResolvedValue(row);
  mocks.board.mockResolvedValue({ pitch: { ...pitch, mockMode: true, autoSubPlan: [{
    ...pair, playerOut: { id: 'mock-1', name: 'Player' }, playerIn: { id: 'mock-2', name: 'Player' },
  }] } });
  const description = 'Player off: Alex Smith · Player on: Jordan Lee';
  expect(await readIcpSubstitutionNotice(context, row, () => {})).toBe(description);
  expect(await preview({ ...subAlert, id: row.id })).toEqual({ title: 'Sub due', description });
});

it('unlocks only the matching group substitution names and hides unresolved references', async () => {
  const off = 'pitchname:event-group-grp-1:out';
  const on = 'pitchname:event-group-grp-1:in';
  const groupKey = `pitch-grp-1-${subKey}`;
  const groupAlert = { ...subAlert, id: `${groupKey}-account-a` };
  mocks.notification.mockImplementation(async () => ({ ...notice(), id: groupAlert.id,
    related_id: ['event-group-grp-1'], idempotency_key: groupKey }));
  mocks.group.mockResolvedValue({ event_id: 'evt-1', pitch_state_json: [JSON.stringify({ ...pitch,
    players: [{ name: 'pitchname:other' }],
    autoSubPlan: [{ ...pair, playerOut: { name: off }, playerIn: { name: on } }],
  })] });
  mocks.names.mockResolvedValueOnce(new Map([[off, 'Player A'], [on, 'Player B']]));
  expect(await preview(groupAlert)).toEqual({ title: 'Sub due', description: 'Player off: Player A · Player on: Player B' });
  expect(mocks.names).toHaveBeenCalledWith(context, [off, on], 'name', 'Read substitution preview', 'Player names');
  mocks.names.mockResolvedValueOnce(new Map([[off, 'Player A']]));
  expect(await preview(groupAlert)).toBeUndefined();
});

it('uses the saved roster for placeholders on the exact inbox substitution', async () => {
  const off = 'pitchname:team-1:out';
  const on = 'pitchname:team-1:in';
  mocks.board.mockResolvedValue({ pitch: { ...pitch,
    players: [{ id: 'out', name: off }, { id: 'in', name: on }, { id: 'unused', name: 'pitchname:team-1:unused' }],
    autoSubPlan: [{ ...pair, playerOut: { id: 'out', name: 'Player' }, playerIn: { id: 'in', name: 'Player' } }],
  } });
  mocks.names.mockResolvedValue(new Map([[off, 'Player A'], [on, 'Player B']]));
  expect(await readIcpSubstitutionNotice(context, notice(), () => {})).toBe('Player off: Player A · Player on: Player B');
  expect(mocks.names).toHaveBeenCalledWith(context, [off, on], 'name', 'Read substitution preview', 'Player names');
});

it('rejects future, mismatched and malformed inbox rows without reading board data', async () => {
  for (const bad of [
    { ...notice(), created_at_ms: Date.now() + 61_000 },
    { ...notice(), id: 'other-notification' },
    { ...notice(), user: 'another-account' },
    { ...notice(), related_id: ['event-group-other\u001fevt-1'] },
    { ...notice(), related_id: ['team-1\u001fevt-1\u001funexpected'] },
  ]) {
    expect(await readIcpSubstitutionNotice(context, bad, () => {})).toBeUndefined();
  }
  expect(mocks.board).not.toHaveBeenCalled();
  expect(mocks.group).not.toHaveBeenCalled();
});

it('recovers a legacy alert over an hour later from the exact saved run', async () => {
  const row = { ...notice(), created_at_ms: Date.now() - 65 * 60_000 };
  expect(await readIcpSubstitutionNotice(context, row, () => {}))
    .toBe('Player off: Player A · Player on: Player B');
});

it('restores an older personal mock window even after clearing the plan and roster', async () => {
  const key = subKey + '-self';
  const row = { ...notice(), id: `${key}-account-a`, idempotency_key: key,
    created_at_ms: Date.now() - 3_600_000, related_id: [['team-1', 'evt-1', 'sub-v1', 'mock-1', 'mock-2'].join('\u001f')] };
  mocks.board.mockResolvedValue(null);
  expect(await readIcpSubstitutionNotice(context, row, () => {}))
    .toBe('Player off: Alex Smith · Player on: Jordan Lee');
  expect(mocks.names).not.toHaveBeenCalled();
  const shared = { ...row, id: subAlert.id, idempotency_key: subKey };
  expect(await readIcpSubstitutionNotice(context, shared, () => {})).toBeUndefined();
  mocks.board.mockRejectedValueOnce(new Error('Forbidden'));
  await expect(readIcpSubstitutionNotice(context, row, () => {})).rejects.toThrow('Forbidden');
});

it('shows the scheduled team pair after relinking the board and changing the plan', async () => {
  const off = 'pitchname:team-1:original-off';
  const on = 'pitchname:team-1:original-on';
  const row = { ...notice(), created_at_ms: Date.now() - 3_600_000,
    related_id: [['team-1', 'evt-1', 'sub-v1', 'original-off', 'original-on'].join('\u001f')] };
  mocks.board.mockResolvedValue({ pitch: { ...pitch, linkedEventId: 'evt-2', subAlertRunId: 'later-run' } });
  mocks.names.mockResolvedValue(new Map([[off, 'Original Off'], [on, 'Original On']]));
  expect(await readIcpSubstitutionNotice(context, row, () => {}))
    .toBe('Player off: Original Off · Player on: Original On');
  expect(mocks.names).toHaveBeenCalledWith(context, [off, on], 'name', 'Read substitution preview', 'Player names');
});

it('uses the authorized league roster for a scheduled group window after a reset', async () => {
  const groupKey = `pitch-grp-1-${subKey}`;
  const row = { ...notice(), id: `${groupKey}-account-a`, idempotency_key: groupKey,
    related_id: [['event-group-grp-1', 'evt-1', 'sub-v1', 'league-off', 'league-on'].join('\u001f')] };
  mocks.group.mockResolvedValue({ event_id: 'evt-1', pitch_state_json: [] });
  mocks.events.mockResolvedValue([{ id: 'evt-other', mini_league_id: ['other'] }, { id: 'evt-1', mini_league_id: ['league-1'] }]);
  mocks.league.mockResolvedValue([{ id: 'league-off', name: 'League Off' }, { id: 'league-on', name: 'League On' }]);
  expect(await readIcpSubstitutionNotice(context, row, () => {})).toBe('Player off: League Off · Player on: League On');
  expect(mocks.league).toHaveBeenCalledWith(context, 'league-1');
});

it('shows all of the simultaneous changes in the inbox, beyond the native preview length', async () => {
  const refs = Array.from({ length: 6 }, (_, n) => [`out-${n}`, `in-${n}`]).flat();
  const names = refs.map(id => ({ id, name: `Named Player With Long Full Name ${id}` }));
  const row = { ...notice(), related_id: [['team-1', '', 'sub-v1', ...refs].join('\u001f')] };
  mocks.board.mockResolvedValue({ pitch: { players: names } });
  const description = await readIcpSubstitutionNotice(context, row, () => {});
  for (const { name } of names) expect(description).toContain(name);
});
