import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureBackendContext } from '../featureRouter';
import { EVENT_ROSTER_READ_DEADLINE_MS, getLiveEventRosterDetailed } from './events';

const mocks = vi.hoisted(() => ({ roster: vi.fn(), connect: vi.fn() }));
vi.mock('../domains', () => ({ connectLiveEventsDomain: mocks.connect }));
vi.mock('./vault', () => ({
  grantLiveClubPiiRead: vi.fn(),
  registerLivePiiText: vi.fn(),
  resolveLivePiiTextBatch: vi.fn(),
}));

const identity = { getPrincipal: () => ({ toText: () => 'caller' }) };
const ctx = { identity, target: { host: 'https://dev.invalid', canisterIds: { events_domain: 'events' } } } as unknown as FeatureBackendContext;
const roster = { rsvps: [], guests: [] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.connect.mockResolvedValue({ actor: { event_roster: mocks.roster } });
  mocks.roster.mockResolvedValue({ Ok: roster });
});

afterEach(() => vi.useRealTimers());

describe('event attendance roster reads', () => {
  it('shares an active read between RSVP and guest consumers and rereads once settled', async () => {
    let finish: (result: unknown) => void = () => {};
    mocks.roster.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const rsvps = getLiveEventRosterDetailed(ctx, 'training-1');
    await vi.waitFor(() => expect(mocks.roster).toHaveBeenCalledOnce());
    const guests = getLiveEventRosterDetailed(ctx, 'training-1');
    finish({ Ok: roster });
    expect(await Promise.all([rsvps, guests])).toEqual([roster, roster]);
    expect(mocks.roster).toHaveBeenCalledOnce();
    await getLiveEventRosterDetailed(ctx, 'training-1');
    expect(mocks.roster).toHaveBeenCalledTimes(2);
  });

  it('does not share reads between auth sessions, canisters, hosts or events', async () => {
    await Promise.all([
      getLiveEventRosterDetailed(ctx, 'training-1'),
      getLiveEventRosterDetailed({ ...ctx, identity: { ...identity } } as FeatureBackendContext, 'training-1'),
      getLiveEventRosterDetailed({ ...ctx, target: { ...ctx.target, host: 'https://other.invalid' } }, 'training-1'),
      getLiveEventRosterDetailed({ ...ctx, target: { ...ctx.target, canisterIds: { events_domain: 'other' } } }, 'training-1'),
      getLiveEventRosterDetailed(ctx, 'training-2'),
    ]);
    expect(mocks.roster).toHaveBeenCalledTimes(5);
  });

  it('ends a stalled read and lets retry issue a fresh authorized request', async () => {
    vi.useFakeTimers();
    mocks.roster.mockImplementationOnce(() => new Promise(() => {}));
    const pending = getLiveEventRosterDetailed(ctx, 'training-1');
    const assertion = expect(pending).rejects.toThrow('Attendance timed out');
    await vi.advanceTimersByTimeAsync(EVENT_ROSTER_READ_DEADLINE_MS);
    await assertion;
    await expect(getLiveEventRosterDetailed(ctx, 'training-1')).resolves.toEqual(roster);
    expect(mocks.roster).toHaveBeenCalledTimes(2);
  });
});
