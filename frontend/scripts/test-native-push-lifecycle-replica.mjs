// Disposable replica only. The TEST address is allocated inside PocketIC;
// no live agent, network host, stored identity or Firebase transport is used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { PocketIc } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { idlFactory } from '../src/lab/bindings/notification_queue/declarations/notification_queue.did.js';
import { removalHostPreflight } from './removal-host-preflight.mjs';
import { startRemovalLocalServer, finishRemovalLocalTest } from './removal-local-supervisor.mjs';

const output = process.env.NATIVE_PUSH_REPLICA_REPORT;
assert.ok(output, 'Native replica evidence path required');
const report = { scope: 'disposable-native-queue-only', passed: false, releaseAuthorized: false,
  alertSent: false, checks: [], remaining: ['installation lineage', 'receipt erasure', 'private endpoint', 'native TEST phone acceptance'] };
const save = () => writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
const p = n => Principal.fromUint8Array(Uint8Array.from([n, 1]));
const governor = p(1), member = p(2), worker = p(3), stranger = p(4), successor = p(5);
const ok = r => { assert.ok('Ok' in r, r.Err); return r.Ok; };
const empty = r => assert.equal(ok(r).length, 0);
let server, pic, primaryError;
try {
  // Refuse this sandbox's incompatible memory tracker before any installation.
  report.host = removalHostPreflight();
  assert.ok(process.env.NOTIFICATION_QUEUE_WASM, 'Exact queue Wasm required; no skipped proof');
  const wasm = readFileSync(process.env.NOTIFICATION_QUEUE_WASM);
  report.wasmSha256 = createHash('sha256').update(wasm).digest('hex');
  server = await startRemovalLocalServer({ binary: process.env.POCKET_IC_BIN, hardTtlSeconds: 300 });
  report.replica = server.version;
  pic = await PocketIc.create(server.url, { processingTimeoutMs: 60000 });
  const setup = extra => pic.setupCanister({ idlFactory, wasm, sender: governor,
    controllers: [governor], arg: IDL.encode([IDL.Principal], [governor]), ...extra });
  const local = await setup({ targetCanisterId: Principal.fromText('jfcdq-yiaaa-aaaal-qxloa-cai') });
  assert.equal(local.canisterId.toText(), 'jfcdq-yiaaa-aaaal-qxloa-cai', 'TEST address must exist only in this disposable replica');
  const q = local.actor;
  q.setPrincipal(governor);
  assert.equal((await q.native_push_configuration()).enabled, false);
  q.setPrincipal(stranger);
  await assert.rejects(() => q.configure_native_push_worker(worker));
  const other = await setup({});
  other.actor.setPrincipal(governor);
  assert.ok('Err' in await other.actor.configure_native_push_worker(worker));
  report.checks.push('default disabled; governor-only; exact TEST base restriction');

  q.setPrincipal(member);
  ok(await q.register_device_token('android', 'synthetic-native-device', [], []));
  q.setPrincipal(governor);
  ok(await q.grant_worker(worker));
  ok(await q.enqueue('lost-reserve', member.toText(), 'global', 'club_news', 'private fixture', 'lost-key'));
  ok(await q.configure_native_push_worker(worker));
  ok(await q.configure_native_push_worker(worker));
  assert.ok('Err' in await q.configure_native_push_worker(stranger));
  q.setPrincipal(worker);
  assert.ok('Err' in await q.claim(0n, 10));
  assert.ok('Err' in await q.recover());
  q.setPrincipal(stranger);
  assert.ok('Err' in await q.reserve_native_push());
  assert.ok('Err' in await q.authorize_native_push('lost-reserve', 'lost-key', worker));
  report.checks.push('exclusive handover; legacy claim/recover and forged authority refused');

  q.setPrincipal(worker);
  const reservations = await Promise.all([q.reserve_native_push(), q.reserve_native_push()]);
  const rows = reservations.flatMap(ok);
  assert.equal(rows.length, 1, 'Independent workers must not reserve the same source twice');
  const lost = rows[0];
  assert.equal(lost.user, member.toText());
  assert.equal(lost.token, 'synthetic-native-device');
  empty(await q.reserve_native_push());
  q.setPrincipal(member);
  assert.ok('Err' in await q.delete_notification('lost-reserve'));
  assert.ok('Err' in await q.clear_inbox(member.toText(), []));
  q.setPrincipal(governor);
  ok(await q.set_transfer_fence('global', true));
  assert.ok('Err' in await q.export_club_snapshot('global'));
  assert.ok('Err' in await q.purge_club_snapshot('global'));
  ok(await q.set_transfer_fence('global', false));
  await pic.upgradeCanister({ canisterId: local.canisterId, wasm, sender: governor,
    arg: IDL.encode([IDL.Principal], [governor]),
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] } });
  q.setPrincipal(worker);
  assert.equal((await q.native_push_configuration()).worker[0].toText(), worker.toText());
  empty(await q.reserve_native_push());
  q.setPrincipal(stranger);
  assert.ok('Err' in await q.settle_native_push(lost.receipt, 'accepted'));
  q.setPrincipal(worker);
  ok(await q.settle_native_push(lost.receipt, 'accepted'));
  ok(await q.settle_native_push(lost.receipt, 'accepted'));
  assert.ok('Err' in await q.settle_native_push(lost.receipt, 'held'));
  empty(await q.reserve_native_push());
  report.checks.push('single concurrent reservation; lost reply held through upgrade; deletion/snapshot drain; original-owner settlement');

  // A resumed registration changes its timestamp, not accepted-send occupancy.
  q.setPrincipal(member);
  await pic.advanceTime(1000);
  ok(await q.register_device_token('android', 'synthetic-native-device', [], []));
  q.setPrincipal(governor);
  ok(await q.set_transfer_fence('global', true));
  const snapshot = ok(await q.export_club_snapshot('global'));
  ok(await q.import_club_snapshot('global', snapshot));
  ok(await q.set_transfer_fence('global', false));
  q.setPrincipal(worker);
  empty(await q.reserve_native_push());
  report.checks.push('accepted occupancy survives resume and same-queue club snapshot replacement');

  q.setPrincipal(governor);
  ok(await q.enqueue('held-send', member.toText(), 'global', 'club_news', 'private fixture', 'held-key'));
  q.setPrincipal(worker);
  const held = ok(await q.reserve_native_push())[0];
  assert.ok(held);
  assert.ok(BigInt(held.receipt) > BigInt(lost.receipt), 'Sequence must survive upgrade');
  ok(await q.settle_native_push(held.receipt, 'held'));
  empty(await q.reserve_native_push());
  q.setPrincipal(governor);
  const moved = await q.rekey_principal(member, successor, false);
  assert.ok('ok' in moved);
  q.setPrincipal(worker);
  empty(await q.reserve_native_push());
  q.setPrincipal(successor);
  const inbox = ok(await q.list_inbox(successor.toText(), [], 10));
  assert.equal(inbox.find(n => n.id === 'held-send')?.status.Failed, null);
  report.checks.push('uncertain sends remain terminal; settled rekey preserves hold; receipt sequence retained');

  // All-member rollout rehearses the exact LIVE address only in PocketIC.
  const live = await setup({ targetCanisterId: Principal.fromText('w263o-3aaaa-aaaai-ayesq-cai') });
  const l = live.actor;
  l.setPrincipal(governor);
  ok(await l.grant_worker(worker));
  ok(await l.configure_native_push_worker(worker));
  l.setPrincipal(member);
  ok(await l.register_device_token('android', 'member-current-phone', [], []));
  assert.ok('Err' in await l.queue_my_native_test_alert(), 'Unapproved ordinary member remains blocked');
  l.setPrincipal(governor);
  ok(await l.enqueue('before-opening', member.toText(), 'app', 'club_news', 'Old update', 'before-opening'));
  await pic.advanceTime(1000);
  l.setPrincipal(stranger);
  await assert.rejects(() => l.configure_native_push_rollout(true, worker));
  l.setPrincipal(governor);
  assert.ok('Err' in await l.configure_native_push_rollout(true, stranger));
  const boundary = ok(await l.configure_native_push_rollout(true, worker));
  assert.ok(boundary > 0n);
  assert.equal(ok(await l.configure_native_push_rollout(true, worker)), boundary);
  l.setPrincipal(worker);
  empty(await l.reserve_native_push());
  l.setPrincipal(member);
  const id = ok(await l.queue_my_native_test_alert());
  l.setPrincipal(worker);
  const current = ok(await l.reserve_native_push())[0];
  assert.equal(current.notification_id, id);
  assert.equal(current.user, member.toText());
  ok(await l.settle_native_push(current.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  l.setPrincipal(governor);
  ok(await l.enqueue('expired-new-alert', member.toText(), 'app', 'club_news', 'Update', 'expired-new-alert'));
  await pic.advanceTime(1_800_001);
  l.setPrincipal(worker);
  empty(await l.reserve_native_push());
  l.setPrincipal(member);
  const prefs = { messages_enabled: true, events_enabled: false, media_enabled: true,
    membership_enabled: true, pitch_board_enabled: true, admin_enabled: true,
    rewards_enabled: true, pom_enabled: true, email_messages_enabled: false,
    email_events_enabled: false, email_media_enabled: false, email_membership_enabled: false,
    email_admin_enabled: false, email_pitch_board_enabled: false, email_rewards_enabled: false,
    email_pom_enabled: false, show_message_preview: false };
  ok(await l.upsert_preferences(member.toText(), prefs));
  l.setPrincipal(governor);
  ok(await l.enqueue('disabled-event', member.toText(), 'app', 'event_reminder', 'Event', 'disabled-event'));
  l.setPrincipal(worker);
  empty(await l.reserve_native_push());
  report.checks.push('thirty-minute stale-alert cutoff; ordinary-member disabled event preference prevents native reservation');

  const sealed = IDL.Record({ recipient: IDL.Text, payload: IDL.Text, public_key: IDL.Text });
  const pitchScope = IDL.Record({ board: IDL.Text, club: IDL.Text, event: IDL.Opt(IDL.Text) });
  const pitchAlert = IDL.Record({ key: IDL.Text, due_ms: IDL.Nat64, sealed: IDL.Vec(sealed),
    players: IDL.Opt(IDL.Vec(IDL.Record({ off: IDL.Text, on: IDL.Text }))) });
  const targetType = IDL.Record({ recipient: IDL.Text, public_key: IDL.Text, auth_secret: IDL.Text });
  const pitchAction = IDL.Variant({ Targets: IDL.Null, Schedule: IDL.Vec(pitchAlert), Previews: IDL.Vec(pitchAlert), Queue: pitchAlert });
  const pitchReply = IDL.Variant({ Ok: IDL.Variant({ Targets: IDL.Vec(targetType), Scheduled: IDL.Nat, Queued: IDL.Nat }), Err: IDL.Text });
  const previewRelay = await pic.setupCanister({ wasm: readFileSync(process.env.NATIVE_PREVIEW_RELAY_WASM), idlFactory: () => IDL.Service({
    pitch_relay: IDL.Func([IDL.Principal, IDL.Principal, pitchScope, IDL.Vec(IDL.Text), pitchAction], [pitchReply], []),
    set_pitch_preview_access: IDL.Func([IDL.Bool], [], []),
    hold_membership: IDL.Func([], [], []),
    set_membership_available: IDL.Func([IDL.Bool], [], []),
    membership_held: IDL.Func([], [IDL.Bool], ['query']),
    release_membership: IDL.Func([], [], []),
    targets: IDL.Func([IDL.Principal, IDL.Text], [IDL.Vec(IDL.Record({ recipient: IDL.Text, public_key: IDL.Text, auth_secret: IDL.Text }))], []),
    send: IDL.Func([IDL.Principal, IDL.Text, IDL.Text, sealed], [IDL.Variant({ Ok: IDL.Nat16, Err: IDL.Text })], []),
  }) });
  l.setPrincipal(governor);
  ok(await l.set_messaging_domain_canister(previewRelay.canisterId));
  l.setPrincipal(member);
  const publicKey = 'A'.repeat(87);
  const auth = 'B'.repeat(22);
  ok(await l.register_device_token('android', 'member-current-phone', [publicKey], [`native-preview-v1:${auth}`]));
  assert.deepEqual(await l.list_native_chat_preview_targets([member.toText()]), []);
  assert.deepEqual(await previewRelay.actor.targets(live.canisterId, member.toText()), []);
  ok(await l.upsert_preferences(member.toText(), { ...prefs, show_message_preview: true }));
  const target = { recipient: member.toText(), public_key: publicKey };
  assert.deepEqual(await previewRelay.actor.targets(live.canisterId, member.toText()), [{ ...target, auth_secret: auth }]);
  const attachment = { ...target, payload: 'C'.repeat(160) };
  assert.ok('Err' in await l.record_chat_notify_batch_with_previews('forged-preview', 'preview-fixture', member.toText(),
    'New message', [stranger.toText()], [], 'forged-preview', [attachment]));
  assert.equal(ok(await previewRelay.actor.send(live.canisterId, 'private-preview', member.toText(), attachment)), 1);
  assert.equal(ok(await previewRelay.actor.send(live.canisterId, 'private-preview', member.toText(), attachment)), 0);
  const rowId = `chat-private-preview-${member.toText()}`;
  const [chatRow] = await l.get_notification(rowId);
  assert.ok(chatRow && !chatRow.body.includes(attachment.payload));
  l.setPrincipal(worker);
  const previewDelivery = ok(await l.reserve_native_push())[0];
  assert.equal(previewDelivery.notification_id, rowId);
  assert.deepEqual(previewDelivery.private_preview, [{ binding: 'private-preview', payload: attachment.payload }]);
  ok(await l.settle_native_push(previewDelivery.receipt, 'accepted'));
  empty(await l.reserve_native_push());

  ok(await previewRelay.actor.send(live.canisterId, 'private-disabled', member.toText(), attachment));
  l.setPrincipal(member);
  ok(await l.upsert_preferences(member.toText(), prefs));
  l.setPrincipal(worker);
  const generic = ok(await l.reserve_native_push())[0];
  assert.equal(generic.notification_id, `chat-private-disabled-${member.toText()}`);
  assert.deepEqual(generic.private_preview, [], 'Preference is read again at reservation time');
  ok(await l.settle_native_push(generic.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  report.checks.push('preview directory restricted to messaging authority; encrypted attachment excluded from inbox; selected install receives it once; preference rechecked at reservation');

  // This uses a disposable authority fixture to exercise real queue staging,
  // device capability selection, preference checks and reservation.
  l.setPrincipal(governor);
  ok(await l.set_club_domain_canister(previewRelay.canisterId));
  l.setPrincipal(member);
  const scope = { board: 'team-test', club: 'preview-fixture', event: ['evt-fixture'] };
  const pairs = [[{ off: 'roster-a', on: 'roster-b' }]];
  const personalPairs = [[{ off: 'mock-1', on: 'mock-2' }]];
  const relay = action => previewRelay.actor.pitch_relay(live.canisterId, member, scope, [member.toText()], action);
  assert.ok('Err' in await l.relay_pitch_sub_push(member, scope, [member.toText()], { Targets: null }));
  assert.deepEqual(ok(await relay({ Targets: null })), { Targets: [] }, 'Old app must keep generic Android notifications');
  ok(await l.register_device_token('android', 'member-current-phone', [publicKey], [`native-preview-v2:${auth}`]));
  assert.deepEqual(ok(await relay({ Targets: null })), { Targets: [{ ...target, auth_secret: auth }] });
  assert.ok('Err' in await relay({ Queue: { key: 'bad', due_ms: 0n, sealed: [attachment], players: [] } }));
  const pitchKey = 'pitch-sub-8e80ac03-552b-41cf-be73-c4970e5f19c3-1-300';
  const due = BigInt(await pic.getTime()) + 30_000n;
  const scheduled = { key: pitchKey, due_ms: due, sealed: [], players: pairs };
  const previewFor = { ...scheduled, sealed: [attachment] };
  assert.deepEqual(ok(await relay({ Schedule: [scheduled] })), { Scheduled: 1n });
  assert.deepEqual(ok(await relay({ Schedule: [{ ...scheduled, due_ms: due + 2000n }] })), { Scheduled: 1n });
  assert.deepEqual(ok(await relay({ Previews: [{ ...previewFor, due_ms: due + 8000n }] })), { Scheduled: 0n });
  assert.deepEqual(ok(await relay({ Previews: [{ ...previewFor, players: [[{ off: 'roster-c', on: 'roster-b' }]] }] })), { Scheduled: 0n });
  assert.deepEqual(ok(await relay({ Previews: [previewFor] })), { Scheduled: 1n });
  // Another clock acknowledgement must keep the already attached preview.
  assert.deepEqual(ok(await relay({ Schedule: [{ ...scheduled, due_ms: due + 4000n }] })), { Scheduled: 1n });
  l.setPrincipal(worker);
  empty(await l.reserve_native_push());
  await pic.advanceTime(41_000);
  await pic.tick(3);
  const sub = ok(await l.reserve_native_push())[0];
  assert.equal(sub.notification_id, `${pitchKey}-${member.toText()}`);
  assert.equal(sub.body, 'A planned substitution is due');
  assert.deepEqual(sub.private_preview, [{ binding: pitchKey, payload: attachment.payload }]);
  report.checks.push('a named push keeps its sealed preview when clock acknowledgements shift the same scheduled window');
  assert.deepEqual(sub.related_id, [`${scope.board}\u001f${scope.event[0]}`]);
  l.setPrincipal(member);
  const [savedSub] = await l.get_notification(sub.notification_id);
  assert.equal(savedSub.related_id[0], [scope.board, scope.event[0], 'sub-v1', 'roster-a', 'roster-b'].join('\u001f'));
  l.setPrincipal(worker);
  ok(await l.settle_native_push(sub.receipt, 'accepted'));
  assert.deepEqual(ok(await relay({ Queue: { key: pitchKey, due_ms: due, sealed: [attachment], players: [] } })), { Queued: 0n });

  const personalKey = pitchKey.replace('-300', '-309-self');
  l.setPrincipal(stranger);
  ok(await l.register_device_token('ios', 'different-account-phone', [], []));
  const personal = { key: personalKey, due_ms: BigInt(await pic.getTime()),
    sealed: [attachment, { ...attachment, recipient: stranger.toText() }], players: personalPairs };
  assert.ok('Err' in await relay({ Queue: { ...personal, key: pitchKey } }), 'Mock IDs are rejected for shared notices');
  assert.deepEqual(ok(await previewRelay.actor.pitch_relay(live.canisterId, member, scope,
    [member.toText(), stranger.toText()], { Queue: personal })), { Queued: 1n });
  assert.deepEqual(await l.get_notification(`${personalKey}-${stranger.toText()}`), []);
  l.setPrincipal(worker);
  const personalPush = ok(await l.reserve_native_push())[0];
  assert.equal(personalPush.user, member.toText());
  assert.equal(personalPush.token, 'member-current-phone');
  l.setPrincipal(member);
  const [savedMock] = await l.get_notification(personalPush.notification_id);
  assert.equal(savedMock.related_id[0], [scope.board, scope.event[0], 'sub-v1', 'mock-1', 'mock-2'].join('\u001f'));
  l.setPrincipal(worker);
  assert.deepEqual(personalPush.private_preview, [{ binding: personalKey, payload: attachment.payload }]);
  ok(await l.settle_native_push(personalPush.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  report.checks.push('Personal substitution has the usual push kind and retains the owner preview without reserving for an additional recipient');

  const raceKey = pitchKey.replace('-300', '-310-self');
  const raceId = `${raceKey}-${member.toText()}`;
  assert.deepEqual(ok(await relay({ Queue: { ...personal, key: raceKey } })), { Queued: 1n });
  await previewRelay.actor.hold_membership();
  const signature = idlFactory({ IDL })._fields.find(([name]) => name === 'reserve_native_push')[1];
  const pending = await pic.client.submitCall({ canisterId: live.canisterId, sender: worker, method: 'reserve_native_push',
    payload: new Uint8Array(IDL.encode(signature.argTypes, [])) });
  for (let n = 0; n < 80 && !await previewRelay.actor.membership_held(); n++) await pic.tick();
  assert.equal(await previewRelay.actor.membership_held(), true);
  l.setPrincipal(member);
  ok(await l.mark_read(raceId));
  await pic.advanceTime(1000);
  ok(await l.register_device_token('android', 'member-current-phone', [publicKey], [`native-preview-v2:${auth}`]));
  await previewRelay.actor.release_membership();
  empty(IDL.decode(signature.retTypes, (await pic.client.awaitCall(pending)).body)[0]);
  const [readNotice] = await l.get_notification(raceId);
  assert.equal(readNotice.read, true);
  l.setPrincipal(worker);
  const retried = ok(await l.reserve_native_push())[0];
  assert.equal(retried?.notification_id, raceId);
  assert.deepEqual(retried.private_preview, [{ binding: raceKey, payload: attachment.payload }]);
  ok(await l.settle_native_push(retried.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  report.checks.push('reading the inbox and refreshing a device during authorization preserve the read flag and deliver exactly once');

  const revokedKey = pitchKey.replace('-300', '-600');
  await previewRelay.actor.set_pitch_preview_access(false);
  assert.deepEqual(ok(await relay({ Queue: { key: revokedKey, due_ms: due, sealed: [attachment], players: [] } })), { Queued: 1n });
  const deniedPreview = ok(await l.reserve_native_push())[0];
  assert.deepEqual(deniedPreview.private_preview, [], 'Revoked board access keeps the background fallback generic');
  ok(await l.settle_native_push(deniedPreview.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  report.checks.push('scheduled substitutions select capable devices; generic durable text; duplicate due-window suppressed; access revoked before reservation strips the preview');

  // The clock dropped the last window while the ten-second sweep was
  // still asleep. Replacing the schedule must queue it now, exactly once.
  const replaceKey = pitchKey.replace('-300', '-750');
  const currentMs = BigInt(await pic.getTime());
  assert.deepEqual(ok(await relay({ Schedule: [{ key: replaceKey, due_ms: currentMs, sealed: [], players: [] }] })), { Scheduled: 1n });
  assert.deepEqual(ok(await relay({ Schedule: [] })), { Scheduled: 0n });
  assert.deepEqual(ok(await relay({ Queue: { key: replaceKey, due_ms: currentMs, sealed: [], players: [] } })), { Queued: 0n });
  l.setPrincipal(member);
  const [replacedInboxRow] = await l.get_notification(`${replaceKey}-${member.toText()}`);
  assert.equal(replacedInboxRow?.kind, 'pitch_board_substitution');
  assert.equal(replacedInboxRow.body, 'A planned substitution is due');
  l.setPrincipal(worker);
  const replacementPush = ok(await l.reserve_native_push())[0];
  assert.equal(replacementPush.notification_id, replacedInboxRow.id);
  ok(await l.settle_native_push(replacementPush.receipt, 'accepted'));
  empty(await l.reserve_native_push());

  const futureKey = replaceKey.replace('-750', '-760');
  const staleKey = replaceKey.replace('-750', '-770');
  assert.deepEqual(ok(await relay({ Schedule: [
    { key: futureKey, due_ms: currentMs + 30_000n, sealed: [], players: [] },
    { key: staleKey, due_ms: currentMs - 61_000n, sealed: [], players: [] },
  ] })), { Scheduled: 1n });
  assert.deepEqual(ok(await relay({ Schedule: [] })), { Scheduled: 0n });
  l.setPrincipal(member);
  assert.deepEqual(await l.get_notification(`${futureKey}-${member.toText()}`), []);
  assert.deepEqual(await l.get_notification(`${staleKey}-${member.toText()}`), []);
  report.checks.push('schedule replacement preserves a fresh due inbox row and push reservation once; cancellation drops future and stale windows');

  await previewRelay.actor.set_pitch_preview_access(true);
  const upgradeWindow = {
    key: pitchKey.replace('-300', '-305'),
    due_ms: BigInt(await pic.getTime()) + 30_000n,
    sealed: [attachment], players: pairs,
  };
  assert.deepEqual(ok(await relay({ Schedule: [upgradeWindow] })), { Scheduled: 1n });
  assert.deepEqual(ok(await relay({ Schedule: [{ ...upgradeWindow,
    key: pitchKey.replace('-300', '-306'), due_ms: BigInt(await pic.getTime()) - 61_000n,
  }] })), { Scheduled: 0n }, 'A stale-only submission does not replace the pending schedule');
  ok(await l.upsert_preferences(member.toText(), { ...prefs, show_message_preview: true }));
  const pendingChatKey = 'preview-before-upgrade';
  assert.equal(ok(await previewRelay.actor.send(live.canisterId, pendingChatKey, member.toText(), attachment)), 1);
  // Settle only mocked wakes. Both the queued chat and the scheduled substitution
  // still await reservation when the queue upgrades.
  for (let i = 0; i < 6; i += 1) {
    await pic.tick(3);
    for (const { requestId, subnetId } of await pic.getPendingHttpsOutcalls()) {
      await pic.mockPendingHttpsOutcall({ requestId, subnetId, response: {
        type: 'success', body: new Uint8Array(), statusCode: 202, headers: [],
      } });
    }
  }
  await pic.upgradeCanister({ canisterId: live.canisterId, wasm, sender: governor,
    arg: IDL.encode([IDL.Principal], [governor]),
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] } });
  l.setPrincipal(worker);
  const chatAfterUpgrade = ok(await l.reserve_native_push())[0];
  assert.equal(chatAfterUpgrade?.notification_id, `chat-${pendingChatKey}-${member.toText()}`);
  assert.deepEqual(chatAfterUpgrade.private_preview, [{ binding: pendingChatKey, payload: attachment.payload }],
    'A queued chat alert retains its device-encrypted preview across the queue upgrade');
  ok(await l.settle_native_push(chatAfterUpgrade.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  report.checks.push('a queued chat alert keeps its device-encrypted preview across a queue upgrade and is reserved once');
  await pic.advanceTime(40_000);
  for (let i = 0; i < 12; i += 1) await pic.tick();
  l.setPrincipal(worker);
  const afterUpgrade = ok(await l.reserve_native_push())[0];
  assert.equal(afterUpgrade?.notification_id, `${upgradeWindow.key}-${member.toText()}`);
  assert.deepEqual(afterUpgrade.private_preview, [{ binding: upgradeWindow.key, payload: attachment.payload }],
    'A waiting substitution retains its device-encrypted names across the queue upgrade');
  ok(await l.settle_native_push(afterUpgrade.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  report.checks.push('a due substitution keeps its device-encrypted preview across a queue upgrade and is reserved once');
  await pic.advanceTime(301_000);
  await pic.tick(3);
  l.setPrincipal(member);
  const [laterSub] = await l.get_notification(afterUpgrade.notification_id);
  assert.equal(laterSub.related_id[0], [scope.board, scope.event[0], 'sub-v1', 'roster-a', 'roster-b'].join('\u001f'));
  l.setPrincipal(worker);
  report.checks.push('the authorized inbox still has the exact pair after the native preview expires; worker routes exclude player references');

  const expiringChatKey = 'expiring-chat-preview';
  assert.equal(ok(await previewRelay.actor.send(live.canisterId, expiringChatKey, member.toText(), attachment)), 1);
  await pic.advanceTime(301_000);
  const expiredChat = ok(await l.reserve_native_push())[0];
  assert.equal(expiredChat?.notification_id, `chat-${expiringChatKey}-${member.toText()}`);
  assert.deepEqual(expiredChat.private_preview, [], 'The alert remains eligible after its preview expires');
  ok(await l.settle_native_push(expiredChat.receipt, 'accepted'));
  empty(await l.reserve_native_push());
  report.checks.push('chat previews still expire after five minutes while the alert remains deliverable');
  l.setPrincipal(governor);
  const backlogRecipient = p(6).toText(); // This account has no registered device.
  for (let n = 0; n < 210; n++) {
    const id = `inbox-only-history-${n}`;
    ok(await l.enqueue(id, backlogRecipient, 'app', 'schedule_refresh', 'Old inbox refresh', id));
  }
  const backlogKey = pitchKey.replace('-300', '-390-self');
  assert.deepEqual(ok(await relay({ Queue: { ...personal, key: backlogKey } })), { Queued: 1n });
  l.setPrincipal(worker);
  const aheadOfBacklog = ok(await l.reserve_native_push())[0];
  assert.equal(aheadOfBacklog?.notification_id, `${backlogKey}-${member.toText()}`,
    'The first wake finds the new substitution beyond a full scan of inbox history');
  assert.deepEqual(aheadOfBacklog.private_preview, [{ binding: backlogKey, payload: attachment.payload }]);
  ok(await l.settle_native_push(aheadOfBacklog.receipt, 'accepted'));
  report.checks.push('a due substitution reaches the first push scan past more than 200 older inbox rows');
  const retryKey = pitchKey.replace('-300', '-391-self');
  await previewRelay.actor.set_membership_available(false);
  assert.deepEqual(ok(await relay({ Queue: { ...personal, key: retryKey } })), { Queued: 1n });
  assert.ok('Err' in await l.reserve_native_push(), 'A failed permission read issues no provider receipt');
  await pic.advanceTime(31_000);
  await pic.tick(12);
  await previewRelay.actor.set_membership_available(true);
  const authorizedRetry = ok(await l.reserve_native_push())[0];
  assert.equal(authorizedRetry?.notification_id, `${retryKey}-${member.toText()}`);
  assert.deepEqual(authorizedRetry.private_preview, [{ binding: retryKey, payload: attachment.payload }]);
  ok(await l.settle_native_push(authorizedRetry.receipt, 'accepted'));
  assert.equal(ok(await l.reserve_native_push())[0]?.notification_id, undefined);
  report.checks.push('a temporary push permission lookup failure gets a fresh reservation after backoff despite inbox history');
  for (const half of [1, 2]) {
    const start = BigInt(await pic.getTime());
    const windows = [15, 45].map(seconds => ({
      key: `pitch-sub-23456789-1234-1234-1234-123456789abc-${half}-${seconds}-self`,
      due_ms: start + BigInt(seconds * 1000), sealed: [], players: personalPairs,
    }));
    assert.deepEqual(ok(await relay({ Schedule: windows })), { Scheduled: 2n });
    assert.deepEqual(ok(await relay({ Previews: windows.map(row => ({ ...row, sealed: [attachment] })) })),
      { Scheduled: 2n });
    // Simulate the server timer missing its first minute with the board closed.
    await pic.advanceTime(111_000);
    await pic.tick(15);
    for (const window of windows) {
      const delivery = ok(await l.reserve_native_push())[0];
      assert.equal(delivery?.notification_id, `${window.key}-${member.toText()}`);
      assert.deepEqual(delivery.private_preview, [{ binding: window.key, payload: attachment.payload }]);
      ok(await l.settle_native_push(delivery.receipt, 'accepted'));
    }
    empty(await l.reserve_native_push());
  }
  report.checks.push('two closed-board windows per half retain encrypted previews through a delayed DEV timer');
  assert.equal((await l.native_push_rollout())[0].started_at_ms, boundary);
  l.setPrincipal(governor);
  ok(await l.configure_native_push_rollout(false, worker));
  l.setPrincipal(member);
  assert.ok('Err' in await l.queue_my_native_test_alert());
  report.checks.push('LIVE-address ordinary member pilot refusal; governor/worker activation; no old-alert flood; activation survives upgrade; disabling re-closes ordinary users');
  report.passed = true;
} catch (error) { primaryError = error; }
finally { await finishRemovalLocalTest({ pic, server, report, primaryError, writeReport: save }); }
