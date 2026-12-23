// Disposable on-chain proof; never uses production IDs or identities.
import assert from 'node:assert/strict';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { idlFactory as eventsIdl } from '../src/lab/bindings/events_domain/declarations/events_domain.did.js';
import { idlFactory as clubIdl } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import { idlFactory as queueIdl } from '../src/lab/bindings/notification_queue/declarations/notification_queue.did.js';
import { removalHostPreflight } from './removal-host-preflight.mjs';
removalHostPreflight();
const p = n => Principal.fromUint8Array(Uint8Array.from([n, 1]));
const governor = p(1), coach = p(2), spectator = p(3), stranger = p(4);
const ok = r => { assert.ok('Ok' in r, r.Err); return r.Ok; };
const server = await PocketIcServer.start({ binPath: process.env.POCKET_IC_BIN });
let pic;
try {
  pic = await PocketIc.create(server.getUrl());
  const setup = (idlFactory, wasm) => pic.setupCanister({ idlFactory, wasm, sender: governor, controllers: [governor], arg: IDL.encode([IDL.Principal], [governor]) });
  const events = await setup(eventsIdl, process.env.EVENTS_DOMAIN_WASM);
  const club = await setup(clubIdl, process.env.CLUB_DOMAIN_WASM);
  const queue = await setup(queueIdl, process.env.NOTIFICATION_QUEUE_WASM);
  for (const x of [events, club, queue]) x.actor.setPrincipal(governor);
  ok(await club.actor.create_club('club-a', 'Local test', 'local-test', [], []));
  const team = { id: 'team-a', name: 'Local team', club_id: 'club-a', is_active: true, is_shell: false, archived: false, playhq_auto_create_events: false };
  for (const field of ['division','gender','age_group','description','logo_url','team_type','deleted_at_ms','shell_claim_token','shell_claimed_at_ms','shell_claimed_by','shell_contact_email','shell_contact_name','shell_invited_by','playhq_team_id','playhq_competition_id','folder_id']) team[field] = [];
  ok(await club.actor.save_team(team));
  const acl = ok(await club.actor.export_acl());
  const roles = [{user: governor,role:'club_admin',club:['club-a'],team:[]},{user:coach,role:'coach',club:['club-a'],team:['team-a']},{user:spectator,role:'member',club:['club-a'],team:['team-a']}];
  ok(await club.actor.replace_acl(acl.acl_version,{...acl.acl, roles}));
  ok(await events.actor.set_club_domain_canister(club.canisterId));
  ok(await club.actor.set_events_domain_canister(events.canisterId));
  ok(await club.actor.set_notification_queue_canister(queue.canisterId));
  ok(await queue.actor.set_club_domain_canister(club.canisterId));
  const board = ok(await events.actor.sync_shared_board('club-a','team-a',[], '{"players":[]}', 'device-a'));
  events.actor.setPrincipal(coach);
  assert.equal(ok(await events.actor.read_shared_board('club-a','team-a'))[0].updated_at_ms, board.updated_at_ms);
  const next = ok(await events.actor.sync_shared_board('club-a','team-a',[board.updated_at_ms], '{"players":[{"id":"p","position":{"x":12,"y":34}}]}','device-b'));
  assert.ok(next.updated_at_ms > board.updated_at_ms);
  assert.equal((await events.actor.sync_shared_board('club-a','team-a',[board.updated_at_ms], '{}','device-a')).Err,'State revision conflict');
  events.actor.setPrincipal(spectator);
  assert.equal(JSON.parse(ok(await events.actor.read_shared_board('club-a','team-a'))[0].pitch_state_json).players[0].position.x,12);
  assert.equal((await events.actor.sync_shared_board('club-a','team-a',[next.updated_at_ms],'{}','spectator')).Err,'Forbidden');
  events.actor.setPrincipal(stranger);
  assert.equal((await events.actor.read_shared_board('club-a','team-a')).Err,'Forbidden');
  for (const principal of [stranger, spectator, coach]) {
    events.actor.setPrincipal(principal);
    assert.ok('Err' in await events.actor.sync_active_game(['team-a'],'{}','{}','legacy'));
    assert.ok('Err' in await events.actor.deactivate_active_game(['team-a']));
  }
  events.actor.setPrincipal(governor);
  assert.deepEqual(ok(await events.actor.read_shared_board('club-a','team-a'))[0], next);
  assert.ok('Err' in await events.actor.deactivate_shared_board('club-a','team-a',board.updated_at_ms));
  const match = ok(await events.actor.create_event('club-a',['team-a'],'Timer match','Local round','game',[],[],[],[],1000n,2000n,[],false,[],[]));
  events.actor.setPrincipal(coach);
  ok(await events.actor.save_game_summary(match.id,'team-a',40,20,[],0));
  assert.ok('Err' in await events.actor.save_game_summary(match.id,'team-foreign',40,20,[],0));
  assert.ok('Err' in await events.actor.save_game_summary('missing','team-a',40,20,[],0));
  const manual = ok(await events.actor.save_game_result('team-a',[match.id],'soccer','Home','Away',0,0,'[]','[]',[],[]));
  const preserved = ok(await events.actor.save_game_result_if_missing('team-a',[match.id],'soccer','Home','Away',9,8,'[]','[]',[],[]));
  assert.deepEqual(preserved,manual);
  ok(await events.actor.set_event_timer(match.id,'start_half',[20],[]));
  const beforeTimer = ok(await events.actor.read_account_get_event_timer(match.id));
  club.actor.setPrincipal(governor);
  const currentAcl = ok(await club.actor.export_acl());
  ok(await club.actor.replace_acl(currentAcl.acl_version,{...currentAcl.acl,roles:roles.filter(row=>!row.user.toText().includes(coach.toText()))}));
  assert.ok('Err' in await events.actor.set_event_timer(match.id,'pause',[],[]));
  assert.ok('Err' in await events.actor.save_lineup_snapshot(match.id,['team-a'],[],7,[],[],[]));
  assert.ok('Err' in await events.actor.add_lineup(match.id,'player','bench',['team-a']));
  assert.ok('Err' in await events.actor.save_game_summary(match.id,'team-a',40,20,[],0));
  events.actor.setPrincipal(governor);
  assert.deepEqual(ok(await events.actor.read_account_get_event_timer(match.id)),beforeTimer);
  const revokedAcl = ok(await club.actor.export_acl());
  ok(await club.actor.replace_acl(revokedAcl.acl_version,{...revokedAcl.acl,roles}));
  const event = ok(await events.actor.create_event('club-a',[], 'Local match','Local round', 'game',[],[],[],[],1000n,2000n,[],false,[],[]));
  const group = ok(await events.actor.create_event_group(event.id,'Local pitch',[],[],[],[]));
  ok(await events.actor.save_group_duty_slot(group.id,'ref','Referee',[coach.toText()]));
  ok(await events.actor.save_group_duty_slot(group.id,'subs','Subs Manager',[coach.toText()]));
  ok(await events.actor.save_group_duty_slot(group.id,'other','Other',[stranger.toText()]));
  assert.equal(ok(await events.actor.notify_group_pitch(group.id,'formation','2-3-1','once')),2);
  assert.equal(ok(await events.actor.notify_group_pitch(group.id,'formation','2-3-1','once')),0);
  queue.actor.setPrincipal(coach);
  const inbox = ok(await queue.actor.list_inbox(coach.toText(),['club-a'],20));
  assert.equal(inbox.length,1);
  assert.equal(inbox[0].body,'Formation changed to 2-3-1');
  queue.actor.setPrincipal(governor);
  assert.equal(ok(await queue.actor.list_inbox(governor.toText(), ['club-a'], 20))
    .filter(row => row.kind === 'pitch_board_formation').length, 1, 'The operator sees the change even without a match duty');

  const groupScope = { board: 'event-group-' + group.id, club: 'club-a', event: [event.id] };
  const groupWindow = 'pitch-' + group.id + '-pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-1-';
  const mockKey = groupWindow + '65-self';
  const normalKey = groupWindow + '66';
  const mockDue = BigInt(await pic.getTime()) + 5000n;
  const mock = { key: mockKey, due_ms: mockDue, sealed: [], players: [[{ off: 'mock-1', on: 'mock-2' }]] };
  const normal = { key: normalKey, due_ms: mockDue, sealed: [], players: [[{ off: 'out-id', on: 'in-id' }]] };
  assert.deepEqual(ok(await events.actor.pitch_sub_push(groupScope, { Schedule: [mock, normal] })), { Scheduled: 2n });
  await pic.advanceTime(11000);
  await pic.tick(20);
  assert.deepEqual(ok(await events.actor.pitch_sub_push(groupScope, { Queue: mock })), { Queued: 0n });
  const mockInbox = ok(await queue.actor.list_inbox(governor.toText(), ['club-a'], 20))
    .filter(row => row.idempotency_key === mockKey && row.kind === 'pitch_board_substitution');
  assert.equal(mockInbox.length, 1);
  assert.equal(mockInbox[0].related_id[0], [groupScope.board, event.id, 'sub-v1', 'mock-1', 'mock-2'].join('\u001f'));
  queue.actor.setPrincipal(coach);
  const coachAlerts = ok(await queue.actor.list_inbox(coach.toText(), ['club-a'], 20));
  assert.equal(coachAlerts.some(row => row.idempotency_key === mockKey), false);
  assert.equal(coachAlerts.find(row => row.idempotency_key === normalKey)?.related_id[0],
    [groupScope.board, event.id, 'sub-v1', 'out-id', 'in-id'].join('\u001f'));
  assert.ok('Err' in await queue.actor.fan_out([coach.toText()], 'club-a', 'pitch_board_substitution', 'A mock pair', mockKey, [groupScope.board]));
  queue.actor.setPrincipal(governor);

  const openGroup = ok(await events.actor.create_event_group(event.id, 'No duties yet', [], [], [], []));
  const scope = { board: 'event-group-' + openGroup.id, club: 'club-a', event: [event.id] };
  const key = 'pitch-' + openGroup.id + '-pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-1-60';
  const due = BigInt(await pic.getTime()) + 5000n;
  assert.deepEqual(ok(await events.actor.pitch_sub_push(scope, { Schedule: [{ key, due_ms: due, sealed: [], players: [] }] })), { Scheduled: 1n });
  events.actor.setPrincipal(club.canisterId);
  assert.deepEqual(ok(await events.actor.read_pitch_notice_audience(governor, 'club-a', scope.board, [event.id], [governor.toText(), stranger.toText()])),
    [governor.toText()], 'PROD reauthorizes the operator even when nobody has a duty');
  assert.ok('Err' in await events.actor.read_pitch_notice_audience(governor, 'club-a', scope.board, [match.id], [governor.toText()]));
  await pic.advanceTime(11000);
  await pic.tick(20);
  const queued = () => queue.actor.list_inbox(governor.toText(), ['club-a'], 20);
  assert.equal(ok(await queued()).filter(row => row.idempotency_key === key).length, 1);
  events.actor.setPrincipal(governor);
  assert.deepEqual(ok(await events.actor.pitch_sub_push(scope, { Queue: { key, due_ms: due, sealed: [], players: [] } })), { Queued: 0n });
  assert.equal(ok(await queued()).filter(row => row.idempotency_key === key).length, 1);

  const firstGroupHalf = ok(await events.actor.sync_group_state(openGroup.id, openGroup.state_revision, ['{"currentHalf":1}'], []));
  const secondGroupHalf = ok(await events.actor.sync_group_state(openGroup.id, firstGroupHalf.state_revision, ['{"currentHalf":2}'], []));
  ok(await events.actor.sync_group_state(openGroup.id, secondGroupHalf.state_revision, ['{"currentHalf":2,"isGameFinished":true}'], []));
  await pic.tick(20);
  const groupInbox = ok(await queued()).filter(row => row.related_id[0] === scope.board);
  assert.equal(groupInbox.filter(row => row.kind === 'pitch_board_half_time').length, 1, 'The operator receives the group half-time alert');
  assert.equal(groupInbox.filter(row => row.kind === 'pitch_board_full_time').length, 1, 'The operator receives the group full-time alert');

  ok(await events.actor.set_duty(match.id, spectator.toText(), 'Subs Manager'));
  events.actor.setPrincipal(spectator);
  const teamScope = { board: 'team-a', club: 'club-a', event: [match.id] };
  assert.deepEqual(ok(await events.actor.pitch_sub_push(teamScope, { Targets: null })), { Targets: [] });
  assert.ok('Err' in await events.actor.pitch_sub_push({ ...teamScope, event: [] }, { Targets: null }));
  assert.ok('Err' in await events.actor.sync_shared_board('club-a', 'team-a', [next.updated_at_ms], '{}', 'spectator'));
  queue.actor.setPrincipal(coach);

  events.actor.setPrincipal(stranger);
  assert.ok('Err' in await events.actor.notify_group_pitch(group.id,'substitution','','denied'));
  club.actor.setPrincipal(stranger);
  assert.equal((await club.actor.relay_group_pitch_alert([stranger.toText()],'club-a','pitch_board_substitution','fake','fake','event-group-fake')).Err,'Events authority required');
  for (const kind of ['pitch_board_half_time', 'pitch_board_full_time']) {
    assert.ok('Err' in await queue.actor.fan_out([coach.toText()], 'club-a', kind, 'Fake notice', kind + '-fake', [match.id]));
    assert.ok('Err' in await queue.actor.enqueue('fake-' + kind, coach.toText(), 'club-a', kind, 'Fake notice', kind + '-fake'));
  }
  assert.ok('Err' in await queue.actor.fan_out([coach.toText()], 'club-a', 'club_news', 'Fake notice', 'pitch_board_half_time-' + match.id, [match.id]));
  // Drive the replica clock without any foreground client or timer reads.
  events.actor.setPrincipal(coach);
  const timed = ok(await events.actor.create_event('club-a',['team-a'],'Automatic boundaries','Local round','game',[],[],[],[],1000n,2000n,[],false,[],[]));
  const started = ok(await events.actor.set_event_timer(timed.id,'start_half',[1],[]));
  await pic.advanceTime(29_000);
  const paused = ok(await events.actor.set_event_timer(timed.id,'pause',[],[]));
  await pic.advanceTime(90_000);
  await pic.tick(8);
  assert.deepEqual(ok(await events.actor.get_event_timer(timed.id))[0], paused);
  const resumed = ok(await events.actor.set_event_timer(timed.id,'resume',[],[]));
  await pic.advanceTime(32_000);
  await pic.tick(12);
  const half = ok(await events.actor.get_event_timer(timed.id))[0]; // A query cannot stop the clock.
  assert.equal(half.is_running, false);
  assert.equal(half.current_half, 1);
  assert.equal(half.is_game_finished, false);
  assert.deepEqual(half.half_ended_at_ms, [started.half_started_at_ms[0] + resumed.accumulated_pause_ms + 60_000n]);
  assert.deepEqual(ok(await events.actor.set_event_timer(timed.id,'end_half',[],[])), half);
  await pic.advanceTime(91_000);
  await pic.tick(12);
  assert.deepEqual(ok(await events.actor.get_event_timer(timed.id))[0], half);
  const reminders = async (kind) => ok(await queue.actor.list_inbox(coach.toText(),['club-a'],20))
    .filter(row => row.kind === kind && row.related_id[0] === timed.id);
  assert.equal((await reminders('pitch_board_half_time')).length, 1, 'The eligible coach operating the clock receives half-time once');
  const second = ok(await events.actor.set_event_timer(timed.id,'start_half_2',[],[]));
  assert.equal(second.current_half, 2);
  assert.equal(second.is_running, true);
  assert.deepEqual(ok(await events.actor.set_event_timer(timed.id,'end_half',[],[])), second, 'A delayed first-half command cannot stop the second half');
  await pic.upgradeCanister({
    canisterId: events.canisterId, wasm: process.env.EVENTS_DOMAIN_WASM, sender: governor,
    arg: IDL.encode([IDL.Principal], [governor]),
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] },
  });
  await pic.tick(4);
  await pic.advanceTime(61_000);
  await pic.tick(12);
  const full = ok(await events.actor.get_event_timer(timed.id))[0];
  assert.equal(full.is_running, false);
  assert.equal(full.is_game_finished, true);
  assert.deepEqual(full.half_ended_at_ms, [second.half_started_at_ms[0] + 60_000n]);
  assert.equal((await reminders('pitch_board_full_time')).length, 1);
  club.actor.setPrincipal(governor);
  ok(await club.actor.set_team_pitch_notify('team-a', false, false, false));
  const muted = ok(await events.actor.create_event('club-a',['team-a'],'Muted match','Local round','game',[],[],[],[],1000n,2000n,[],false,[],[]));
  ok(await events.actor.set_event_timer(muted.id,'start_half',[1],[]));
  await pic.advanceTime(61_000);
  await pic.tick(12);
  assert.equal(ok(await events.actor.get_event_timer(muted.id))[0].is_running, false);
  assert.equal(ok(await queue.actor.list_inbox(coach.toText(),['club-a'],20))
    .filter(row => row.kind === 'pitch_board_half_time' && row.related_id[0] === muted.id).length, 0);
  console.log('PASS: no-device half/full-time, pause/resume, manual second-half start, timer recovery after upgrade and one queued notice per milestone.');
  console.log('PASS: peer readback, stale CAS refused, spectator and foreign access enforced, authoritative duties deduplicated, inbox readback and spoofed relay denied.');
} finally { await pic?.tearDown(); await server.stop(); }
