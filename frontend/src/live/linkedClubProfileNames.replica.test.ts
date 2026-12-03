import { webcrypto } from 'node:crypto';
import { Principal } from '@icp-sdk/core/principal';
import { describe, expect, it, vi } from 'vitest';
import { createNameEditFixture } from '../../scripts/private-name-edit-fixture.mjs';
import type { FeatureBackendContext } from './featureRouter';
import { saveIcpIdentityProfile } from './identityProfile';
import { readLinkedClubProfileNames } from './linkedClubProfileNames';

const local = vi.hoisted(() => ({ fixture: null as Awaited<ReturnType<typeof createNameEditFixture>> | null }));
vi.mock('./domains', () => ({
  connectLivePiiAccessControl: async (_target: unknown, identity: FeatureBackendContext['identity']) =>
    local.fixture!.connect('pii_access_control', identity.getPrincipal()),
  connectLiveClubDomain: async (_target: unknown, identity: FeatureBackendContext['identity']) =>
    local.fixture!.connect('club_domain', identity.getPrincipal()),
}));
vi.mock('./features/membership', () => ({ getLiveMyRoleGrants: async () => [{ club: [local.fixture!.clubId] }] }));
vi.mock('./identityAccess', async () => {
  const { createIdentityAccessClient } = await import('../lab/identityAccessClient');
  return {
    isLiveIdentityAccessConfigured: () => true,
    connectLiveIdentityAccessClientWithIdentity: async (_target: unknown, identity: FeatureBackendContext['identity']) => ({
      client: createIdentityAccessClient(local.fixture!.connect('identity_access', identity.getPrincipal()).actor),
    }),
  };
});

describe.runIf(process.env.IGNITE_NAME_EDIT_REPLICA === '1')('linked chat senders on disposable canisters', () => {
  it('unlocks an active linked sender under its original owner and rejects unrelated or retired sign-in IDs', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const fixture = await createNameEditFixture({ clubDisplayReleaseOnly: true });
    local.fixture = fixture;
    try {
      const { owner, viewer, outsider, governor, services, clubId, ok, connect } = fixture;
      const context = (user: Principal) => ({
        identity: { getPrincipal: () => user },
        target: { alias: 'disposable-club-display', host: 'http://127.0.0.1:4943', networkKind: 'public_mainnet',
          canisterIds: {
            club_domain: services.club_domain.canisterId.toText(),
            identity_access: services.identity_access.canisterId.toText(),
            messaging_domain: services.messaging_domain.canisterId.toText(),
            pii_access_control: services.pii_access_control.canisterId.toText(),
            shard_router: services.shard_router.canisterId.toText(),
          },
        },
      }) as unknown as FeatureBackendContext;
      const author = connect('identity_access', owner).actor;
      const alias = Principal.fromUint8Array(Uint8Array.from([7, 1]));
      ok(await connect('identity_access', alias).actor.accept_link(ok(await author.begin_link(alias)).id));

      const club = connect('club_domain', governor).actor;
      ok(await club.replace_acl(2n, {
        clubs: [clubId], teams: [], children: [], guardians: [], exclusions: [],
        roles: [owner, viewer, alias].map(user => ({ user, role: 'member', club: [clubId], team: [] })),
      }));
      const msgCanister = connect('messaging_domain', governor).actor;
      const { id: room } = ok(await msgCanister.ensure_conversation(clubId, [], [owner, viewer, alias]));
      const sent = ok(await connect('messaging_domain', alias).actor.send_message(room, 'Synthetic club message', 'linked-sender', [], []));
      expect(sent.sender.toText()).toBe(alias.toText());

      const label = 'Linked club sender';
      await saveIcpIdentityProfile(context(owner).identity, owner.toText(), { displayName: label }, context(owner).target);
      const profile = ok(await author.get_profile());
      expect(profile.display_name).not.toBe(label);
      const authority = services.club_domain.canisterId;
      const audience = { kind: 'club' as const, authority, resource: clubId, profile_revision: 0n };
      const member = connect('identity_access', viewer).actor;
      const lookup = async (user: Principal) => connect('identity_access', user).actor.read_club_linked_profile_refs(authority, clubId, [sent.sender]);
      expect(ok(await lookup(viewer))).toEqual([{
        account_id: profile.account_id, principal: sent.sender, display_name: profile.display_name, avatar_ref: [],
      }]);
      expect(ok(await member.read_club_linked_profile_refs(authority, clubId, [owner, outsider]))).toEqual([]);
      expect('Err' in await lookup(outsider)).toBe(true);
      expect('Err' in await lookup(governor)).toBe(true);
      expect('Err' in await lookup(Principal.anonymous())).toBe(true);
      expect('Err' in await member.read_club_linked_profile_refs(services.pii_access_control.canisterId, clubId, [alias])).toBe(true);
      expect('Err' in await member.read_club_linked_profile_refs(authority, 'other-club', [alias])).toBe(true);
      const read = () => readLinkedClubProfileNames(context(viewer), [sent.sender.toText()], { audience }, () => {});
      expect(await read()).toEqual([{ account_id: alias.toText(), display_name: label, avatar_ref: [] }]);
      const replacement = Principal.fromUint8Array(Uint8Array.from([8, 1]));
      ok(await connect('identity_access', governor).actor.rekey_principal(alias, replacement, false));
      expect(ok(await lookup(viewer))).toEqual([]);
      expect(await read()).toEqual([]);
    } finally {
      await fixture.close();
      local.fixture = null;
      vi.unstubAllGlobals();
    }
  }, 120_000);
});
