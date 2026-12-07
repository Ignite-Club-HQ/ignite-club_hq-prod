// This test runs ONLY against a disposable PocketIC replica. The deliberately
// mainnet-looking addresses are allocated inside PocketIC with targetCanisterId.
// There is no network agent, real device token, push worker or live notification.
// A PASS verifies the exact deployed-source authorization path in a replica,
// NOT delivery to Test2's actual phone.
import { bronzeClubSubscription } from './replica-club-subscriptions.mjs';
import assert from 'node:assert/strict';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { idlFactory as clubIdl } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import { idlFactory as queueIdl } from '../src/lab/bindings/notification_queue/declarations/notification_queue.did.js';
import { idlFactory as eventsIdl } from '../src/lab/bindings/events_domain/declarations/events_domain.did.js';
import { idlFactory as messagingIdl } from '../src/lab/bindings/messaging_domain/declarations/messaging_domain.did.js';

const principal = n => Principal.fromUint8Array(Uint8Array.of(n, 1));
const governor = principal(1), outsider = principal(2), otherAdmin = principal(3);
const test2 = Principal.fromText('pfslb-rpozk-543m5-zll3a-a3ay4-rdg3b-elojg-ukmfs-e624l-6rjyp-jae');
const clubCanisterId = Principal.fromText('yfwyv-nyaaa-aaaal-qxpyq-cai');
const queueCanisterId = Principal.fromText('zu4gk-vqaaa-aaaal-qxp5a-cai');
const clubId = '70eccd5e-28cd-54b5-9bbd-d0dc74eea9ca';
const teamId = 'ef943494-1c7f-58e3-a28d-db39e545319f';
const eventId = 'evt-70eccd5e-28cd-54b5-9bbd-d0dc74eea9ca-1';
const otherEvent = 'evt-70eccd5e-28cd-54b5-9bbd-d0dc74eea9ca-2';
const ok = value => {
  assert.ok(value && 'Ok' in value,
    'Expected Ok, got ' + JSON.stringify(value, (_, n) => typeof n === 'bigint' ? String(n) : n));
  return value.Ok;
};
const denied = value => assert.ok(value && 'Err' in value, 'Denied request unexpectedly succeeded');
const option = value => ok(value);

const optionalTeamFields = ['age_group','deleted_at_ms','description','division','folder_id',
  'gender','logo_url','playhq_competition_id','playhq_team_id','shell_claim_token',
  'shell_claimed_at_ms','shell_claimed_by','shell_contact_email',
  'shell_contact_name','shell_invited_by','team_type'];
const teamInput = () => {
  const row = {
    id: teamId, club_id: clubId, name: 'Disposable Test3 Starter Team',
    archived: false, is_active: true, is_shell: false,
    playhq_auto_create_events: false
  };
  for (const field of optionalTeamFields) row[field] = [];
  return row;
};

assert.ok(process.env.CLUB_DOMAIN_WASM && process.env.NOTIFICATION_QUEUE_WASM &&
  process.env.EVENTS_DOMAIN_WASM && process.env.MESSAGING_DOMAIN_WASM,
  'Two locally built canister WASM files are required; never fetch remote WASM');
