import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Principal } from '@icp-sdk/core/principal';
import type { FeatureBackendContext } from '@/live/featureRouter';
const mocks = vi.hoisted(() => ({ grants: vi.fn(), profiles: vi.fn(), global: vi.fn() }));
vi.mock('@/live/features/membership', () => ({ listLiveRoleGrants: mocks.grants, searchLiveInvitableProfiles: mocks.global }));
vi.mock('@/live/relationshipProfileRead', () => ({ readRelationshipProfiles: mocks.profiles }));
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
    expect(mocks.profiles).toHaveBeenCalledWith(ctx, [grant.account_id], { kind: 'club', resource: 'club-a' }, undefined);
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
  });
  it('does not search opaque name references', async () => {
    mocks.profiles.mockResolvedValue([{ principal: person, account_id: grant.account_id, display_name: 'pii-display-name:v1:Paul:Cranwell' }]);
    await expect(searchClubAdminMembers(ctx, 'club-a', 'Paul')).rejects.toThrow('names could not be loaded');
  });
  it('returns an empty match only when the readable saved name does not match', async () => {
    expect(await searchClubAdminMembers(ctx, 'club-a', 'Alex')).toEqual([]);
  });
  it('rejects a foreign profile rather than extending the roster audience', async () => {
    mocks.profiles.mockResolvedValue([{ principal: person, account_id: 'foreign', display_name: 'Paul' }]);
    await expect(searchClubAdminMembers(ctx, 'club-a', 'Paul')).rejects.toThrow('unexpected person');
  });
  it('propagates authorization failures without directory fallback', async () => {
    mocks.profiles.mockRejectedValue(new Error('Denied'));
    await expect(searchClubAdminMembers(ctx, 'club-a', 'Paul')).rejects.toThrow('Denied');
    expect(mocks.global).not.toHaveBeenCalled();
  });
  it('discards matches when membership changes during the name read', async () => {
    mocks.grants.mockResolvedValueOnce([grant]).mockResolvedValueOnce([]);
    await expect(searchClubAdminMembers(ctx, 'club-a', 'Paul')).rejects.toThrow('membership changed');
  });
  it('discards cancelled name work', async () => {
    const controller = new AbortController();
    mocks.profiles.mockImplementation(async () => { controller.abort(); return []; });
    await expect(searchClubAdminMembers(ctx, 'club-a', 'Paul', controller.signal)).rejects.toThrow('cancelled');
  });
});