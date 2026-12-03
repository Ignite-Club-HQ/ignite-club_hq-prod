import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ read: vi.fn(), scope: vi.fn() }));
vi.mock('@/lib/icpClubTeamLookup', () => ({ icpCtx: async () => ({ identity: { getPrincipal: () => ({ toText: () => 'caller' }) }, target: 'target' }) }));
vi.mock('@/live/membershipRouting', () => ({ readMembershipInScope: f.scope }));
vi.mock('@/live/domains', () => ({ connectLiveClubDomain: async () => ({ actor: { read_account_list_role_grants: f.read } }) }));
import { clubMemberRosterQuery, countClubMemberRoster } from './clubMemberRoster';

describe('collapsed ICP member totals', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    f.scope.mockImplementation((ctx, _scope, run) => run(ctx));
  });
  it('counts all three members before expanding without profile or team reads', async () => {
    f.read.mockResolvedValue({ Ok: [
      { account_id: 'paul-admin', club: ['club'], team: [], role: 'club_admin' },
      { account_id: 'paul-parent', club: ['club'], team: ['team'], role: 'parent' },
      { account_id: 'paul-player', club: ['club'], team: ['team'], role: 'player' },
    ] });
    const client = new QueryClient();
    const grants = await client.fetchQuery(clubMemberRosterQuery('club', 'caller'));
    expect(countClubMemberRoster(grants)).toEqual({ total: 3, adults: 3, juniors: 0, growth: 0, monthChange: 0 });
    expect(f.scope).toHaveBeenCalledWith(expect.anything(), { clubId: 'club' }, expect.any(Function));
    expect(f.read).toHaveBeenCalledWith('club');
    client.clear();
  });
  it('counts each person once across team and club roles and normalizes principal prefixes', () => {
    expect(countClubMemberRoster([{ account_id: 'principal:paul' }, { account_id: 'paul' }, { account_id: 'parent' }]).total).toBe(2);
  });
  it('uses the same roster for the eager count and expanded list', async () => {
    f.read.mockResolvedValue({ Ok: [{ account_id: 'paul', club: ['club'] }] });
    const client = new QueryClient();
    const [countRows, listRows] = await Promise.all([
      client.fetchQuery(clubMemberRosterQuery('club', 'caller')),
      client.fetchQuery(clubMemberRosterQuery('club', 'caller')),
    ]);
    expect(countRows).toEqual(listRows);
    expect(f.read).toHaveBeenCalledOnce();
    client.clear();
  });
  it('normalizes the same account in list grants and count', async () => {
    f.read.mockResolvedValue({ Ok: [
      { account_id: 'principal:paul', club: ['club'], team: [], role: 'club_admin' },
      { account_id: 'paul', club: ['club'], team: ['team'], role: 'coach' },
      { account_id: 'another', club: ['club'], team: ['team'], role: 'parent' },
    ] });
    const client = new QueryClient();
    const grants = await client.fetchQuery(clubMemberRosterQuery('club', 'caller'));
    expect(grants.map(grant => grant.account_id)).toEqual(['paul', 'paul', 'another']);
    expect(countClubMemberRoster(grants).total).toBe(2);
    await expect(client.fetchQuery(clubMemberRosterQuery('club', 'prior-session'))).rejects.toThrow('Club roster session changed');
    expect(f.read).toHaveBeenCalledOnce();
    client.clear();
  });
  it('excludes other clubs and supports a confirmed empty roster', async () => {
    f.read.mockResolvedValue({ Ok: [{ account_id: 'foreign', club: ['other'] }] });
    const client = new QueryClient();
    expect(countClubMemberRoster(await client.fetchQuery(clubMemberRosterQuery('club', 'caller'))).total).toBe(0);
    client.clear();
  });
  it('propagates failed authorization instead of reporting a smaller count', async () => {
    f.read.mockResolvedValue({ Err: 'Forbidden' });
    const client = new QueryClient();
    await expect(client.fetchQuery(clubMemberRosterQuery('club', 'caller'))).rejects.toThrow('Forbidden');
    client.clear();
  });
});