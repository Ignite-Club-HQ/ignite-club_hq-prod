import assert from 'node:assert/strict';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { idlFactory } from '../src/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';
import { idlFactory as clubIdl } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import { bronzeClubSubscription } from './replica-club-subscriptions.mjs';
assert.ok(process.env.MESSAGING_DOMAIN_WASM);
assert.ok(process.env.CLUB_DOMAIN_WASM);
const owner = Principal.fromUint8Array(Uint8Array.from([1, 1]));
const member = Principal.fromUint8Array(Uint8Array.from([2, 1]));
const stranger = Principal.fromUint8Array(Uint8Array.from([3, 1]));
const ok = result => { assert.ok('Ok' in result, result.Err); return result.Ok; };
const server = await PocketIcServer.start();
let pic;
try {
  pic = await PocketIc.create(server.getUrl());
  const config = { sender: owner, controllers: [owner], arg: IDL.encode([IDL.Principal], [owner]) };
  const chat = await pic.setupCanister({ ...config, idlFactory, wasm: process.env.MESSAGING_DOMAIN_WASM });
  const club = await pic.setupCanister({ ...config, idlFactory: clubIdl, wasm: process.env.CLUB_DOMAIN_WASM });
  club.actor.setPrincipal(owner);
  chat.actor.setPrincipal(owner);
  ok(await club.actor.set_messaging_domain_canister(chat.canisterId));
  ok(await chat.actor.set_club_domain_canister(club.canisterId));
  const clubId = ok(await club.actor.create_club("pro-dm", "Fixture club", "pro-dm", [], [])).id;
  ok(await club.actor.add_role_grant(owner, clubId, "player", []));
  ok(await club.actor.add_role_grant(member, clubId, "player", []));
  await assert.rejects(club.actor.read_pro_dm_entitlement(owner, member), /Trusted messaging authority/);
  assert.equal(await chat.actor.can_send_pro_dm(member), false);
  assert.match((await chat.actor.get_or_create_dm(member)).Err, /shared Pro/);
  const subscription = bronzeClubSubscription(clubId);
  ok(await club.actor.save_club_subscription({ ...subscription, plan: 'team_pro_football' }));
  assert.equal(await chat.actor.can_send_pro_dm(member), false, 'Team-only billing does not upgrade the club');
  const team = {
    id: 'pro-team', club_id: clubId, name: 'Fixture team', archived: false, is_active: true, is_shell: false,
    playhq_auto_create_events: false, age_group: [], deleted_at_ms: [], description: [], division: [],
    folder_id: [], gender: [], logo_url: [], playhq_competition_id: [], playhq_team_id: [], shell_claim_token: [],
    shell_claimed_at_ms: [], shell_claimed_by: [], shell_contact_email: [], shell_contact_name: [],
    shell_invited_by: [], team_type: [],
  };
  ok(await club.actor.save_team(team));
  ok(await club.actor.add_role_grant(owner, clubId, "player", [team.id]));
  ok(await club.actor.save_team_subscription({
    team_id: team.id, is_pro: false, is_pro_football: true, admin_pro_override: false, admin_pro_football_override: false,
    cancelled_at_ms: [], disable_auto_subs: false, disable_batch_subs: false, disable_position_swaps: false,
    disable_team_pom_rewards: false, formation: [], is_trial: false, max_spread_minutes: [], minutes_per_half: [],
    rotate_gk_at_halftime: false, rotation_speed: 1, show_lineup_picker: false, team_size: [], trial_ends_at_ms: [],
  }));
  assert.equal(await chat.actor.can_send_pro_dm(member), false, 'Team Pro is scoped to the team');
  ok(await club.actor.add_role_grant(member, clubId, "player", [team.id]));
  chat.actor.setPrincipal(member);
  assert.equal(await chat.actor.can_send_pro_dm(owner), false, 'Players need an allowed sender role');
  chat.actor.setPrincipal(owner);
  await assert.rejects(chat.actor.read_pro_dm_settings([clubId]), /Trusted club authority/);
  ok(await chat.actor.set_club_dm_allowed_roles(clubId, ['player']));
  assert.equal(await chat.actor.can_send_pro_dm(member), true);
  const conversation = ok(await chat.actor.get_or_create_dm(member));
  assert.deepEqual(ok(await chat.actor.get_direct_conversation(conversation.id)).participants.map(p => p.toText()).sort(), [owner.toText(), member.toText()].sort());
  const first = ok(await chat.actor.send_message(conversation.id, 'Existing history', 'history', [], []));
  ok(await chat.actor.set_club_dm_settings(clubId, true, false));
  assert.equal(await chat.actor.can_send_pro_dm(member), false, 'The club switch disables Team Pro DMs');
  assert.match((await chat.actor.send_message(conversation.id, 'Disabled send', 'disabled', [], [])).Err, /shared Pro/);
  ok(await chat.actor.set_club_dm_settings(clubId, false, false));
  ok(await club.actor.remove_role_grant(member, clubId, "player", [team.id]));
  assert.match((await chat.actor.send_message(conversation.id, 'Free send', 'free', [], [])).Err, /shared Pro/);
  assert.match((await chat.actor.register_scheduled_message(conversation.id, 'Free schedule', 9999999999999n)).Err, /shared Pro/);
  assert.equal(ok(await chat.actor.get_message_window(conversation.id, first.id)).messages[0].id, first.id);
  ok(await club.actor.save_club_subscription({ ...subscription, is_pro: false, is_pro_football: true, expires_at_ms: [0n] }));
  assert.equal(await chat.actor.can_send_pro_dm(member), false, 'Expired Football Pro cannot send');
  ok(await club.actor.save_club_subscription({ ...subscription, is_pro: false, is_pro_football: true }));
  assert.equal(await chat.actor.can_send_pro_dm(member), true);
  assert.equal(await chat.actor.can_send_pro_dm(stranger), false);
  const sent = [];
  for (let i = 0; i < 50; i++) sent.push(ok(await chat.actor.send_message(conversation.id, `Message ${i}`, `send-${i}`, [], [])));
  const window = ok(await chat.actor.get_message_window(conversation.id, sent[15].id));
  assert.equal(window.messages.length, 37);
  assert.ok(window.messages.some(m => m.id === sent[15].id));
  assert.ok('Err' in await chat.actor.get_message_window('wrong-group', sent[15].id));
  const visiblePoll = ok(await chat.actor.create_poll(conversation.id, [], 'Choose a day', ['Saturday', 'Sunday']));
  ok(await chat.actor.vote_poll(visiblePoll.id, 0));
  ok(await chat.actor.send_message(conversation.id, `[poll:${visiblePoll.id}]`, 'poll-message', [], []));
  ok(await chat.actor.create_poll(conversation.id, [], 'Unreferenced poll', ['Yes', 'No']));
  const expectedPolls = [ok(await chat.actor.get_poll_results(visiblePoll.id))];
  for (const method of ['open_conversation', 'read_account_open_conversation']) {
    const bundle = ok(await chat.actor[method](conversation.id, 100));
    assert.deepEqual(bundle.polls, expectedPolls, `${method} preserves the referenced poll and its votes`);
  }
  // Six is the existing bundle bound; both twins must enforce it identically.
  for (let i = 0; i < 7; i++) {
    const poll = ok(await chat.actor.create_poll(conversation.id, [], `Poll ${i}`, ['Yes', 'No']));
    ok(await chat.actor.send_message(conversation.id, `[poll:${poll.id}]`, `extra-poll-${i}`, [], []));
  }
  const legacyBundle = ok(await chat.actor.open_conversation(conversation.id, 100));
  const protectedBundle = ok(await chat.actor.read_account_open_conversation(conversation.id, 100));
  assert.equal(protectedBundle.polls.length, 6);
  assert.deepEqual(protectedBundle.polls, legacyBundle.polls);
  assert.ok('Err' in await chat.actor.read_account_open_conversation(conversation.id, 0));
  assert.ok('Err' in await chat.actor.read_account_open_conversation(conversation.id, 101));
  chat.actor.setPrincipal(member);
  ok(await chat.actor.presence_heartbeat([]));
  chat.actor.setPrincipal(owner);
  assert.deepEqual(ok(await chat.actor.list_conversation_online_users(conversation.id)).map(p => p.toText()), [member.toText()]);
  chat.actor.setPrincipal(stranger);
  for (const [method, args] of [['get_direct_conversation', [conversation.id]], ['get_message_window', [conversation.id, sent[15].id]], ['list_conversation_online_users', [conversation.id]], ['open_conversation', [conversation.id, 100]], ['read_account_open_conversation', [conversation.id, 100]]]) {
    let denied = false;
    try { denied = 'Err' in await chat.actor[method](...args); } catch { denied = true; }
    assert.ok(denied, `${method} must deny nonparticipants`);
  }
  console.log('Private DM identity, exact old-message window and participant-only online readback passed');
} finally { await pic?.tearDown(); await server.stop(); }
