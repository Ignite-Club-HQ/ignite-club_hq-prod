import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./icpPushMode', () => ({ usesDevIcpPush: () => true }));
import { clearDevIcpPushTaps, parseDevIcpPushTap, receiveDevIcpPushTap, subscribeDevIcpPushTaps } from './icpPushTap';
const data = { ignite_backend: 'icp-dev', recipient: 'account-a', notification_id: 'n-1', url: '/messages?conversation=c-1&message=m-1' };
describe('ICP-only tap envelope', () => {
  beforeEach(clearDevIcpPushTaps);
  it('holds a cold tap for its own signed-in account and navigates only once', () => {
    receiveDevIcpPushTap(data);
    const wrong = vi.fn(); subscribeDevIcpPushTaps('account-b', wrong);
    expect(wrong).not.toHaveBeenCalled();
    const own = vi.fn(); subscribeDevIcpPushTaps('account-a', own);
    receiveDevIcpPushTap(data);
    expect(own).toHaveBeenCalledTimes(1); expect(own).toHaveBeenCalledWith(data.url);
  });
  it('does not retain a pending old-account tap after logout', () => {
    receiveDevIcpPushTap(data); clearDevIcpPushTaps();
    const navigate = vi.fn(); subscribeDevIcpPushTaps('account-a', navigate);
    expect(navigate).not.toHaveBeenCalled();
  });
  it('opens the Pitch Board from an older half-time push', () => {
    expect(parseDevIcpPushTap({
      ...data, kind: 'pitch_board_half_time',
      notification_id: 'pitch_board_half_time-evt-match-account-a', url: '/notifications',
    })?.path).toBe('/events/evt-match?openPitchBoard=1');
  });
  it('opens the group Pitch Board from a substitution push', () => {
    expect(parseDevIcpPushTap({
      ...data, kind: 'pitch_board_substitution', url: '/events/evt-match/groups/group-a/pitch?openPitchBoard=1',
    })?.path).toBe('/events/evt-match/groups/group-a/pitch?openPitchBoard=1');
  });
  it('retains the recipient for authenticated account matching', () => {
    expect(parseDevIcpPushTap(data)).toEqual({ recipient: 'account-a', id: 'n-1', path: data.url });
  });
  it.each(['/leaderboard', '/profile?section=points-history', '/competitions/comp-1'])('accepts a push tap to %s', url => {
    expect(parseDevIcpPushTap({ ...data, url })?.path).toBe(url);
  });
  it('ignores existing email payloads and PROD ICP payloads', () => {
    expect(parseDevIcpPushTap({ ...data, ignite_backend: undefined })).toBeUndefined();
    expect(parseDevIcpPushTap({ ...data, ignite_backend: 'icp-prod' })).toBeUndefined();
  });
  it.each(['https://evil.example', '//evil.example', '/auth', '/join/secret', '/messages\\evil', '/events\n'])('rejects unsafe route %s', url => {
    expect(parseDevIcpPushTap({ ...data, url })).toBeUndefined();
  });
  it.each(Array.from({ length: 32 }, (_, code) => code))('rejects route control character %i', code => {
    expect(parseDevIcpPushTap({ ...data, url: `/events${String.fromCharCode(code)}` })).toBeUndefined();
  });
});