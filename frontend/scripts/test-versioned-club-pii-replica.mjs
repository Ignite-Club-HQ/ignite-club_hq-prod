import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PocketIc } from '@dfinity/pic';
import { IDL } from '@icp-sdk/core/candid';
import { Principal } from '@icp-sdk/core/principal';
import { DerivedPublicKey, EncryptedVetKey, IbeCiphertext, IbeIdentity, IbeSeed, TransportSecretKey } from '@icp-sdk/vetkeys';
import { idlFactory as clubIdl } from '../src/lab/bindings/club_domain/declarations/club_domain.did.js';
import { idlFactory as piiIdl } from '../src/lab/bindings/pii_access_control/declarations/pii_access_control.did.js';
import { idlFactory as mediaIdl } from '../src/lab/bindings/media_blob_store/declarations/media_blob_store.did.js';
import { finishRemovalLocalTest, startRemovalLocalServer } from './removal-local-supervisor.mjs';

const root = resolve(import.meta.dirname, '../..');
const work = mkdtempSync(join(tmpdir(), 'ignite-versioned-club-'));
const moc = process.env.IGNITE_MOC ?? 'moc';
const [governor, alice, bob, outsider] = [1, 2, 3, 4].map(n => Principal.fromUint8Array(Uint8Array.of(n, 1)));
const club = 'versioned-fixture';
const names = { club, kind: { names: null } };
const photos = { club, kind: { photos: null } };
const as = (actor, caller) => { actor.setPrincipal(caller); return actor; };
const ok = reply => { assert.ok('Ok' in reply, reply.Err); return reply.Ok; };
const denied = reply => assert.ok('Err' in reply, 'Expected access denial');
const submission = members => members.map(recipient => ({ recipient, ciphertext: new Uint8Array(200).fill(1) }));
const env = (name, value) => ({ name, value });
const local = { sender: governor, controllers: [governor] };
const setupArgs = IDL.encode([IDL.Principal], [governor]);
let server, pic, primaryError;
try {
  server = await startRemovalLocalServer({ binary: join(root, 'frontend/node_modules/@dfinity/pic/pocket-ic'), hardTtlSeconds: 600 });
  pic = await PocketIc.create(server.url, { fiduciary: { state: { type: 'new' } }, processingTimeoutMs: 90_000 });
  const [identityId, clubId, piiId, storeId] = await Promise.all(Array.from({ length: 4 }, () => pic.createCanister(local)));
  const pins = [
    ['h5lly-yyaaa-aaac5-aadqq-cai', identityId], ['him2v-zqaaa-aaac5-aadta-cai', clubId],
    ['ekzhk-jaaaa-aaac5-aadya-cai', piiId], ['glatt-niaaa-aaac5-aadvq-cai', storeId],
  ];
  const rebind = path => {
    let text = readFileSync(path, 'utf8');
    for (const [real, simulated] of pins) text = text.replaceAll(real, simulated.toText());
    writeFileSync(path, text);
  };
  cpSync(join(root, 'backend/shared'), join(work, 'shared'), { recursive: true });
  rebind(join(work, 'shared/DevDmAuthorities.mo'));

  function sourceArgs(name) {
    const cwd = join(root, 'backend', name);
    return execFileSync('mops', ['sources', '--no-install'], { cwd, encoding: 'utf8' }).trim().split(/\s+/)
      .map((part, i) => i % 3 === 2 ? resolve(cwd, part) : part);
  }

  const identity = join(work, 'identity.mo');
  writeFileSync(identity, `
    import Array "mo:core/Array";
    import Principal "mo:core/Principal";
    persistent actor {
      public shared func read_principal_eligibility(subject : Principal) : async {
        #Ok : { subject : Principal; decision : { #Eligible; #Denied }; account_version : ?Nat64; denied_through_version : ?Nat64 }; #Err : Text
      } { #Ok({ subject; decision = #Eligible; account_version = ?1; denied_through_version = null }) };
      public shared ({caller}) func read_private_profile_name_authorization(requester : Principal, subjects : [Principal], scope : { kind : Text; resource : Text; authority : Principal; profile_revision : Nat64 }) : async {
        #Ok : [{ account_id : Text; principal : Principal; display_name : Text; avatar_ref : ?Text }]; #Err : Text
      } {
        if (caller.toText() != "${piiId}" or scope.authority.toText() != "${clubId}" or scope.kind != "club") return #Err("Wrong scope");
        let domain : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor("${clubId}");
        if (not (await domain.read_has_club_membership(requester, scope.resource))) return #Err("Not a member");
        for (subject in subjects.values()) { if (not (await domain.read_has_club_membership(subject, scope.resource))) return #Err("Subject not a member") };
        #Ok(subjects.map(func principal = { principal; account_id = principal.toText(); display_name = "pii-display-name:v1:${piiId}:" # principal.toText(); avatar_ref = null }))
      };
    };
  `);
  const identityWasm = join(work, 'identity.wasm');
  execFileSync(moc, [...sourceArgs('club_domain'), '-o', identityWasm, identity], { stdio: 'inherit' });
  await pic.installCode({ ...local, canisterId: identityId, wasm: identityWasm });
  const common = [env('IGNITE_DEV_VERSIONED_AUDIENCES', '1'), env('IGNITE_ACCOUNT_ADMISSION_RELEASE', '1'), env('IGNITE_ACCOUNT_SERVICE_IDENTITY', identityId.toText())];
  const piiEnv = [...common, env('IGNITE_PRIVATE_CLUB_NAME_DISPLAY_RELEASE', '1'), env('IGNITE_PRIVATE_PROFILE_IDENTITY', identityId.toText()), env('VETKD_KEY_NAME', 'key_1')];
  for (const [name, canisterId, variables, arg] of [
    ['club_domain', clubId, common, setupArgs], ['pii_access_control', piiId, piiEnv, setupArgs],
    ['media_blob_store', storeId, [...common, env('GOVERNOR_PRINCIPAL', governor.toText())], undefined],
  ]) {
    const src = join(work, name, 'src');
    cpSync(join(root, 'backend', name, 'src'), src, { recursive: true });
    rebind(join(src, 'main.mo'));
    const wasm = join(work, name + '.wasm');
    const compilerFlags = name === 'media_blob_store' ? ['--max-stable-pages', '3932160'] : [];
    execFileSync(moc, [...sourceArgs(name), ...compilerFlags, '--enhanced-migration', join(src, 'backend/migrations'), '-o', wasm, join(src, 'main.mo')], { stdio: 'inherit' });
    await pic.updateCanisterSettings({ ...local, canisterId, environmentVariables: variables });
    await pic.installCode({ ...local, canisterId, wasm, arg });
  }
  const directory = pic.createActor(clubIdl, clubId);
  const pii = pic.createActor(piiIdl, piiId);
  const store = pic.createActor(mediaIdl, storeId);
  const nameScope = { kind: 'club', resource: club, authority: clubId, profile_revision: 0n };
  ok(await as(directory, alice).create_club(club, 'Versioned fixture', 'versioned-fixture', [], []));
  ok(await as(directory, governor).add_role_grant(bob, club, 'member', []));
  ok(await as(directory, governor).set_pii_canister(piiId));
  ok(await as(pii, governor).set_club_domain_canister(clubId));
  ok(await as(store, governor).set_club_domain_canister(clubId));
  const plan = ok(await as(directory, alice).plan_versioned_club_audience(names));
  assert.equal(plan.recipients.length, 2);
  assert.deepEqual(ok(await as(directory, bob).plan_versioned_club_audience(names)).recipients, []);
  denied(await as(directory, outsider).plan_versioned_club_audience(names));
  denied(await as(directory, governor).plan_versioned_club_audience(names));
  denied(await as(directory, alice).publish_versioned_club_audience(names, plan.previous, submission([alice])));
  assert.equal(ok(await as(directory, alice).publish_versioned_club_audience(names, plan.previous, submission(plan.recipients))).epoch, 1n);
  assert.equal(ok(await as(directory, alice).publish_versioned_club_audience(photos, 0n, submission(plan.recipients))).epoch, 1n);
  const original = new Uint8Array([1, 3, 5]);
  const name = new Uint8Array(30).fill(3);
  ok(await as(pii, alice).register_pii(alice.toText(), 'display_name', original, alice));
  ok(await as(pii, alice).save_versioned_club_name(nameScope, 1n, original, name));
  denied(await as(pii, alice).refresh_private_club_name_lifecycle(alice, club, original, name));
  assert.equal(ok(await as(pii, bob).read_versioned_club_names([alice.toText()], nameScope))[0].epoch, 1n);
  assert.equal(ok(await as(directory, bob).read_versioned_club_audience(names, 1n))[0].epoch, 1n);
  await assert.rejects(async () => ok(await as(directory, outsider).read_versioned_club_audience(photos, 1n)));

  const photo = (epoch, author) => {
    const bytes = new Uint8Array(17 + author.toUint8Array().length + 31).fill(5);
    bytes.set(new TextEncoder().encode('IG PHEv1'));
    new DataView(bytes.buffer).setBigUint64(8, epoch);
    bytes[16] = author.toUint8Array().length;
    bytes.set(author.toUint8Array(), 17);
    return bytes;
  };
  async function uploadPhoto(path, bytes) {
    const upload = ok(await as(store, alice).begin_upload(path, 'image/png', BigInt(bytes.length), 1));
    ok(await as(store, alice).put_chunk(upload, 0, bytes));
    const result = await as(store, alice).finalize_upload(upload);
    if ('Err' in result) ok(await as(store, alice).abort_upload(upload));
    return result;
  }
  const sendPhoto = (bytes, leaf) => uploadPhoto(`clubs/${club}/gallery-v2/${leaf}`, bytes);
  const verification = DerivedPublicKey.deserialize(Uint8Array.from(await pii.pii_vetkey_verification_key()));
  const legacyInput = new TextEncoder().encode(`clubmedia:${club}\u001fblob`);
  const legacyPhoto = new TextEncoder().encode('Synthetic legacy gallery photo');
  const legacyCipher = IbeCiphertext.encrypt(verification, IbeIdentity.fromBytes(legacyInput), legacyPhoto, IbeSeed.random());
  const legacyPath = `clubs/${club}/gallery/legacy.png`;
  ok(await uploadPhoto(legacyPath, legacyCipher.serialize()));
  denied(await sendPhoto(photo(1n, bob), 'wrong-author.png'));
  ok(await sendPhoto(photo(1n, alice), 'first.png'));
  ok(await as(directory, governor).remove_member(club, bob));
  denied(await as(directory, bob).read_versioned_club_audience(names, 1n));
  denied(await as(pii, bob).read_versioned_club_names([alice.toText()], nameScope));
  denied(await as(pii, alice).save_versioned_club_name(nameScope, 1n, original, name));
  denied(await sendPhoto(photo(1n, alice), 'stale.png'));
  const rotation = ok(await as(directory, alice).plan_versioned_club_audience(names));
  assert.deepEqual(rotation.current, []);
  assert.deepEqual(rotation.recipients.map(p => p.toText()), [alice.toText()]);
  assert.equal(ok(await as(directory, alice).publish_versioned_club_audience(names, 1n, submission(rotation.recipients))).epoch, 2n);
  assert.equal(ok(await as(directory, alice).publish_versioned_club_audience(photos, 1n, submission(rotation.recipients))).epoch, 2n);
  ok(await as(pii, alice).save_versioned_club_name(nameScope, 2n, original, name));
  ok(await sendPhoto(photo(2n, alice), 'rotated.png'));
  assert.equal(ok(await as(directory, alice).read_versioned_club_audience(photos, 1n))[0].epoch, 1n);
  const transport = TransportSecretKey.random();
  denied(await as(pii, bob).get_club_media_vetkey(club, transport.publicKeyBytes()));
  const encryptedLegacyKey = ok(await as(pii, alice).get_club_media_vetkey(club, transport.publicKeyBytes()));
  const legacyKey = EncryptedVetKey.deserialize(Uint8Array.from(encryptedLegacyKey))
    .decryptAndVerify(transport, verification, legacyInput);
  const legacyRead = await store.http_request({ url: `/${legacyPath}`, method: 'GET', headers: [], body: new Uint8Array() });
  assert.equal(legacyRead.status_code, 200);
  assert.deepEqual(IbeCiphertext.deserialize(Uint8Array.from(legacyRead.body)).decrypt(legacyKey), legacyPhoto);
  assert.equal(ok(await as(pii, alice).read_versioned_club_names([alice.toText()], nameScope))[0].epoch, 2n);
  ok(await as(pii, alice).register_pii(alice.toText(), 'display_name', new Uint8Array([2, 3, 4]), alice));
  assert.deepEqual(ok(await as(pii, alice).read_versioned_club_names([alice.toText()], nameScope)), []);
  denied(await as(pii, alice).save_versioned_club_name(nameScope, 2n, original, name));
  console.log('PASS: versioned name and gallery authorisation, role removal, independent epochs, stale-write denial, owner name replacement, and legacy photo decryption after rotation');
} catch (error) {
  primaryError = error;
} finally {
  await finishRemovalLocalTest({ pic, server, primaryError, report: {}, writeReport: () => rmSync(work, { recursive: true, force: true }) });
}
