import { describe, it, expect, vi, beforeEach } from 'vitest';

const reads: string[][] = [];
const policy = vi.hoisted(() => ({ displayFlag: true, targetActive: false, hold: undefined as undefined | (() => Promise<void>), unnamed: false }));
vi.mock('./privateClubNameDisplayMode', () => ({ privateClubNameDisplaysEnabled: () => policy.displayFlag }));
vi.mock('./devCrossGroupTeamNameRoute', () => ({ clubNameDisplaysActive: () => policy.targetActive }));
vi.mock('./privateProfileSession', () => ({ onPrivateProfileSessionRetired: () => () => {}, capturePrivateProfileSession: () => () => {} }));
vi.mock('./featureRouter', () => ({
  withFeatureBackend: async (_f: string, impl: { icp: (ctx: unknown) => unknown }) => impl.icp(ctxStub),
}));
vi.mock('./relationshipProfileRead', () => ({
  readRelationshipProfiles: async (_ctx: unknown, ids: string[], rel: { kind: string; resource: string }) => {
    reads.push([...ids]);
    await policy.hold?.();
    expect(rel).toEqual({ kind: 'club', resource: 'club-1' });
    if (ids.includes('outsider')) throw new Error('Private-name audience is incomplete or unavailable.');
    return ids.map(id => ({ account_id: id, display_name: policy.unnamed ? null : `Name ${id}`, avatar_ref: [], ...(policy.unnamed ? { name_error: 'Club-encrypted name copy missing' } : {}) }));
  },
}));

const admin = vi.hoisted(() => ({ names: new Map<string, string>(), calls: [] as string[][] }));
vi.mock('./adminNameFallback', () => ({
  unlockNamesAsAppAdmin: async (_ctx: unknown, ids: string[]) => {
    admin.calls.push([...ids]);
    return new Map([...admin.names].filter(([id]) => ids.includes(id)));
  },
}));

const identity = { getPrincipal: () => ({ toText: () => 'caller' }) };
const ctxStub = { identity, target: { host: 'https://dev.example' } } as never;

import { unlockClubScopedNames, __resetClubScopedNames } from './clubScopedNames';

describe('club-scoped names', () => {
  beforeEach(() => { reads.length = 0; __resetClubScopedNames(); policy.displayFlag = true; policy.targetActive = false; policy.hold = undefined; policy.unnamed = false; admin.names.clear(); admin.calls.length = 0; });

  it('shares a preloading read with the picker without a second name unlock', async () => {
    let finish = () => {};
    const held = new Promise<void>(resolve => { finish = resolve; });
    policy.hold = () => held;
    const warm = unlockClubScopedNames(ctxStub, 'club-1', ['a', 'b']);
    const picker = unlockClubScopedNames(ctxStub, 'club-1', ['b', 'a']);
    finish();
    const [first, second] = await Promise.all([warm, picker]);
    expect(reads).toHaveLength(1);
    expect(first.get('a')).toBe('Name a');
    expect(second.get('b')).toBe('Name b');
  });

  it('does not cache a missing shared copy and reports the actual refusal', async () => {
    policy.unnamed = true;
    const unavailable = vi.fn();
    expect(await unlockClubScopedNames(ctxStub, 'club-1', ['a'], undefined, unavailable)).toEqual(new Map());
    expect(unavailable).toHaveBeenCalledWith('a', 'Club-encrypted name copy missing');
    policy.unnamed = false;
    expect((await unlockClubScopedNames(ctxStub, 'club-1', ['a'])).get('a')).toBe('Name a');
    expect(reads).toHaveLength(2);
  });

  it('a cancelled picker does not cancel or disclose another screen’s preloaded names', async () => {
    let finish = () => {};
    const held = new Promise<void>(resolve => { finish = resolve; });
    policy.hold = () => held;
    const abort = new AbortController();
    const warm = unlockClubScopedNames(ctxStub, 'club-1', ['a']);
    const picker = unlockClubScopedNames(ctxStub, 'club-1', ['a'], abort.signal);
    abort.abort();
    finish();
    expect((await warm).get('a')).toBe('Name a');
    expect(await picker).toEqual(new Map());
    expect(reads).toHaveLength(1);
  });

  it('reads authorized names on the active DEV target even without the asset display flag', async () => {
    policy.displayFlag = false; policy.targetActive = true;
    const names = await unlockClubScopedNames(ctxStub, 'club-1', ['a']);
    expect(names.get('a')).toBe('Name a');
    expect(reads).toEqual([['a']]);
  });

  it('does not release a foreign or disabled target with no display flag', async () => {
    policy.displayFlag = false;
    expect(await unlockClubScopedNames(ctxStub, 'club-1', ['a'])).toEqual(new Map());
    expect(reads).toEqual([]);
  });

  it('unlocks other members through the shared club', async () => {
    const names = await unlockClubScopedNames(ctxStub, 'club-1', ['a', 'b']);
    expect(names.get('a')).toBe('Name a');
    expect(names.get('b')).toBe('Name b');
  });

  it('one person outside the club does not blank everyone else', async () => {
    const names = await unlockClubScopedNames(ctxStub, 'club-1', ['a', 'outsider', 'b', 'c']);
    expect(names.has('outsider')).toBe(false);
    expect([...names.keys()].sort()).toEqual(['a', 'b', 'c']);
  });

  it('reuses unlocked names without asking again', async () => {
    await unlockClubScopedNames(ctxStub, 'club-1', ['a']);
    reads.length = 0;
    const names = await unlockClubScopedNames(ctxStub, 'club-1', ['a']);
    expect(names.get('a')).toBe('Name a');
    expect(reads).toEqual([]);
  });

  it('names members without a club copy for app admins and drops their stale reason', async () => {
    policy.unnamed = true;
    admin.names.set('b', 'Admin-read b');
    const reasons: string[] = [];
    const names = await unlockClubScopedNames(ctxStub, 'club-1', ['a', 'b'], undefined, id => reasons.push(id));
    expect(admin.calls).toEqual([['a', 'b']]);
    expect(names.get('b')).toBe('Admin-read b');
    expect(names.has('a')).toBe(false);
    expect(reasons).toEqual(['a']);
  });

  it('does not ask the app-admin reader for names the club already unlocked', async () => {
    await unlockClubScopedNames(ctxStub, 'club-1', ['a']);
    expect(admin.calls).toEqual([]);
  });
});
