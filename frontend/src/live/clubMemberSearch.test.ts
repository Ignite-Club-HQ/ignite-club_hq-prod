import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
import type { FeatureBackendContext } from '@/live/featureRouter';
const mocks = vi.hoisted(() => ({ grants: vi.fn(), profiles: vi.fn(), global: vi.fn() }));
vi.mock('@/live/features/membership', () => ({ listLiveRoleGrants: mocks.grants, searchLiveInvitableProfiles: mocks.global }));
vi.mock('@/live/features/identityAccessClient', () => ({ listLiveProfilesByIds: mocks.profiles }));
import { hasClubAssignment, searchClubMembersByName as searchClubAdminMembers } from './clubMemberSearch';
const person = Principal.fromText('ryjl3-tyaaa-aaaaa-aaaba-cai');
const ctx = { identity: { getPrincipal: () => person }, target: { canisterIds: { club_domain: 'rrkah-fqaaa-aaaaa-aaaaq-cai' } } } as unknown as FeatureBackendContext;
const grant = { account_id: `principal:${person.toText()}`, role: 'parent', team: [] };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.grants.mockResolvedValue([grant]);
  mocks.profiles.mockResolvedValue([{ principal: person, account_id: grant.account_id, display_name: 'Paul Cranwell', avatar_ref: [] }]);
});
describe('Add Club Member search', () => {
  it('finds an existing parent by the authorized saved full name, including the caller', async () => {
    expect(await searchClubAdminMembers(ctx, 'club-a', ' Paul Cranwell ')).toEqual([{ id: person.toText(), account_id: grant.account_id, display_name: 'Paul Cranwell', avatar_url: null, masked_email: null }]);
    expect(mocks.profiles).toHaveBeenCalledWith(ctx, [grant.account_id], { clubId: 'club-a', signal: undefined });
    expect(mocks.global).not.toHaveBeenCalled();
  });
  it('keeps existing parents eligible for club admin assignments', () => {
    expect(hasClubAssignment([grant], [person.toText()], 'club_admin')).toBe(false);
  });
  it('recognizes the exact existing club admin role despite a principal prefix', () => {
    expect(hasClubAssignment([{ ...grant, role: 'club_admin' }], [person.toText()], 'club_admin')).toBe(true);
  });
  it('does not confuse a team admin or another club role with the selected assignment', () => {
    expect(hasClubAssignment([{ ...grant, role: 'club_admin', team: ['team-a'] }, { ...grant, role: 'committee_member' }], [person.toText()], 'club_admin')).toBe(false);
  });  it('finds both members who share the same saved name', async () => {
    mocks.grants.mockResolvedValue([grant, { account_id: 'acc-2', role: 'parent', team: [] }]);
    mocks.profiles.mockResolvedValue([
      { account_id: grant.account_id, display_name: 'Paul Cranwell' },
      { account_id: 'acc-2', display_name: 'Paul Cranwell' },
    ]);
    expect((await searchClubAdminMembers(ctx, 'club-a', 'paul')).map(r => r.account_id)).toEqual([grant.account_id, 'acc-2']);
  });
  it('does not search opaque name references or people outside the club', async () => {
    mocks.profiles.mockResolvedValue([{ account_id: grant.account_id, display_name: 'pii-display-name:v1:x' }, { account_id: 'stranger', display_name: 'Paul' }]);
    expect(await searchClubAdminMembers(ctx, 'club-a', 'paul')).toEqual([]);
  });
});