const server = await PocketIcServer.start();
let pic;
try {
  pic = await PocketIc.create(server.getUrl(), {processingTimeoutMs: 90_000});
  const arg = IDL.encode([IDL.Principal], [governor]);
  const club = await pic.setupCanister({
    idlFactory: clubIdl, wasm: process.env.CLUB_DOMAIN_WASM,
    targetCanisterId: clubCanisterId, sender: governor,
    controllers: [governor], arg
  });
  const queue = await pic.setupCanister({
    idlFactory: queueIdl, wasm: process.env.NOTIFICATION_QUEUE_WASM,
    targetCanisterId: queueCanisterId, sender: governor,
    controllers: [governor], arg
  });
  const events = await pic.setupCanister({
    idlFactory: eventsIdl, wasm: process.env.EVENTS_DOMAIN_WASM,
    sender: governor, controllers: [governor], arg
  });
  const messaging = await pic.setupCanister({
    idlFactory: messagingIdl, wasm: process.env.MESSAGING_DOMAIN_WASM,
    sender: governor, controllers: [governor], arg
  });
  assert.equal(club.canisterId.toText(), clubCanisterId.toText());
  assert.equal(queue.canisterId.toText(), queueCanisterId.toText());
  const c = club.actor, q = queue.actor;

  // The two endpoint methods must fail when installed at ANY other canister
  // identity, even when the caller attempts to use the exact Test2 principal.
  // Both additional actors are disposable PocketIC instances, never mainnet.
  const wrongClub = await pic.setupCanister({
    idlFactory: clubIdl, wasm: process.env.CLUB_DOMAIN_WASM,
    sender: governor, controllers: [governor], arg
  });
  assert.notEqual(wrongClub.canisterId.toText(), clubCanisterId.toText());
  wrongClub.actor.setPrincipal(test2);
  denied(await wrongClub.actor.read_account_my_dev_test2_event_delivery(eventId));

  const wrongQueue = await pic.setupCanister({
    idlFactory: queueIdl, wasm: process.env.NOTIFICATION_QUEUE_WASM,
    sender: governor, controllers: [governor], arg
  });
  assert.notEqual(wrongQueue.canisterId.toText(), queueCanisterId.toText());
  wrongQueue.actor.setPrincipal(governor);
  ok(await wrongQueue.actor.set_club_domain_canister(clubCanisterId));
  wrongQueue.actor.setPrincipal(clubCanisterId);
  denied(await wrongQueue.actor.read_trusted_dev_test2_event_delivery(eventId, test2));

  // Exact canister pair exists solely on this disposable replica.
  c.setPrincipal(governor);
  ok(await c.set_notification_queue_canister(queueCanisterId));
  ok(await c.set_events_domain_canister(events.canisterId));
  ok(await c.set_messaging_domain_canister(messaging.canisterId));
  messaging.actor.setPrincipal(governor);
  ok(await messaging.actor.set_club_domain_canister(clubCanisterId));
  events.actor.setPrincipal(governor);
  ok(await events.actor.set_club_domain_canister(clubCanisterId));
  q.setPrincipal(governor);
  ok(await q.set_club_domain_canister(clubCanisterId));

  c.setPrincipal(governor);
  ok(await c.create_club(clubId, 'Disposable Test3 Starter Club', 'pocketic-only-test3', [], ['soccer']));
  ok(await c.save_team(teamInput()));
  ok(await c.add_role_grant(test2, clubId, 'parent', [teamId]));
  assert.deepEqual(await c.read_account_list_user_club_roles(test2, clubId), [['parent', [teamId]]]);
  messaging.actor.setPrincipal(governor);
  const teamChat = ok(await messaging.actor.ensure_conversation(clubId, [teamId], [test2, governor]));
  messaging.actor.setPrincipal(test2);
  ok(await messaging.actor.read_account_open_conversation(teamChat.id, 20));

  // Create the exact test event through the real event domain, rather than
  // writing a fake invitation row into the queue. This is local PocketIC only.
  const start = BigInt((await pic.getTime()) + 48 * 3_600_000);
  const input = {
    request_id: 'test2-integration-event', club_id: clubId, team_id: [teamId],
    title: 'Local Test2 Invitation', description: 'Disposable event; no real attendees',
    event_type: 'training', location: [], opponent: [], address: [], mini_league_id: [],
    rsvp_audience: ['parents_only'], adults_only: true, restricted_to_roles: [],
    target_team_ids: [], occurrences: [{starts_at_ms:start, ends_at_ms:start+3_600_000n}],
    duties: [], duty_team_id: [], reminder_hours: []
  };
  events.actor.setPrincipal(governor);
  // Live Test3's event was the *second* event in this club (sequence -1).
  // Recreate that exact local sequence to test the hard-pinned DEV readback
  // without changing its intended scope or touching a mainnet canister.
  const first = ok(await events.actor.create_event_with_setup({
    ...input, request_id: 'test2-disposable-earlier-event',
    title: 'Earlier local-only fixture'
  }));
  assert.equal(first.first_event_id, `evt-${clubId}-0`);
  const created = ok(await events.actor.create_event_with_setup(input));
  assert.equal(created.first_event_id,eventId, 'Synthetic test event ID must match gated readback');

  // Correct signed principal and Parent role, but no matching queue row yet.
  c.setPrincipal(test2);
  assert.deepEqual(option(await c.read_account_my_dev_test2_event_delivery(eventId)), [],
    'Missing notification must return null without exposing inbox inventory');

  // A different signed identity, including the club admin, cannot read it.
  for (const caller of [outsider, governor, otherAdmin]) {
    c.setPrincipal(caller);
    denied(await c.read_account_my_dev_test2_event_delivery(eventId));
  }
  c.setPrincipal(test2);
  denied(await c.read_account_my_dev_test2_event_delivery(otherEvent));
  denied(await c.read_account_my_dev_test2_event_delivery(''));

  // The queue's new method cannot be called directly by an inbox owner or admin.
  for (const caller of [test2, outsider, governor]) {
    q.setPrincipal(caller);
    denied(await q.read_trusted_dev_test2_event_delivery(eventId, test2));
    denied(await q.read_trusted_dev_test2_event_delivery(otherEvent, test2));
    denied(await q.read_trusted_dev_test2_event_delivery(eventId, outsider));
  }

  // Only the Club canister is permitted to create event-invite queue rows.
  // Former direct user/governor fixture fan-outs must now fail closed.
  q.setPrincipal(governor);
  denied(await q.fan_out([test2.toText()], clubId, 'event_invite',
    'Noncanonical fake', 'pocketic-unrelated-invite', [eventId]));
  denied(await q.fan_out([test2.toText()], clubId, 'event_invite',
    'Canonical fake', `event_invite-${eventId}-invite`, [eventId]));
  denied(await q.enqueue(`event_invite-${eventId}-invite-${test2.toText()}`,
    test2.toText(), clubId, 'club_news', 'Wrong-kind id squat', 'unrelated-key'));
  c.setPrincipal(test2);
  assert.deepEqual(option(await c.read_account_my_dev_test2_event_delivery(eventId)), [],
    'No legitimate event invitation has been sent yet');

  // Actual signed events -> Club -> Queue path creates exactly one canonical
  // notification for Test2, without external push credentials or device tokens.
  events.actor.setPrincipal(governor);
  assert.equal(ok(await events.actor.notify_event_audience(eventId,'event_invite')),1);
  assert.equal(ok(await events.actor.notify_event_audience(eventId,'event_invite')),0);
  c.setPrincipal(test2);
  const status = option(await c.read_account_my_dev_test2_event_delivery(eventId));
  assert.equal(status.length, 1);
  assert.deepEqual(Object.keys(status[0]).sort(), ['attempts','created_at_ms','status']);
  assert.equal(status[0].status, 'pending');
  assert.equal(status[0].attempts, 0);
  assert.equal(typeof status[0].created_at_ms, 'bigint');

  // A wrong queue mapping is a denial, not a fallback to another queue.
  c.setPrincipal(governor);
  ok(await c.set_notification_queue_canister(principal(8)));
  c.setPrincipal(test2);
  denied(await c.read_account_my_dev_test2_event_delivery(eventId));
  c.setPrincipal(governor);
  ok(await c.set_notification_queue_canister(queueCanisterId));

  // Revoke role after the notification exists; status becomes unavailable.
  ok(await c.remove_role_grant(test2, clubId, 'parent', [teamId]));
  c.setPrincipal(test2);
  denied(await c.read_account_my_dev_test2_event_delivery(eventId));
  c.setPrincipal(governor);
  ok(await c.add_role_grant(test2, clubId, 'parent', [teamId]));

  // Another team Parent role is insufficient even inside the same club.
  c.setPrincipal(governor);
  ok(await c.remove_role_grant(test2, clubId, 'parent', [teamId]));
  const otherTeamId = '00000000-0000-4000-8000-000000001234';
  ok(await c.save_club_subscription(bronzeClubSubscription(clubId)));
  ok(await c.save_team({ ...teamInput(), id: otherTeamId, name: 'Disposable unrelated team' }));
  ok(await c.add_role_grant(test2, clubId, 'parent', [otherTeamId]));
  c.setPrincipal(test2);
  denied(await c.read_account_my_dev_test2_event_delivery(eventId));
  c.setPrincipal(governor);
  ok(await c.remove_role_grant(test2, clubId, 'parent', ['00000000-0000-4000-8000-000000001234']));
  ok(await c.add_role_grant(test2, clubId, 'parent', [teamId]));

  // Recovered membership is sufficient, but the queue must not be fenced.
  q.setPrincipal(governor);
  ok(await q.set_transfer_fence(clubId, true));
  c.setPrincipal(test2);
  denied(await c.read_account_my_dev_test2_event_delivery(eventId));
  q.setPrincipal(governor);
  ok(await q.set_transfer_fence(clubId, false));

  // Even after a real event notice, an untrusted sender cannot create a
  // competing row using another key or a forged canonical one.
  q.setPrincipal(governor);
  denied(await q.fan_out([test2.toText()], clubId, 'event_invite',
    'Competing fake invite', 'pocketic-other-invite', [eventId]));
  c.setPrincipal(test2);
  assert.equal(option(await c.read_account_my_dev_test2_event_delivery(eventId))[0].status, 'pending');

  // Cross-service deleted-team regression (disposable, in-memory replica):
  // the same real-looking parent principal retains membership in a different
  // active team, but loses deleted U10 event access and related role grants.
  c.setPrincipal(governor);
  ok(await c.add_role_grant(test2, clubId, 'parent', [otherTeamId]));
  events.actor.setPrincipal(test2);
  assert.ok((await events.actor.read_account_list_events([clubId], [teamId]))
    .some(e => e.id === eventId), 'live-team parent must see the event before deletion');
  messaging.actor.setPrincipal(test2);
  ok(await messaging.actor.read_account_open_conversation(teamChat.id, 20));
  ok(await events.actor.read_account_get_event_roster(eventId));
  c.setPrincipal(governor);
  ok(await c.soft_delete_team(teamId));
  const survivingRoles = await c.read_account_list_user_club_roles(test2, clubId);
  assert.deepEqual(survivingRoles, [['parent', [otherTeamId]]],
    'delete revokes only the old team; independent memberships survive');
  messaging.actor.setPrincipal(test2);
  let deniedChat = false;
  try {
    const result = await messaging.actor.read_account_open_conversation(teamChat.id, 20);
    deniedChat = 'Err' in result;
  } catch { deniedChat = true; }
  assert.ok(deniedChat, 'same-club user from other team must not retain deleted-team chat access');
  deniedChat = false;
  try {
    const result = await messaging.actor.open_conversation_query(teamChat.id, 20);
    deniedChat = 'Err' in result;
  } catch { deniedChat = true; }
  assert.ok(deniedChat, 'fast chat query must reject deleted team too');
  events.actor.setPrincipal(test2);
  assert.deepEqual(await events.actor.read_account_list_events([clubId], [teamId]), [],
    'parent with a surviving sibling team cannot read deleted team events');
  denied(await events.actor.read_account_get_event_roster(eventId));
  c.setPrincipal(governor);
  ok(await c.restore_team(teamId));
  events.actor.setPrincipal(test2);
  assert.deepEqual(await events.actor.read_account_list_events([clubId], [teamId]), [],
    'restoration does not resurrect the old Parent role');
  c.setPrincipal(governor);
  ok(await c.add_role_grant(test2, clubId, 'parent', [teamId]));
  events.actor.setPrincipal(test2);
  assert.ok((await events.actor.read_account_list_events([clubId], [teamId]))
    .some(e => e.id === eventId), 'new explicit role grants work on a restored team');
  messaging.actor.setPrincipal(test2);
  ok(await messaging.actor.read_account_open_conversation(teamChat.id, 20));

  // The test never registers devices, marks delivery, or calls a live endpoint.
  console.log('PASS: disposable G2 IDs, signed Test2 Parent success/null, caller/event/queue/role/fence denials, canonical receipt-key matching, bounded response. Zero real pushes and zero deployment.');
} finally {
  await pic?.tearDown();
  await server.stop();
}
