import { describe, it, expect, vi } from 'vitest';
const state = vi.hoisted(() => ({ readAcross: vi.fn(), readMemberGroups: vi.fn(), grants: vi.fn(), refresh: vi.fn(), active: vi.fn(async () => true), owner: vi.fn(async () => null) }));
vi.mock('./domains', () => ({ connectLiveClubDomain: async () => ({ actor: { my_role_grants: state.grants } }) }));
vi.mock('./generalActivation', () => ({ routingActive: state.active }));
vi.mock('./ownerTestRouting', () => ({ readOwnerTestRoute: async () => null, readOwnerTestRouteCached: state.owner }));
vi.mock('./groupDispatch', () => ({ clubDispatch: { readAcross: state.readAcross, readMemberGroups: state.readMemberGroups, refreshMembershipSession: state.refresh } }));
import { fetchMyRoleGrantsEverywhere } from './features/myRoleGrants';
import { markScopedContext } from './scopedContext';
import { clearRoleGrantsMemo } from './roleGrantsMemo';
vi.mock('./opencloudEnvironment', () => ({ opencloudEnvironment: () => 'opencloud-dev' }));

describe('role grants inside a fan-out leg', () => {
  it('reads only that canister instead of fanning out again', async () => {
    state.grants.mockResolvedValue([{ role: 'club_admin', club: ['g2-club'], team: [] }]);
    const ctx = markScopedContext({ target: {}, identity: {} }) as never;
    expect(await fetchMyRoleGrantsEverywhere(ctx)).toEqual([{ role: 'club_admin', club: ['g2-club'], team: [] }]);
    expect(state.readAcross).not.toHaveBeenCalled();
  });
  it('ordinary calls fetch roles only from verified member groups', async () => {
    const grants = [{ role: 'club_admin', club: ['g1-club'], team: [] }, { role: 'coach', club: ['g2-club'], team: ['u9'] }];
    state.readMemberGroups.mockResolvedValue(grants);
    expect(await fetchMyRoleGrantsEverywhere({ target: {}, identity: {} } as never)).toEqual(grants);
    expect(state.readMemberGroups).toHaveBeenCalledWith('membership', 'club_domain', expect.any(Function), expect.any(Function));
    expect(state.readAcross).not.toHaveBeenCalled();
  });
  it('starts the base read while routing is pending and waits for the route before using it', async () => {
    clearRoleGrantsMemo();
    const base = [{ role: 'player', club: ['base-club'], team: [] }];
    state.grants.mockClear().mockResolvedValue(base);
    state.active.mockResolvedValueOnce(false);
    let completeRoute!: () => void;
    state.owner.mockImplementationOnce(() => new Promise<null>(resolve => {
      completeRoute = () => resolve(null);
    }));
    const ctx = { target: {}, identity: { getPrincipal: () => ({ toText: () => 'base-member' }) } } as never;
    const settled = vi.fn();
    const pending = fetchMyRoleGrantsEverywhere(ctx, { overlapBaseRead: true }).then(settled);
    try {
      await vi.waitFor(() => {
        expect(state.grants).toHaveBeenCalledOnce();
        expect(state.owner).toHaveBeenCalledOnce();
      });
      expect(settled).not.toHaveBeenCalled();
    } finally {
      completeRoute?.();
      await pending;
    }
    expect(settled).toHaveBeenCalledWith(base);
    expect(state.grants).toHaveBeenCalledOnce();
  });

  it('uses verified member groups when the caller has a routed club', async () => {
    clearRoleGrantsMemo();
    state.grants.mockClear().mockResolvedValue([{ role: 'player', club: ['base-only'], team: [] }]);
    const routed = [{ role: 'player', club: ['routed-club'], team: [] }];
    state.readMemberGroups.mockResolvedValueOnce(routed);
    const ctx = { target: {}, identity: { getPrincipal: () => ({ toText: () => 'routed-member' }) } } as never;
    expect(await fetchMyRoleGrantsEverywhere(ctx, { overlapBaseRead: true })).toEqual(routed);
    expect(state.grants).toHaveBeenCalledOnce();
  });

  it('a failed member-source read never becomes an empty complete inventory', async () => {
    state.readMemberGroups.mockRejectedValueOnce(new Error('Member source unavailable'));
    const ctx = { target: {}, identity: { getPrincipal: () => ({ toText: () => 'other-person' }) } } as never;
    await expect(fetchMyRoleGrantsEverywhere(ctx)).rejects.toThrow('Member source unavailable');
    expect(state.readAcross).not.toHaveBeenCalled();
    expect(state.refresh).not.toHaveBeenCalled();
  });
});
