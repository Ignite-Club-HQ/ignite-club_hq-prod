import assert from 'node:assert/strict';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { IDL } from '@icp-sdk/core/candid';
import { Principal } from '@icp-sdk/core/principal';
import { bronzeClubSubscription } from './replica-club-subscriptions.mjs';
import { idlFactory } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';

const wasm = process.env.CLUB_DOMAIN_WASM;
if (!wasm) throw new Error('Provide the compiled club canister via CLUB_DOMAIN_WASM');
const governor = Principal.fromUint8Array(Uint8Array.of(1, 1));
const club = 'allowance-test';
const subscription = bronzeClubSubscription(club);
const team = id => ({
  id, name: id, club_id: club, is_active: true, is_shell: false, archived: false,
  division: [], gender: [], age_group: [], description: [], logo_url: [], team_type: [], deleted_at_ms: [],
  shell_claim_token: [], shell_claimed_at_ms: [], shell_claimed_by: [], shell_contact_email: [],
  shell_contact_name: [], shell_invited_by: [], playhq_team_id: [], playhq_competition_id: [],
  playhq_auto_create_events: false, folder_id: [],
});
const ok = result => {
  assert.ok('Ok' in result, result.Err);
  return result.Ok;
};
const limit = result => assert.match(result.Err, /^TeamLimitReached:/);

const server = await PocketIcServer.start();
let pic;
try {
  pic = await PocketIc.create(server.getUrl());
  const { actor } = await pic.setupCanister({
    idlFactory, wasm, sender: governor, controllers: [governor],
    arg: IDL.encode([IDL.Principal], [governor]),
  });
  actor.setPrincipal(governor);
  const activeTeamCount = async () => ok(await actor.list_teams(club)).filter(team => team.deleted_at_ms.length === 0).length;
  ok(await actor.create_club(club, 'Allowance fixture', 'allowance-fixture', [], []));
  ok(await actor.replace_acl(0n, { clubs: [club], teams: [], children: [], guardians: [], exclusions: [], roles: [] }));
  ok(await actor.save_team(team('first')));
  ok(await actor.save_season({
    id: 'original-season', club_id: club, name: 'Original', status: 'active',
    start_date: '', end_date: '', created_at_ms: 0n, updated_at_ms: 0n,
  }));
  ok(await actor.duplicate_season_structure('one-new-team', 'original-season', 'Copy', false));
  ok(await actor.rollover_season('original-season', 'Keep teams', '', ''));
  assert.equal(await activeTeamCount(), 2);
  for (const id of ['third', 'fourth', 'fifth']) ok(await actor.save_team(team(id)));
  assert.equal(await activeTeamCount(), 5);
  limit(await actor.save_team(team('sixth')));
  limit(await actor.duplicate_season_structure('overflow', 'original-season', 'Over limit', false));
  assert.equal(await activeTeamCount(), 5);

  ok(await actor.soft_delete_team('first'));
  ok(await actor.save_team(team('replacement')));
  limit(await actor.restore_team('first'));
  ok(await actor.soft_delete_team('replacement'));
  ok(await actor.restore_team('first'));

  for (const id of ['fourth', 'fifth']) ok(await actor.soft_delete_team(id));
  ok(await actor.save_club_subscription(subscription));
  limit(await actor.restore_team('fourth'));
  ok(await actor.save_club_subscription({ ...subscription, expires_at_ms: [0n] }));
  ok(await actor.save_team({ ...team('first'), name: 'Retained after expiry' }));
  for (const id of ['fourth', 'fifth']) ok(await actor.restore_team(id));
  assert.equal(await activeTeamCount(), 5);
  limit(await actor.save_team(team('sixth')));
  ok(await actor.save_club_subscription({ ...subscription, plan: 'team_pro_football' }));
  limit(await actor.save_team(team('sixth')));
  console.log('PASS: ICP club capacity on direct create, restore, duplication, rollover, updates, expiry and team-only entitlement.');
} finally {
  await pic?.tearDown();
  await server.stop();
}
