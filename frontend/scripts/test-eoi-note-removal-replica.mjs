// Local-only rehearsal. Supply CLUB_DOMAIN_WASM, COMPETITION_DOMAIN_WASM and
// PREVIOUS_COMPETITION_DOMAIN_WASM (a build that accepted original notes).
import assert from 'node:assert/strict';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { idlFactory as clubIdl } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import { idlFactory as compIdl } from '../src/lab/bindings/competition_domain/declarations/competition_domain.did.js';

const [governor, manager, claimant, otherManager] = [1, 2, 3, 4].map(
  index => Principal.fromUint8Array(Uint8Array.from([index, 1])),
);
const ok = result => {
  assert.ok('Ok' in result, 'Unexpected error: ' + result.Err);
  return result.Ok;
};
const previousWasm = process.env.PREVIOUS_COMPETITION_DOMAIN_WASM;
const currentWasm = process.env.COMPETITION_DOMAIN_WASM;
assert.ok(previousWasm && currentWasm && process.env.CLUB_DOMAIN_WASM, 'Provide the club and both competition Wasm paths');
const server = await PocketIcServer.start();
let replica;
try {
  replica = await PocketIc.create(server.getUrl());
  const setup = (idlFactory, wasm) => replica.setupCanister({
    idlFactory, wasm, sender: governor, controllers: [governor], arg: IDL.encode([IDL.Principal], [governor]),
  });
  const club = await setup(clubIdl, process.env.CLUB_DOMAIN_WASM);
  const competition = await setup(compIdl, previousWasm);
  const { actor: clubs } = club;
  const { actor: eois } = competition;
  for (const actor of [clubs, eois]) actor.setPrincipal(governor);

  ok(await clubs.create_club('host', 'Host Club', 'host', [], []));
  ok(await clubs.create_club('other', 'Other Club', 'other', [], []));
  ok(await clubs.add_role_grant(manager, 'host', 'club_admin', []));
  ok(await clubs.add_role_grant(otherManager, 'other', 'club_admin', []));
  ok(await clubs.set_competition_authorities([competition.canisterId]));
  ok(await eois.set_club_domain_canister(club.canisterId));
  ok(await clubs.save_season({
    id: 'season', club_id: 'host', name: 'Season', status: 'active',
    start_date: '', end_date: '', created_at_ms: 0n, updated_at_ms: 0n,
  }));
  ok(await clubs.set_season_public_eoi_config('season', [], '{}'));

  const id = ok(await eois.submit_public_eoi(
    'host', 'season', 'Synthetic guardian', 'parent@example.invalid', [],
    'Synthetic player', [], [], [], [], [], [], [], ['Original synthetic note'], 'app',
  ));
  const [original] = ok(await eois.list_eoi_submissions('host', ['season']));
  assert.equal(original.id, id);
  assert.deepEqual(original.notes, ['Original synthetic note']);

  await replica.upgradeCanister({
    canisterId: competition.canisterId, sender: governor, wasm: currentWasm,
    arg: IDL.encode([IDL.Principal], [governor]),
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] },
  });
  assert.deepEqual(ok(await eois.list_eoi_submissions('host', ['season'])), [original]);
  assert.match((await eois.submit_public_eoi(
    'host', 'season', 'Synthetic guardian', 'new@example.invalid', [],
    'New synthetic player', [], [], [], [], [], ['not a weekday'], [], [], 'app',
  )).Err, /Invalid days/);
  const newId = ok(await eois.submit_public_eoi(
    'host', 'season', 'Synthetic guardian', 'new@example.invalid', [],
    'New synthetic player', [], [], [], [], [], ['mon', 'tue'], ['sat'], ['Cached client text'], 'app',
  ));
  const newRegistration = ok(await eois.list_eoi_submissions('host', ['season'])).find(row => row.id === newId);
  assert.ok(newRegistration);
  assert.deepEqual(newRegistration.notes, []);
  assert.deepEqual(newRegistration.training_days, ['mon', 'tue']);
  assert.deepEqual(newRegistration.game_days, ['sat']);


  eois.setPrincipal(claimant);
  ok(await eois.claim_eoi_by_token(original.claim_token));
  const prior = ok(await eois.update_eoi_submission(id, ['Follow-up scheduling note'], [], []));
  assert.match((await eois.clear_eoi_original_note(id)).Err, /Club admin required/);
  eois.setPrincipal(otherManager);
  assert.match((await eois.clear_eoi_original_note(id)).Err, /Club admin required/);

  eois.setPrincipal(governor);
  ok(await eois.set_transfer_fence('host', true));
  eois.setPrincipal(manager);
  assert.match((await eois.clear_eoi_original_note(id)).Err, /temporarily locked/);
  eois.setPrincipal(governor);
  ok(await eois.set_transfer_fence('host', false));

  eois.setPrincipal(manager);
  ok(await eois.clear_eoi_original_note(id));
  const cleared = ok(await eois.list_eoi_submissions('host', ['season'])).find(row => row.id === id);
  assert.ok(cleared);
  assert.deepEqual(cleared, {
    ...prior, notes: [], revision: prior.revision + 1n, updated_at_ms: cleared.updated_at_ms,
  });
  ok(await eois.clear_eoi_original_note(id));
  assert.deepEqual(ok(await eois.list_eoi_submissions('host', ['season'])), [cleared, newRegistration]);

  eois.setPrincipal(claimant);
  const reopened = ok(await eois.claim_eoi_by_token(original.claim_token));
  assert.equal(reopened.id, id);
  assert.deepEqual(reopened.notes, []);
  assert.deepEqual(reopened.extra_notes, prior.extra_notes);
  console.log('PASS: availability choices, cached-client notes dropped, old records preserved on upgrade, and original-note removal still works.');
} finally {
  await replica?.tearDown();
  await server.stop();
}
