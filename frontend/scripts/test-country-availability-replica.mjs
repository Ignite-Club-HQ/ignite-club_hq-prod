// Disposable real club authority. No live host, deployment key or account.
import assert from 'node:assert/strict';
import { PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { idlFactory } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
const p = n => Principal.fromUint8Array(Uint8Array.from([n, 1]));
const governor = p(1), admin = p(2), creator = p(3), outsider = p(4);
const wasm = process.env.CLUB_DOMAIN_WASM;
assert.ok(wasm, 'Set CLUB_DOMAIN_WASM to a compiled local module');
const arg = IDL.encode([IDL.Principal], [governor]);
const ok = r => { assert.ok('Ok' in r, String(r.Err)); return r.Ok; };
const refused = r => assert.ok('Err' in r, 'Expected backend refusal');
const server = await PocketIcServer.start({ ttl: 300 }); let pic;
try {
  pic = await PocketIc.create(server.getUrl());
  // Upgrade from the exact pre-change code, with an existing club, family
  // and invite. The new migration must not rewrite or filter any of them.
  if (process.env.PREVIOUS_CLUB_DOMAIN_WASM) {
    const prior = await pic.setupCanister({ idlFactory, wasm: process.env.PREVIOUS_CLUB_DOMAIN_WASM, sender: governor, controllers: [governor], arg });
    const old = prior.actor; old.setPrincipal(creator);
    ok(await old.create_club('existing', 'Existing club', 'existing', [], []));
    const child = ok(await old.create_own_child());
    ok(await old.set_own_child_guardian(child.id, outsider, true));
    const guardians = ok(await old.list_child_guardians(child.id));
    const team = { id:'existing-team', club_id:'existing', name:'Existing team', description:[], sport:[],
      division:[], team_type:[], logo_url:[], gender:[], age_group:[], folder_id:[],
      is_active:true, archived:false, deleted_at_ms:[], is_shell:false,
      shell_contact_name:[], shell_contact_email:[], shell_invited_by:[], shell_claim_token:[],
      shell_claimed_at_ms:[], shell_claimed_by:[], playhq_team_id:[], playhq_competition_id:[], playhq_auto_create_events:false };
    ok(await old.save_team(team));
    const invite = ok(await old.create_team_invite_link('existing', 'existing-team', 'player'));
    await pic.upgradeCanister({ canisterId:prior.canisterId, wasm, sender:governor, arg,
      upgradeModeOptions:{skip_pre_upgrade:[],wasm_memory_persistence:[{keep:null}]} });
    old.setPrincipal(creator);
    assert.deepEqual(await old.list_country_availability(), {overrides:[],default_available:['AU'],default_status:'coming_soon'});
    assert.ok(ok(await old.read_my_club_memberships_indexed([],100)).clubs.includes('existing'));
    assert.deepEqual(ok(await old.list_child_guardians(child.id)), guardians);
    assert.deepEqual(ok(await old.list_team_invite_links('existing-team')), [invite]);
    assert.ok((await old.list_my_children()).some(c=>c.id===child.id));
    old.setPrincipal(governor);ok(await old.set_country_availability('AU','unavailable'));
    old.setPrincipal(creator);
    assert.ok(ok(await old.read_my_club_memberships_indexed([],100)).clubs.includes('existing'));
    assert.deepEqual(ok(await old.list_child_guardians(child.id)), guardians);
    assert.deepEqual(ok(await old.list_team_invite_links('existing-team')), [invite]);
  }
  const f = await pic.setupCanister({ idlFactory, wasm, sender: governor, controllers: [governor], arg });
  const a = f.actor;
  a.setPrincipal(creator);
  const initial = await a.list_country_availability();
  assert.deepEqual(initial, { overrides: [], default_available: ['AU'], default_status: 'coming_soon' });
  assert.equal(await a.check_club_registration('AU'), 'allowed');
  assert.equal(await a.check_club_registration('NZ'), 'coming_soon');
  refused(await a.register_club('blocked', 'Blocked', 'blocked', [], [], 'NZ'));
  refused(await a.register_club('bad', 'Bad', 'bad', [], [], 'ZZ'));
  const created = ok(await a.register_club('australian', 'Australian', 'au', [], [], 'AU'));
  assert.equal(created.id, 'australian');
  assert.deepEqual(ok(await a.get_club_home_countries(['australian'])), [['australian', 'AU']]);
  // Legacy callers cannot subsequently change their country to a closed one.
  ok(await a.create_club('legacy', 'Legacy', 'legacy', [], []));
  refused(await a.set_club_home_country('legacy', 'NZ'));
  ok(await a.set_club_home_country('legacy', 'AU'));
  a.setPrincipal(governor);
  ok(await a.add_role_grant(creator, 'not-created', 'club_admin', []));
  a.setPrincipal(creator);
  refused(await a.save_club_profile({ ...created, id: 'not-created' }));
  // Ordinary users cannot set statuses, grant approvals or read audit/private approvals.
  refused(await a.set_country_availability('NZ', 'available'));
  refused(await a.approve_club_registration(creator, 'NZ', 'self approval'));
  refused(await a.list_country_availability_audit());
  refused(await a.list_club_registration_approvals());
  // App admins (not merely the governor) have management access.
  a.setPrincipal(governor);
  ok(await a.add_role_grant(admin, '', 'app_admin', []));
  a.setPrincipal(admin);
  ok(await a.set_country_availability('NZ', 'available'));
  refused(await a.set_country_availability('NZ', 'open'));
  refused(await a.set_country_availability('ZZ', 'available'));
  a.setPrincipal(creator);
  assert.equal(await a.check_club_registration('NZ'), 'allowed');
  ok(await a.register_club('nz', 'NZ club', 'nz', [], [], 'NZ'));
  // Closing Australia blocks new registrations, NOT existing membership.
  a.setPrincipal(admin); ok(await a.set_country_availability('AU', 'coming_soon'));
  a.setPrincipal(creator);
  refused(await a.register_club('later', 'Later', 'later', [], [], 'AU'));
  refused(await a.create_club('oldlater', 'Old app later', 'oldlater', [], []));
  const memberships = ok(await a.read_my_club_memberships_indexed([], 100));
  assert.ok(memberships.clubs.includes('australian'));
  assert.ok(memberships.clubs.includes('nz'));
  assert.equal(ok(await a.get_club_home_countries(['australian']))[0][1], 'AU');
  // Pilot-only approval is account/country-scoped; no invitation/member logic changes.
  a.setPrincipal(admin);
  ok(await a.set_country_availability('GB', 'pilot_only'));
  ok(await a.approve_club_registration(creator, 'GB', 'UK pilot'));
  a.setPrincipal(outsider);
  refused(await a.register_club('uk-other', 'Other', 'other', [], [], 'GB'));
  assert.equal(await a.check_club_registration('GB'), 'pilot_only');
  a.setPrincipal(creator);
  assert.equal(await a.check_club_registration('GB'), 'approved');
  ok(await a.register_club('uk', 'UK pilot', 'uk', [], [], 'GB'));
  refused(await a.register_club('ca', 'Canada', 'ca', [], [], 'CA'));
  // Revocation is immediate on the next create, while an existing club survives.
  a.setPrincipal(admin); ok(await a.revoke_club_registration_approval(creator, 'GB'));
  a.setPrincipal(creator);
  refused(await a.register_club('uk-later', 'Later UK', 'later-uk', [], [], 'GB'));
  assert.ok(ok(await a.read_my_club_memberships_indexed([], 100)).clubs.includes('uk'));
  // Exceptional registration works for an unavailable country with explicit approval.
  a.setPrincipal(admin);
  ok(await a.set_country_availability('US', 'unavailable'));
  ok(await a.approve_club_registration(creator, 'US', 'US exception'));
  a.setPrincipal(creator); ok(await a.register_club('us', 'US exception', 'us', [], [], 'US'));
  a.setPrincipal(admin);
  const audit = ok(await a.list_country_availability_audit());
  assert.ok(audit.some(e => e.action === 'status' && e.country === 'NZ' && e.before === 'coming_soon' && e.after === 'available' && e.actor.toText() === admin.toText()));
  assert.ok(audit.some(e => e.action === 'approve' && e.subject === creator.toText()));
  assert.ok(audit.some(e => e.action === 'revoke' && e.country === 'GB'));
  ok(await a.revoke_club_registration_approval(creator, 'GB')); // idempotent repeat
  const approvals = ok(await a.list_club_registration_approvals());
  assert.equal(approvals.length, 1);
  // Durable settings, approvals, audit and existing clubs survive an upgrade.
  await pic.upgradeCanister({ canisterId: f.canisterId, wasm, sender: governor, arg,
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] } });
  a.setPrincipal(admin);
  assert.deepEqual(ok(await a.list_country_availability_audit()), audit);
  assert.deepEqual(ok(await a.list_club_registration_approvals()), approvals);
  a.setPrincipal(creator);
  assert.equal(await a.check_club_registration('US'), 'approved');
  assert.equal(await a.check_club_registration('AU'), 'coming_soon');
  assert.ok(ok(await a.read_my_club_memberships_indexed([], 100)).clubs.includes('australian'));
  console.log('PASS: real backend direct calls enforce country status and account approvals; admin authorization, legacy country immutability, retained membership, audit and upgrade persistence. No live release authorization.');
} finally { if (pic) await pic.tearDown(); await server.stop(); }
