import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
const mocks = vi.hoisted(() => ({
  profiles: vi.fn(), sender: vi.fn(), children: vi.fn(), comments: vi.fn(), note: vi.fn(),
  route: vi.fn((ctx: unknown, _feature: unknown, _scope: unknown, read: (c: unknown) => unknown) => read(ctx)),
}));
vi.mock('./features/identityAccessClient', () => ({ listLiveProfilesByIds: mocks.profiles }));
vi.mock('./features/messaging', () => ({ readLiveMessageAlertSender: mocks.sender }));
vi.mock('./contentRouting', () => ({ readContentInScope: mocks.route }));
vi.mock('./features/vault', () => ({ resolveLivePiiTextBatch: mocks.children }));
vi.mock('./features/media', () => ({ listLiveComments: mocks.comments }));
vi.mock('./features/events', () => ({ getLiveCoachNote: mocks.note }));
import { hydrateNotificationNames } from './notificationNames';
import { retirePrivateProfileSession } from './privateProfileSession';
import { icpNotificationNotice } from './notificationText';
import type { FeatureBackendContext } from './featureRouter';

const sender = 'rrkah-fqaaa-aaaaa-aaaaq-cai';
const reference = `pii-display-name:v1:ekzhk-jaaaa-aaac5-aadya-cai:${sender}`;
const viewer = Principal.selfAuthenticating(new Uint8Array([1])).toText();
const ctx = { identity: { getPrincipal: () => Principal.fromText(viewer) } } as FeatureBackendContext;
const row = {
  id: `chat-msg-dm-1-1-${viewer}`, user: viewer, related_id: ['dm-1'],
  kind: 'message_chat', club: 'dm-1', idempotency_key: 'msg-dm-1-1', body: `${reference}\u001fTest`,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.profiles.mockResolvedValue([{ account_id: sender, display_name: 'Paul Cranwell' }]);
  mocks.children.mockResolvedValue(new Map());
  mocks.comments.mockResolvedValue([]);
  mocks.note.mockResolvedValue([]);
});
describe('recipient-authorized ICP notification names', () => {
  it('unlocks the saved sender name without changing a stored notification', async () => {
    const result = await hydrateNotificationNames(ctx, [row]);
    expect(result[0].body).toBe('Paul Cranwell\u001fTest');
    expect(row.body).toBe(`${reference}\u001fTest`);
    expect(mocks.profiles).toHaveBeenCalledWith(ctx, [sender]);
    expect(mocks.sender).not.toHaveBeenCalled();
  });
  it('repairs display of old truncated references using the exact message sender', async () => {
    mocks.sender.mockResolvedValue(sender);
    const result = await hydrateNotificationNames(ctx, [{ ...row, body: `${reference.slice(0, 60)} · U12\u001fTest` }]);
    expect(result[0].body).toBe('Paul Cranwell · U12\u001fTest');
    expect(mocks.sender).toHaveBeenCalledWith(ctx, 'dm-1', 'msg-dm-1-1');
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
const club = 'club-1';
const event = 'evt-training-tuesday';
const child = 'child-club-1-4-954';
const stamp = '1796600800000';

function activity(kind: string, key: string, relatedId: string, body: string) {
  return { kind, id: `${key}-${viewer}`, user: viewer, related_id: [relatedId], club, idempotency_key: key, body };
}
function rsvp(subject = 'self', relatedId = event, state = 'not_going') {
  return activity('rsvp_update', `rsvp-update-${event}-${sender}-${subject}-${stamp}-${state}`, relatedId,
    'Training\u001fA member updated their RSVP');
}
async function notices(rows: Parameters<typeof hydrateNotificationNames>[1]) {
  return (await hydrateNotificationNames(ctx, rows)).map(icpNotificationNotice);
}

describe('names for previously delivered activity notices', () => {
  it('uses the original responder from the RSVP receipt and leaves the stored row intact', async () => {
    const notice = rsvp();
    expect(await notices([notice])).toEqual(['Training: Paul Cranwell updated their RSVP']);
    expect(notice.body).toBe('Training\u001fA member updated their RSVP');
    expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith(ctx, [sender], { clubId: club });
    expect(mocks.children).not.toHaveBeenCalled();
  });

  it('resolves guardian and child independently and batches repeated activity', async () => {
    mocks.children.mockResolvedValue(new Map([[child, 'Alex Cranwell']]));
    expect(await notices([rsvp(child), rsvp(child, event, 'maybe'), rsvp()])).toEqual([
      'Training: Paul Cranwell updated the RSVP for Alex Cranwell',
      'Training: Paul Cranwell updated the RSVP for Alex Cranwell',
      'Training: Paul Cranwell updated their RSVP',
    ]);
    expect(mocks.route).toHaveBeenCalledExactlyOnceWith(ctx, 'events', { clubId: club }, expect.any(Function));
    expect(mocks.children).toHaveBeenCalledExactlyOnceWith(ctx, [child], 'name', 'event_roster', 'Event roster child names');
    expect(mocks.profiles).toHaveBeenCalledTimes(1);
  });

  it('keeps the correct subject when either the guardian or child name is unavailable', async () => {
    expect(await notices([rsvp(child)])).toEqual(['Training: Paul Cranwell updated a child’s RSVP']);
    mocks.profiles.mockResolvedValue([{ account_id: sender, display_name: reference }]);
    mocks.children.mockResolvedValue(new Map([[child, 'Alex Cranwell']]));
    expect(await notices([rsvp(child)])).toEqual(['Training: Alex Cranwell’s RSVP was updated']);
    expect(await notices([rsvp()])).toEqual(['Training: RSVP updated']);
  });

  it('does not look up a mismatched event, foreign child, unrelated recipient, or malformed state', async () => {
    const rows = [rsvp('self', 'evt-other'), rsvp('child-other-club-1'), { ...rsvp(), user: sender }, { ...rsvp(), id: 'legacy' },
      rsvp('self', event, 'invalid')];
    expect(await notices(rows)).toEqual(rows.map(() => 'Training: RSVP updated'));
    expect(mocks.profiles).not.toHaveBeenCalled();
    expect(mocks.children).not.toHaveBeenCalled();
  });

  it('never names a different eligible person if a club profile read omits the requested name', async () => {
    mocks.profiles.mockResolvedValue([{ account_id: viewer, display_name: 'Other Person' }]);
    expect(await notices([rsvp()])).toEqual(['Training: RSVP updated']);
  });

  it('qualifies a completed duty by its assignee and checks the exact note revision', async () => {
    const note = (revision: string) => activity('event_note', `event-note-${event}-${revision}`, event,
      'Training\u001fA note has been added to the event');
    const duty = activity('duty_completed', `duty-completed-${event}-${sender}-3`, event,
      'Training\u001fAn event duty has been completed');
    mocks.note.mockResolvedValue([{ event_id: event, updated_at_ms: BigInt(stamp), updated_by: Principal.fromText(sender) }]);
    expect(await notices([duty, note(stamp), note('1796600700000')])).toEqual([
      'Training: Paul Cranwell’s event duty was completed',
      'Training: Paul Cranwell added an event note',
      'A note has been added to Training',
    ]);
    expect(mocks.note).toHaveBeenCalledExactlyOnceWith(ctx, event);
  });

  it('names gallery activity using the exact receipt or comment and never the photo owner as the commenter', async () => {
    const asset = 'photo-netball-1';
    const galleryKey = `gallery-${club}:${viewer}:`;
    const comment = `comment-${asset}-34`;
    const reply = `comment-${asset}-35`;
    const makeComment = (id: string, author: string, replyTo: string[]) => ({
      id, asset_id: asset, reply_to_id: replyTo, author: Principal.fromText(author), deleted: false,
    });
    mocks.comments.mockResolvedValue([
      makeComment(`comment-${asset}-36`, viewer, []),
      makeComment(reply, sender, [comment]), makeComment(comment, sender, []),
    ]);
    const rows = [
      activity('photo_uploaded', `gallery-${club}:${sender}:upload-album-1`, asset, 'New photos were shared in your gallery.'),
      activity('photo_reaction', galleryKey + `reaction-${asset}-${sender}-${stamp}`, asset, 'Someone reacted to your photo.'),
      activity('comment_reaction', galleryKey + `comment-reaction-${comment}-${sender}`, asset, 'Someone reacted to your gallery comment.'),
      activity('photo_comment', galleryKey + comment, asset, 'Someone commented on your photo.'),
      activity('comment_reply', galleryKey + reply, asset, 'Someone replied to your gallery comment.'),
      activity('photo_comment', galleryKey + `comment-${asset}-40`, asset, 'Someone commented on your photo.'),
    ];
    expect(await notices(rows)).toEqual([
      'Paul Cranwell shared new photos in your gallery.', 'Paul Cranwell reacted to your photo.',
      'Paul Cranwell reacted to your gallery comment.', 'Paul Cranwell commented on your photo.',
      'Paul Cranwell replied to your comment', 'Someone commented on your photo.',
    ]);
    expect(mocks.comments).toHaveBeenCalledExactlyOnceWith(ctx, asset);
    expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith(ctx, [sender], { clubId: club });
  });

  it('uses the reactor in the delivery ID and never the author of the original message', async () => {
    const reaction = { ...row, kind: 'message_reaction', id: `chat-message-reaction-${row.club}-last-message-${sender}-${viewer}`,
      idempotency_key: 'jump-to-original-message', body: `${reference.slice(0, 60)}\u001fReacted to your message` };
    expect(await notices([reaction, { ...reaction, body: 'Reacted to your message' }])).toEqual([
      'Paul Cranwell reacted to your message', 'Paul Cranwell reacted to your message',
    ]);
    expect(mocks.sender).not.toHaveBeenCalled();
  });
});
