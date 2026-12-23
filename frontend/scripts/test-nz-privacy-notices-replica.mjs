// Real Club canister rehearsal on a disposable DEV replica. Never contacts hosted ICP.
import assert from 'node:assert/strict';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { idlFactory } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import { idlFactory as queueIdl } from '../src/lab/bindings/notification_queue/declarations/notification_queue.did.js';

const wasm = process.env.CLUB_DOMAIN_WASM;
assert.ok(wasm && process.env.NOTIFICATION_QUEUE_WASM, 'Provide CLUB_DOMAIN_WASM and NOTIFICATION_QUEUE_WASM');
const [governor, admin, guardian, adult, outsider] = [1, 2, 3, 4, 5].map(
  index => Principal.fromUint8Array(Uint8Array.from([index, 1])),
);
const ok = result => {
  assert.ok('Ok' in result, result.Err);
  return result.Ok;
};
const arg = IDL.encode([IDL.Principal], [governor]);
const server = await PocketIcServer.start();
let replica;
try {
  replica = await PocketIc.create(server.getUrl());
  const previousWasm = process.env.PREVIOUS_CLUB_DOMAIN_WASM;
  const { actor, canisterId } = await replica.setupCanister({
    idlFactory, wasm: previousWasm || wasm, sender: governor, controllers: [governor], arg,
  });
  actor.setPrincipal(governor);
  ok(await actor.create_club('nz-fixture', 'Synthetic NZ Club', 'synthetic-nz', [], []));
  ok(await actor.create_club('au-fixture', 'Synthetic AU Club', 'synthetic-au', [], []));
  ok(await actor.set_club_home_country('nz-fixture', 'NZ'));
  ok(await actor.add_role_grant(admin, 'nz-fixture', 'club_admin', []));
  const team = ok(await actor.create_shell_team_invite('nz-fixture', 'Synthetic Team', [], [])).id;
  const before = await actor.list_country_availability();
  assert.equal(new Map(before.overrides).get('NZ') ?? before.default_status, 'coming_soon');
  if (previousWasm) await replica.upgradeCanister({
    canisterId, sender: governor, wasm, arg,
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] },
  });

  const queue = await replica.setupCanister({
    idlFactory: queueIdl, wasm: process.env.NOTIFICATION_QUEUE_WASM, sender: governor, controllers: [governor], arg,
  });
  actor.setPrincipal(governor);
  queue.actor.setPrincipal(governor);
  ok(await actor.set_notification_queue_canister(queue.canisterId));
  ok(await queue.actor.set_club_domain_canister(canisterId));
  actor.setPrincipal(admin);
  const child = ok(await actor.create_child_for_parent_on_team('nz-fixture', team, guardian));
  assert.deepEqual(ok(await actor.read_nz_notice_receipt('nz-fixture', 'junior', child.id)), []);
  queue.actor.setPrincipal(guardian);
  const notifications = ok(await queue.actor.list_inbox(guardian.toText(), ['nz-fixture'], 20));
  const prompts = notifications.filter(item => item.kind === 'nz_privacy_notice');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].body, 'Please review a privacy notice in Children.');
  assert.deepEqual(prompts[0].related_id, ['nz-fixture']);
  actor.setPrincipal(outsider);
  assert.deepEqual(ok(await actor.read_nz_junior_notice(child.id)), []);
  assert.deepEqual(ok(await actor.acknowledge_nz_junior_notice(child.id, '2026-12-23')), []);
  assert.match((await actor.read_nz_notice_receipt('nz-fixture', 'junior', child.id)).Err, /Club admin/);
  actor.setPrincipal(guardian);
  const [juniorNotice] = ok(await actor.read_nz_junior_notice(child.id));
  assert.equal(juniorNotice.club_name, 'Synthetic NZ Club');
  assert.deepEqual(juniorNotice.proof, []);
  assert.match((await actor.acknowledge_nz_junior_notice(child.id, 'old')).Err, /notice changed/);
  const [acknowledged] = ok(await actor.acknowledge_nz_junior_notice(child.id, juniorNotice.version));
  const [juniorProof] = acknowledged.proof;
  assert.equal(juniorProof.version, juniorNotice.version);
  assert.ok(juniorProof.acknowledged_at_ms > 0n);
  assert.deepEqual(ok(await actor.acknowledge_nz_junior_notice(child.id, juniorNotice.version)), [acknowledged]);

  actor.setPrincipal(admin);
  assert.deepEqual(ok(await actor.read_nz_notice_receipt('nz-fixture', 'junior', child.id)), [juniorProof]);
  const { invite } = ok(await actor.create_pending_invite('club', 'nz-fixture', [], [], 'adult@example.invalid', ['member']));
  actor.setPrincipal(Principal.anonymous());
  const [inviteNotice] = await actor.get_nz_invite_notice(invite.id);
  assert.equal(inviteNotice.club_name, 'Synthetic NZ Club');
  assert.deepEqual(inviteNotice.proof, []);
  actor.setPrincipal(adult);
  assert.match((await actor.accept_pending_invite_with_nz_notice(invite.id, 'old')).Err, /notice changed/);
  assert.equal(ok(await actor.accept_pending_invite_with_nz_notice(invite.id, inviteNotice.version)).status, 'accepted');
  assert.equal(ok(await actor.accept_pending_invite_with_nz_notice(invite.id, inviteNotice.version)).status, 'accepted');
  actor.setPrincipal(outsider);
  assert.match((await actor.accept_pending_invite_with_nz_notice(invite.id, inviteNotice.version)).Err, /already accepted/);
  actor.setPrincipal(admin);
  const [adultProof] = ok(await actor.read_nz_notice_receipt('nz-fixture', 'invite', invite.id));
  assert.equal(adultProof.version, inviteNotice.version);
  assert.ok(adultProof.acknowledged_at_ms > 0n);

  const { invite: oldInvite } = ok(await actor.create_pending_invite('club', 'nz-fixture', [], [], 'old@example.invalid', ['member']));
  actor.setPrincipal(outsider);
  assert.equal(ok(await actor.accept_pending_invite(oldInvite.id)).status, 'accepted');
  actor.setPrincipal(admin);
  assert.deepEqual(ok(await actor.read_nz_notice_receipt('nz-fixture', 'invite', oldInvite.id)), []);

  actor.setPrincipal(governor);
  const { invite: auInvite } = ok(await actor.create_pending_invite('club', 'au-fixture', [], [], 'au@example.invalid', ['member']));
  assert.deepEqual(await actor.get_nz_invite_notice(auInvite.id), []);
  const auTeam = ok(await actor.create_shell_team_invite('au-fixture', 'Synthetic AU Team', [], [])).id;
  const auChild = ok(await actor.create_child_for_parent_on_team('au-fixture', auTeam, guardian));
  actor.setPrincipal(guardian);
  assert.deepEqual(ok(await actor.read_nz_junior_notice(auChild.id)), []);
  await replica.upgradeCanister({
    canisterId, sender: governor, wasm, arg,
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] },
  });
  actor.setPrincipal(admin);
  assert.deepEqual(ok(await actor.read_nz_notice_receipt('nz-fixture', 'junior', child.id)), [juniorProof]);
  assert.deepEqual(ok(await actor.read_nz_notice_receipt('nz-fixture', 'invite', invite.id)), [adultProof]);
  actor.setPrincipal(governor);
  assert.deepEqual(await actor.list_country_availability(), before);
  ok(await actor.freeze_club('nz-fixture', 1n));
  const snapshot = ok(await actor.export_club_snapshot('nz-fixture'));
  ok(await actor.import_club_snapshot('nz-fixture', snapshot));
  ok(await actor.unfreeze_club('nz-fixture', 1n));
  actor.setPrincipal(admin);
  assert.deepEqual(ok(await actor.read_nz_notice_receipt('nz-fixture', 'junior', child.id)), [juniorProof]);
  actor.setPrincipal(guardian);
  ok(await actor.delete_own_child(child.id));
  actor.setPrincipal(admin);
  assert.deepEqual(ok(await actor.read_nz_notice_receipt('nz-fixture', 'junior', child.id)), []);
  console.log('PASS: both NZ receipts recorded, scoped, durable across upgrade, and NZ registration stayed closed.');
} finally {
  await replica?.tearDown();
  await server.stop();
}
