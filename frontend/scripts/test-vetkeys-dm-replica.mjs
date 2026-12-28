import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PocketIc } from "@dfinity/pic";
import { finishRemovalLocalTest, startRemovalLocalServer } from "./removal-local-supervisor.mjs";
import { IDL } from "@icp-sdk/core/candid";
import { Principal } from "@icp-sdk/core/principal";
import { DerivedPublicKey, EncryptedVetKey, IbeCiphertext, IbeIdentity, IbeSeed, TransportSecretKey, VetKey, verifyBlsSignature } from "@icp-sdk/vetkeys";
import { idlFactory as messagingIdl } from "../src/lab/bindings/messaging_domain/declarations/messaging_domain.did.js";
import { idlFactory as queueIdl } from "../src/lab/bindings/notification_queue/declarations/notification_queue.did.js";
import { idlFactory as piiIdl } from "../src/lab/bindings/pii_access_control/declarations/pii_access_control.did.js";
import { idlFactory as clubIdl } from "../src/lab/bindings/club_domain/declarations/club_domain.did.js";
import { idlFactory as competitionIdl } from "../src/lab/bindings/competition_domain/declarations/competition_domain.did.js";
import { idlFactory as eventsIdl } from "../src/lab/bindings/events_domain/declarations/events_domain.did.js";
import { bronzeClubSubscription } from "./replica-club-subscriptions.mjs";

const root = resolve(import.meta.dirname, "../..");
const compiler = process.env.IGNITE_MOC ?? "moc";
const prod = process.argv.includes("--prod");
const prodRecovery = prod && process.argv.includes("--prod-recovery");
const prodNative = prod && readFileSync(join(root, 'backend/notification_queue/src/main.mo'), 'utf8')
  .includes('transient let openCloudProdNativeQueue');
const continuationBurst = process.argv.includes('--native-continuation-burst');
const mixedBurst = continuationBurst || process.argv.includes('--native-mixed-burst');
const nativeRosterBurst = mixedBurst || process.argv.includes('--native-roster-burst');
const fixtureWakeUrl = 'https://native-push.fixture.invalid/push';
assert.ok(!nativeRosterBurst || prodNative, 'The native roster burst requires --prod and the PROD native queue source');
const work = mkdtempSync(join(tmpdir(), "ignite-vetkeys-dm-"));
const person = n => Principal.fromUint8Array(Uint8Array.of(n, 1));
const [governor, alice, bob, outsider, admin, pushSender, clubAdmin] = [1, 2, 3, 4, 5, 6, 7].map(person);
const groupSender = Principal.selfAuthenticating(Uint8Array.of(8));
const groupClubId = "994b22c9-f889-4967-b918-822b7d1b46ce";
const legacyBody = "Synthetic pre-cutover history";
const message = "Synthetic encrypted direct message";
const as = (actor, caller) => { actor.setPrincipal(caller); return actor; };
const ok = reply => {
  assert.ok("Ok" in reply, `Expected an authorized response${reply.Err ? `: ${reply.Err}` : ''}`);
  return reply.Ok;
};
const denied = reply => assert.ok("Err" in reply, "Expected access denial");
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const binary = join(root, "frontend/node_modules/@dfinity/pic/pocket-ic");
let server;
let replica;
let primaryError;
async function run() {
  server = await startRemovalLocalServer({ binary, hardTtlSeconds: 600 });
  replica = await PocketIc.create(server.url, { fiduciary: { state: { type: "new" } }, processingTimeoutMs: 90_000 });
  const owner = { sender: governor, controllers: [governor] };
  const [identityId, messagingId, piiId, unknownId, queueId] = await Promise.all(
    Array.from({ length: 5 }, () => replica.createCanister(owner)),
  );
  const [clubAuthorityId, competitionAuthorityId] = prod ? await Promise.all([
    replica.createCanister(owner), replica.createCanister(owner),
  ]) : [];
  const eventsId = mixedBurst ? await replica.createCanister(owner) : undefined;

  // The release code is compiled separately with the exact source pins. A
  // disposable PocketIC subnet cannot host OpenCloud IDs. Compile a test-only
  // copy with the three newly allocated IDs in the same allowlist slots.
  cpSync(join(root, "backend/shared"), join(work, "shared"), { recursive: true });
  const pins = join(work, "shared", prod ? "OpenCloudDmAuthorities.mo" : "DevDmAuthorities.mo");
  const originalPins = prod
    ? ["fyeax-jqaaa-aaac5-aaeaq-cai", "e4jpf-qqaaa-aaac5-aaegq-cai", "gpwmf-yiaaa-aaac5-aaeia-cai"]
    : ["h5lly-yyaaa-aaac5-aadqq-cai", "gzgek-byaaa-aaac5-aadwq-cai", "ekzhk-jaaaa-aaac5-aadya-cai"];
  const substitute = [identityId, messagingId, piiId].reduce((source, id, index) =>
    source.replaceAll(originalPins[index], id.toText()), readFileSync(pins, "utf8"));
  writeFileSync(pins, prod ? substitute.replaceAll("eslcn-laaaa-aaac5-aaehq-cai", queueId.toText())
    .replaceAll("fndr2-iyaaa-aaac5-aaeda-cai", clubAuthorityId.toText())
    .replaceAll("ggvhz-oaaaa-aaac5-aaejq-cai", identityId.toText())
    .replaceAll("ehmta-kiaaa-aaac5-aaeea-cai", competitionAuthorityId.toText()) : substitute);
  if (!prod) {
    const domains = join(work, "shared", "OpenCloudDmAuthorities.mo");
    writeFileSync(domains, readFileSync(domains, "utf8").replaceAll("him2v-zqaaa-aaac5-aadta-cai", identityId.toText()));
  }

  const mock = join(work, "admission.mo");
  writeFileSync(mock, `
    import Error "mo:core/Error";
    import Principal "mo:core/Principal";
    import Array "mo:core/Array";
    persistent actor {
      var refused : ?Principal = null;
      var paidCounter : Nat64 = 0;
      var releasable : Bool = true;
      var photoMember : Bool = true;
      var bobChatMember : Bool = true;
      var threadFixtureClubPro : Bool = true;
      public shared func set_thread_fixture_club_pro(paid : Bool) : async () { threadFixtureClubPro := paid };
      var bobGeneration : Nat64 = 1;
      var eligibilityBatches : Nat = 0;
      type Proof = { revision : Nat64; generation : Nat64; device : Blob; counter : Nat64; expires_at : Nat64; signature : Blob };
      type Lease = { account_id : Text; account_version : Nat64; revision : Nat64; pilot_revision : Nat64; expires_at : Nat64 };
      public shared func refuse(subject : Principal) : async () { refused := ?subject };
      public shared func refuse_account_release() : async () { releasable := false };
      public shared func remove_photo_membership() : async () { photoMember := false };
      public shared func remove_bob_chat_membership() : async () { bobChatMember := false };
      public shared func rotate_bob_device() : async () { bobGeneration += 1 };
      public shared ({ caller }) func read_dev_dm_encryption_recipients(a : Principal, b : Principal) : async {
        #Ok : ?[{ principal : Principal; account : Text; generation : Nat64 }]; #Err : Text
      } {
        if (caller.toText() != "${messagingId.toText()}") return #Err("Untrusted caller");
        let alice = Principal.fromText("${alice.toText()}");
        let bob = Principal.fromText("${bob.toText()}");
        if (a == b or (a != alice and a != bob) or (b != alice and b != bob)) return #Ok(null);
        #Ok(?[a, b].map(func principal = {
          principal; account = if (principal == alice) "fixture-account" else "fixture-bob";
          generation = if (principal == alice) (1 : Nat64) else bobGeneration;
        }))
      };
      public shared ({ caller }) func consume_encryption_unlock(subject : Principal, transport : Blob, proof : Proof) : async { #Ok : Lease; #Err : Text } {
        if (caller.toText() != "${piiId.toText()}" or subject.toText() != "${alice.toText()}" or proof.generation != 1 or proof.counter <= paidCounter or transport.size() != 48) {
          return #Err("Fixture approval denied");
        };
        paidCounter := proof.counter;
        #Ok({ account_id = "fixture-account"; account_version = 1; revision = proof.revision; pilot_revision = 1; expires_at = proof.expires_at })
      };
      public shared ({ caller }) func confirm_encryption_unlock(_ : Principal, _ : Lease) : async { #Ok; #Err : Text } {
        if (caller.toText() == "${piiId.toText()}" and releasable) #Ok else #Err("Fixture approval changed")
      };
      public query func get_media_allowance(club : Text, team : ?Text) : async {
        #Ok : { limit_bytes : Nat; base_bytes : Nat; team_scoped : Bool; premium : Bool }; #Err : Text
      } {
        #Ok({ limit_bytes = 3221225472; base_bytes = 3221225472; team_scoped = false;
          premium = team == null and ((club == "thread-fixture" and threadFixtureClubPro) or club == "${groupClubId}" or club == "recovery-fixture") })
      };
      public shared func read_has_club_membership(subject : Principal, club : Text) : async Bool {
        if (club == "thread-fixture") return chatMember(subject);
        if (club == "${groupClubId}") return standardGroupMember(subject);
        if (subject == Principal.fromText("${bob.toText()}")) throw Error.reject("Fixture cohort authority unavailable");
        subject == Principal.fromText("${alice.toText()}") and (club == "cost-pilot" or (club == "recovery-fixture" and photoMember))
      };
      public query func list_club_admins(club : Text) : async [Principal] {
        if (club == "thread-fixture") [Principal.fromText("${clubAdmin.toText()}")] else []
      };
      func chatMember(p : Principal) : Bool {
        p.toText() == "${alice.toText()}" or p.toText() == "${clubAdmin.toText()}" or
          (p.toText() == "${bob.toText()}" and bobChatMember)
      };
      func standardGroupMember(p : Principal) : Bool {
        p.toText() == "${groupSender.toText()}" or p.toText() == "${bob.toText()}"
      };
      public shared ({ caller }) func read_thread_encryption_members(club : Text, team : ?Text, _owner : ?Principal, candidates : [Principal]) : async ?[Principal] {
        if (caller.toText() != "${messagingId.toText()}") return null;
        if (club == "${groupClubId}" and team == null) return ?candidates.filter(standardGroupMember);
        if (club != "thread-fixture" or (team != null and team != ?"team-fixture")) return null;
        ?candidates.filter(chatMember)
      };
      public shared func read_account_read_competition_team_access(team : Text, subject : Principal) : async {
        club_id : ?Text; is_member : Bool; can_manage : Bool
      } {
        { club_id = if (team == "team-fixture") ?"thread-fixture" else null; is_member = chatMember(subject); can_manage = false }
      };
      public shared ({ caller }) func read_chat_scope_access_batch(subject : Principal, clubs : [Text], teams : [(Text, Text)]) : async {
        #Ok : { clubs : [(Text, Bool)]; teams : [(Text, Text, Bool)] }; #Err : Text
      } {
        if (caller.toText() != "${messagingId.toText()}") return #Err("Untrusted caller");
        #Ok({ clubs = clubs.map(func c = (c, (c == "thread-fixture" and chatMember(subject)) or
          (c == "${groupClubId}" and standardGroupMember(subject))));
          teams = teams.map(func (c, t) = (c, t, c == "thread-fixture" and t == "team-fixture" and chatMember(subject))) })
      };
      public shared func read_account_is_app_admin(subject : Principal) : async Bool {
        subject == Principal.fromText("${alice.toText()}")
      };
      type Eligibility = { subject : Principal; decision : { #Eligible; #Denied }; account_version : ?Nat64;
        denied_through_version : ?Nat64 };
      func eligibility(subject : Principal) : Eligibility {
        { subject; decision = if (refused == ?subject) #Denied else #Eligible;
          account_version = ?1; denied_through_version = null }
      };
      public shared func read_principal_eligibility(subject : Principal) : async { #Ok : Eligibility; #Err : Text } {
        #Ok(eligibility(subject))
      };
      public shared ({ caller }) func read_principal_eligibilities(subjects : [Principal]) : async { #Ok : [Eligibility]; #Err : Text } {
        if (caller.toText() != "${messagingId.toText()}" or subjects.size() != 2 or subjects[0] == subjects[1]) return #Err("Invalid DM eligibility batch");
        eligibilityBatches += 1;
        #Ok(subjects.map(eligibility))
      };
      public shared ({ caller }) func read_pro_dm_entitlement(sender : Principal, peer : Principal) : async Bool {
        let a = Principal.fromText("${alice.toText()}");
        let b = Principal.fromText("${bob.toText()}");
        not ${prod} and caller.toText() == "${messagingId.toText()}" and ((sender == a and peer == b) or (sender == b and peer == a))
      };
      public query func eligibility_batch_count() : async Nat { eligibilityBatches };
    };
  `);

  function sourceArgs(name) {
    const cwd = join(root, "backend", name);
    return execFileSync("mops", ["sources"], { cwd, encoding: "utf8" })
      .trim().split(/\s+/).map((argument, index) => index % 3 === 2 ? resolve(cwd, argument) : argument);
  }

  const admissionWasm = join(work, "admission.wasm");
  execFileSync(compiler, [...sourceArgs("messaging_domain"), "-o", admissionWasm, mock], { stdio: "inherit" });
  function compile(name) {
    const actor = join(work, name, "src");
    cpSync(join(root, "backend", name, "src"), actor, { recursive: true });
    if (name === "messaging_domain") {
      const file = join(actor, "main.mo");
      const source = readFileSync(file, "utf8");
      assert.ok(source.includes("  func dmPair("), "Expected production fixture insertion point");
      const releaseGate = "transient let dmAccountEncryption = dmConfigured and not prodDm;";
      assert.ok(source.includes(releaseGate), "Pinned DEV messaging enables account encryption by default");
      // Model an upgrade so an old client can first seed version 1 and 2 history.
      writeFileSync(file, source.replace(releaseGate, "transient var dmAccountEncryption = false;").replace("  func dmPair(", `
        public shared ({ caller }) func fixture_seed_retired_dm(id : Text, peer : Principal) : async () {
          if (not isGovernor(caller)) Runtime.trap("Fixture governor only");
          let ?conversation = conversations.find(func c = c.id == id) else Runtime.trap("Fixture DM missing");
          let members = conversation.participants.map<Principal, { owner : Principal; device_id : Text; signing_key : Blob; registry_revision : Nat64 }>(func owner = {
            owner; device_id = "fixture"; signing_key = "fixture"; registry_revision = 1
          });
          let retired : RetiredDmState.Session = { conversation_id = id; revision = 1; epoch = 1;
            members; accepted = conversation.participants; welcome = null; next_sequence = 2;
            records = [{ envelope = { header = { conversation = id; revision = 1; epoch = 1; sender = peer;
              sender_device_id = "fixture"; message_id = "old-mls" }; ciphertext = "fixture old ciphertext" }; sequence = 1; created_at_ms = 1 }] };
          private_chat_ciphertext.add(id, retired);
          private_chat_archives.add(id # ":1", retired);
          private_chat_backups.add(peer, { ciphertext = ("fixture backup" : Blob); updated_ms = (1 : Nat64) });
          messages := messages.concat([{ conversation_id = id; id = "historical-plain"; sender = peer;
            body = "Synthetic pre-cutover history"; sequence = 1; idempotency_key = "historical-plain";
            edited_at_ms = null; attachment = null; created_at_ms = 1; reply_to_id = null } : Types.Message]);
        };
        public query func fixture_retired_dm_rows() : async Nat {
          private_chat_ciphertext.size() + private_chat_archives.size() + private_chat_backups.size()
        };
        public shared ({ caller }) func fixture_pin_prior_audience(id : Text, replaced : Principal, previous : Principal) : async () {
          if (not isGovernor(caller)) Runtime.trap("Fixture governor only");
          let ?conversation = conversations.find(func c = c.id == id) else Runtime.trap("Fixture DM missing");
          vetkeys_dm_audiences.add(id, conversation.participants.map(func p = if (p == replaced) previous else p));
        };
        public shared ({ caller }) func fixture_enable_general_dm() : async () {
          if (not isGovernor(caller)) Runtime.trap("Fixture governor only");
          dmAccountEncryption := dmConfigured;
        };
        func dmPair(`));
    }
    if (name === "notification_queue") {
      const file = join(actor, "main.mo");
      let source = readFileSync(file, "utf8");
      if (nativeRosterBurst) {
        source = source.replace(/https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/icp-dev-push-sender/g,
          fixtureWakeUrl);
        assert.ok(source.includes(fixtureWakeUrl) && !source.includes('supabase.co/functions/v1/icp-dev-push-sender'));
      }
      writeFileSync(file, prodNative
        ? source.replaceAll("fyeax-jqaaa-aaac5-aaeaq-cai", identityId.toText())
          .replaceAll("eslcn-laaaa-aaac5-aaehq-cai", queueId.toText())
        : source.replaceAll("h5lly-yyaaa-aaac5-aadqq-cai", identityId.toText())
        .replaceAll("gzgek-byaaa-aaac5-aadwq-cai", messagingId.toText())
        .replaceAll("gxejc-2iaaa-aaac5-aadxq-cai", queueId.toText()));
    }
    if (name === "pii_access_control") {
      const file = join(actor, "main.mo");
      writeFileSync(file, readFileSync(file, "utf8")
        .replaceAll("him2v-zqaaa-aaac5-aadta-cai", identityId.toText())
        .replaceAll("ekzhk-jaaaa-aaac5-aadya-cai", piiId.toText()));
    }
    if (name === 'events_domain' && eventsId) {
      const file = join(actor, 'main.mo');
      const source = readFileSync(file, 'utf8');
      assert.ok(source.includes('eanvu-hqaaa-aaac5-aaeeq-cai'), 'Expected the PROD event invitation authority');
      writeFileSync(file, source.replaceAll('fyeax-jqaaa-aaac5-aaeaq-cai', identityId.toText())
        .replaceAll('eanvu-hqaaa-aaac5-aaeeq-cai', eventsId.toText()));
    }
    const wasm = join(work, name + ".wasm");
    execFileSync(compiler, [...sourceArgs(name), "--enhanced-migration", join(actor, "backend/migrations"),
      "-o", wasm, join(actor, "main.mo")], { stdio: "inherit" });
    return wasm;
  }
  const chatWasm = compile("messaging_domain");
  const piiWasm = compile("pii_access_control");
  const queueWasm = compile("notification_queue");
  const env = (name, value) => ({ name, value });
  const common = [env(prod ? "IGNITE_DM_VETKEYS_PROD" : "IGNITE_DM_VETKEYS_DEV", "1"), env("IGNITE_ACCOUNT_ADMISSION_RELEASE", "1"),
    env("IGNITE_ACCOUNT_SERVICE_IDENTITY", identityId.toText())];
  const chatFeature = env(prod ? "IGNITE_CHAT_VETKEYS_PROD" : "IGNITE_CHAT_VETKEYS_DEV", "1");
  const chatEnv = [...common, chatFeature, env("IGNITE_DM_PII_AUTHORITY", piiId.toText())];
  await replica.updateCanisterSettings({ ...owner, canisterId: messagingId, environmentVariables: chatEnv });
  await replica.updateCanisterSettings({ ...owner, canisterId: unknownId, environmentVariables: chatEnv });
  await replica.updateCanisterSettings({ ...owner, canisterId: piiId, environmentVariables: [
    ...common, chatFeature, env("IGNITE_DM_MESSAGING_AUTHORITY", messagingId.toText()), env("VETKD_KEY_NAME", "key_1"),
    ...(prodRecovery ? [env("IGNITE_PII_RECOVERY_PROD", "1")] : []),
  ] });

  await replica.updateCanisterSettings({ ...owner, canisterId: queueId, environmentVariables: prod ? common : [...common, chatFeature] });

  const init = IDL.encode([IDL.Principal], [governor]);
  await replica.installCode({ ...owner, canisterId: identityId, wasm: admissionWasm });
  await replica.installCode({ ...owner, canisterId: messagingId, wasm: chatWasm, arg: init });
  await replica.installCode({ ...owner, canisterId: unknownId, wasm: chatWasm, arg: init });
  await replica.installCode({ ...owner, canisterId: piiId, wasm: piiWasm, arg: init });
  await replica.installCode({ ...owner, canisterId: queueId, wasm: queueWasm, arg: init });
  const chat = replica.createActor(messagingIdl, messagingId);
  const unknown = replica.createActor(messagingIdl, unknownId);
  const pii = replica.createActor(piiIdl, piiId);
  const queue = replica.createActor(queueIdl, queueId);
  const dayMs = 86_400_000;
  const startDay = BigInt(Math.floor((await replica.getTime()) / dayMs)) + 1n;
  denied(await as(pii, governor).read_vetkeys_usage(startDay - 1n, 1n));
  denied(await as(pii, alice).enable_vetkeys_usage(startDay));
  denied(await as(pii, governor).enable_vetkeys_usage(startDay - 1n));
  ok(await as(pii, governor).enable_vetkeys_usage(startDay));
  ok(await as(pii, governor).enable_vetkeys_usage(startDay));
  denied(await as(pii, governor).enable_vetkeys_usage(startDay + 1n));
  const meteringSubject = person(99);
  const fixtureRecord = "vetkeys-meter-fixture";
  const transport = TransportSecretKey.random().publicKeyBytes();
  ok(await as(pii, meteringSubject).register_pii(fixtureRecord, "name", [1], meteringSubject));
  assert.equal(ok(await as(pii, meteringSubject).get_encrypted_pii_vetkeys_batch([fixtureRecord], "name", transport))[0].length, 1);
  await replica.setTime(Number(startDay) * dayMs + 60_000);
  denied(await as(pii, governor).read_vetkeys_usage(startDay, 1n));
  await as(pii, meteringSubject).pii_vetkey_verification_key();
  assert.deepEqual(ok(await as(pii, alice).get_encrypted_pii_vetkeys_batch([fixtureRecord], "name", transport)), [[]]);
  assert.equal(ok(await as(pii, meteringSubject).get_encrypted_pii_vetkeys_batch([fixtureRecord], "name", transport))[0].length, 1);
  // The management canister rejects an invalid transport key after submission.
  await assert.rejects(as(pii, meteringSubject).get_encrypted_pii_vetkeys_batch([fixtureRecord], "name", [1]));
  await replica.upgradeCanister({ canisterId: piiId, sender: governor, wasm: piiWasm, arg: init,
    upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] } });
  await replica.setTime(Number(startDay + 2n) * dayMs + 60_000);
  denied(await as(pii, alice).read_vetkeys_usage(startDay, 2n));
  denied(await as(pii, governor).read_vetkeys_usage(startDay - 1n, 3n));
  assert.deepEqual(ok(await as(pii, governor).read_vetkeys_usage(startDay, 2n)), { daily: [
    { day: startDay, counts: [{ attribution: { unresolved: null }, feature: { individual_names: null }, submitted: 2n, confirmed: 1n }] },
    { day: startDay + 1n, counts: [] },
  ] });
  console.log("PASS: opt-in aggregate vetKeys usage, access controls, no inactive/denied/public-key usage, and measured zero days");
  const fixture = replica.createActor(({ IDL: I }) => I.Service({
    fixture_seed_retired_dm: I.Func([I.Text, I.Principal], [], []),
    fixture_retired_dm_rows: I.Func([], [I.Nat], ["query"]),
    fixture_pin_prior_audience: I.Func([I.Text, I.Principal, I.Principal], [], []),
    fixture_enable_general_dm: I.Func([], [], []),
  }), messagingId);
  if (prod) {
    // Exercise the real roster receivers as well as the synthetic membership
    // fixture below, so a DEV-only pin cannot make PROD team sends fail closed.
    for (const [name, canisterId] of [["club_domain", clubAuthorityId], ["competition_domain", competitionAuthorityId]]) {
      await replica.updateCanisterSettings({ ...owner, canisterId, environmentVariables: common });
      await replica.installCode({ ...owner, canisterId, wasm: compile(name), arg: init });
    }
  }
  if (prod && !nativeRosterBurst) {
    const club = replica.createActor(clubIdl, clubAuthorityId);
    const competition = replica.createActor(competitionIdl, competitionAuthorityId);
    const clubId = ok(await as(club, governor).create_club("prod-thread-fixture", "Production thread fixture", "thread-fixture", [], [])).id;
    ok(await as(club, governor).set_messaging_domain_canister(messagingId));
    ok(await as(club, governor).add_role_grant(alice, clubId, "player", []));
    const allowedClub = await as(club, messagingId).read_thread_encryption_members(clubId, [], [], [alice, outsider]);
    assert.deepEqual(allowedClub[0]?.map(id => id.toText()), [alice.toText()]);
    assert.deepEqual(await as(club, unknownId).read_thread_encryption_members(clubId, [], [], [alice]), []);
    const competitionId = ok(await as(competition, governor).create_competition(clubId, "Production Cup", "Fixture season")).id;
    ok(await as(competition, governor).grant_role(alice, "competition_admin", competitionId, []));
    ok(await as(competition, governor).grant_role(bob, "referee", competitionId, []));
    const allowedAdmins = await as(competition, messagingId).read_thread_encryption_admins(competitionId, bob);
    assert.deepEqual(allowedAdmins[0]?.map(id => id.toText()), [alice.toText()]);
    assert.deepEqual(await as(competition, unknownId).read_thread_encryption_admins(competitionId, bob), []);

    ok(await as(club, governor).add_role_grant(bob, clubId, "player", []));
    assert.equal(await as(chat, alice).can_send_pro_dm(bob), false);
    denied(await as(chat, alice).get_or_create_dm(bob));
    ok(await as(chat, governor).set_club_domain_canister(clubAuthorityId));
    ok(await as(chat, governor).set_club_dm_allowed_roles(clubId, ["player"]));
    const subscription = bronzeClubSubscription(clubId);
    ok(await as(club, governor).save_club_subscription(subscription));
    const oldDm = ok(await as(chat, alice).get_or_create_dm(bob)).id;
    await as(fixture, governor).fixture_seed_retired_dm(oldDm, alice);
    assert.equal(await fixture.fixture_retired_dm_rows(), 3n);
    denied(await as(chat, governor).retire_dev_dm_mls());
    denied(await as(chat, alice).read_dm_vetkeys(oldDm, { latest: null }, 32n));
    assert.equal(await as(chat, alice).read_dm_vetkey_access(oldDm), false);
    denied(await as(chat, alice).send_message(oldDm, "Retired DM still rejects plaintext", "old", [], []));
    const conversation = ok(await as(chat, alice).get_or_create_dm(bob)).id;
    assert.notEqual(conversation, oldDm);
    assert.equal(ok(await as(chat, bob).get_or_create_dm(alice)).id, conversation);
    assert.equal(await fixture.fixture_retired_dm_rows(), 3n, "PROD leaves legacy ciphertext and backups untouched");
    denied(await as(chat, alice).send_message(conversation, "New DM rejects plaintext", "plain", [], []));
    denied(await as(pii, alice).get_dm_sign_in_public_key());
    denied(await as(pii, Principal.anonymous()).get_dev_pii_recovery_public_key());
    denied(await as(pii, alice).get_account_unlock_verification_key());
    const publicKey = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, alice).get_dm_vetkey_public_key())));
    async function keyFor(participant) {
      const transport = TransportSecretKey.random();
      const wrapped = ok(await as(pii, participant).get_dm_vetkey(messagingId, conversation, transport.publicKeyBytes()));
      const scope = encoder.encode(messagingId.toText() + "\u001f" + conversation);
      return EncryptedVetKey.deserialize(Uint8Array.from(wrapped)).decryptAndVerify(transport, publicKey, scope).asDerivedKeyMaterial();
    }
    assert.equal(await as(chat, alice).read_dm_vetkey_access(conversation), true);
    assert.equal(await as(chat, bob).read_dm_vetkey_access(conversation), true);
    for (const nonParticipant of [governor, outsider, Principal.anonymous()]) {
      assert.equal(await as(chat, nonParticipant).read_dm_vetkey_access(conversation), false);
      denied(await as(pii, nonParticipant).get_dm_vetkey(messagingId, conversation, TransportSecretKey.random().publicKeyBytes()));
      denied(await as(chat, nonParticipant).read_dm_vetkeys(conversation, { latest: null }, 32n));
    }
    denied(await as(pii, alice).get_dm_vetkey(unknownId, conversation, TransportSecretKey.random().publicKeyBytes()));
    const domain = "ignite-dm-message-v1";
    const id = "prod-replica-message";
    const aad = encoder.encode(JSON.stringify([domain, messagingId.toText(), conversation, id, alice.toText()]));
    const ciphertext = await (await keyFor(alice)).encryptMessage(message, domain, aad);
    const receipt = ok(await as(chat, alice).send_dm_vetkeys(conversation, { version: 1n, message_id: id, ciphertext }));
    const [stored] = ok(await as(chat, bob).read_dm_vetkeys(conversation, { latest: null }, 32n)).records;
    assert.equal(stored.sequence, receipt.sequence);
    assert.equal(decoder.decode(await (await keyFor(bob)).decryptMessage(Uint8Array.from(stored.envelope.ciphertext), domain, aad)), message);
    assert.equal(ok(await as(chat, bob).read_my_vetkeys_dm_inbox(100))[0].conversation_id, conversation);
    ok(await as(club, governor).save_club_subscription({ ...subscription, expires_at_ms: [0n] }));
    const afterDowngrade = await as(chat, alice).send_dm_vetkeys(conversation, {
      version: 1n, message_id: "after-downgrade", ciphertext,
    });
    assert.match(afterDowngrade.Err, /shared Pro/);
    assert.equal(await as(chat, bob).read_dm_vetkey_access(conversation), true);
    assert.equal(ok(await as(chat, bob).read_dm_vetkeys(conversation, { latest: null }, 32n)).records.length, 1);
    ok(await as(chat, bob).block_user(alice));
    assert.equal(await as(chat, alice).read_dm_vetkey_access(conversation), false);
    assert.equal(await as(chat, bob).read_dm_vetkey_access(conversation), false);
    ok(await as(chat, bob).unblock_user(alice));
    if (prodRecovery) {
      // Use the disposable membership receiver to exercise PROD photo access.
      ok(await as(pii, governor).set_club_domain_canister(identityId));
      const photoScope = { club_photo: "recovery-fixture" };
      assert.equal(await as(pii, alice).read_dev_cached_pii_audience_access("club_media", photoScope.club_photo), true);
      assert.equal(await as(pii, outsider).read_dev_cached_pii_audience_access("club_media", photoScope.club_photo), false);
      const rootPublic = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, alice).get_dev_pii_recovery_public_key())));
      const rootTransport = TransportSecretKey.random();
      const rootCipher = ok(await as(pii, alice).get_dev_pii_recovery_vetkey(rootTransport.publicKeyBytes()));
      const rootKey = EncryptedVetKey.deserialize(Uint8Array.from(rootCipher)).decryptAndVerify(
        rootTransport, rootPublic, encoder.encode(alice.toText() + "\u001f1"),
      );
      const photoTransport = TransportSecretKey.random();
      const photoPublic = DerivedPublicKey.deserialize(Uint8Array.from(await as(pii, alice).pii_vetkey_verification_key()));
      const photoCipher = ok(await as(pii, alice).get_club_media_vetkey(photoScope.club_photo, photoTransport.publicKeyBytes()));
      const photoKey = EncryptedVetKey.deserialize(Uint8Array.from(photoCipher)).decryptAndVerify(
        photoTransport, photoPublic, encoder.encode("clubmedia:recovery-fixture\u001fblob"),
      );
      const material = await rootKey.asDerivedKeyMaterial();
      const domain = "ignite-opencloud-prod-pii-recovery-wrap-v1";
      const copy = await material.encryptMessage(photoKey.serialize(), domain, photoScope.club_photo);
      ok(await as(pii, alice).save_dev_pii_recovery_wrap(photoScope, [], copy));
      denied(await as(pii, outsider).save_dev_pii_recovery_wrap(photoScope, [], copy));
      const [storedPhotoCopy] = ok(await as(pii, alice).read_dev_pii_recovery_wrap(photoScope, []));
      assert.deepEqual(await material.decryptMessage(Uint8Array.from(storedPhotoCopy), domain, photoScope.club_photo), photoKey.serialize());
    }
    console.log("PASS: disposable PROD pins, encrypted participant round trip, plaintext and nonparticipant denial, and retained legacy history");
  }
  const today = BigInt(Math.floor((await replica.getTime()) / 86_400_000));
  if (!prod) {
    assert.deepEqual(ok(await as(pii, governor).read_vetkeys_cost_pilot(today, 1n)), { pilot: [], daily: [] });
    denied(await as(pii, alice).configure_vetkeys_cost_pilot("cost-pilot", identityId, today));
    denied(await as(pii, governor).configure_vetkeys_cost_pilot("cost-pilot", unknownId, today));
    ok(await as(pii, governor).configure_vetkeys_cost_pilot("cost-pilot", identityId, today));
    ok(await as(pii, governor).configure_vetkeys_cost_pilot("cost-pilot", identityId, today));
    denied(await as(pii, governor).configure_vetkeys_cost_pilot("other-club", identityId, today));
    denied(await as(pii, governor).read_vetkeys_cost_pilot(today - 1n, 1n));
    denied(await as(pii, alice).read_vetkeys_cost_pilot(today, 1n));
  }
  ok(await as(chat, governor).set_notification_queue_canister(queueId));
  ok(await as(chat, governor).set_club_domain_canister(identityId));
  ok(await as(queue, governor).set_messaging_domain_canister(messagingId));
  if (prod) {
    if (!nativeRosterBurst) {
      const due = BigInt(await replica.getTime()) + 300_000n;
      ok(await as(queue, alice).schedule_message("pre-cutover", alice.toText(), { Group: null }, [], [], ["prior-chat"], [],
        "Legacy schedule retained", [], [], due, { None: null }, [], []));
    }
    await replica.updateCanisterSettings({ ...owner, canisterId: queueId, environmentVariables: [...common, chatFeature] });
    await replica.upgradeCanister({ canisterId: queueId, sender: governor, wasm: queueWasm, arg: init,
      upgradeModeOptions: { skip_pre_upgrade: [], wasm_memory_persistence: [{ keep: null }] } });
  }
  await assert.rejects(as(queue, outsider).configure_native_push_worker(pushSender), /Governor required/);
  ok(await as(queue, governor).configure_native_push_worker(pushSender));
  ok(await as(queue, governor).configure_native_push_rollout(true, pushSender));
  const deviceKey = 'A'.repeat(87);
  const sealedPreview = { recipient: bob.toText(), public_key: deviceKey, payload: 'C'.repeat(160) };
  ok(await as(queue, bob).register_device_token("android", "replica-only-bob", [deviceKey], [`native-preview-v2:${'B'.repeat(22)}`]));
  ok(await as(queue, alice).register_device_token("ios", "replica-only-alice", [], []));
  const admission = replica.createActor(({ IDL: I }) => I.Service({
    eligibility_batch_count: I.Func([], [I.Nat], ["query"]),
    refuse: I.Func([I.Principal], [], []), refuse_account_release: I.Func([], [], []),
    remove_photo_membership: I.Func([], [], []),
    remove_bob_chat_membership: I.Func([], [], []),
    rotate_bob_device: I.Func([], [], []),
    set_thread_fixture_club_pro: I.Func([I.Bool], [], []),
  }), identityId);

  const threadPublic = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, alice).get_thread_vetkey_public_key())));
  const threadInput = (thread, epoch, authority = messagingId) => encoder.encode([authority.toText(), thread, epoch.toString()].join("\u001f"));
  async function threadKey(who, thread, epoch) {
    const transport = TransportSecretKey.random();
    const response = ok(await as(pii, who).get_thread_vetkey(messagingId, thread, epoch, transport.publicKeyBytes()));
    return EncryptedVetKey.deserialize(Uint8Array.from(response)).decryptAndVerify(transport, threadPublic, threadInput(thread, epoch));
  }
  const members = [alice, bob];
  const clubThread = ok(await as(chat, governor).ensure_conversation("thread-fixture", [], members)).id;
  const teamThread = ok(await as(chat, governor).ensure_conversation("thread-fixture", ["team-fixture"], members)).id;
  const groupThread = ok(await as(chat, alice).create_group_with_roles("thread-fixture", [], "Fixture Group", "group", [[alice, "admin"], [bob, "member"]])).conversation_id;
  const [clubMeta, teamMeta, groupMeta] = ok(await as(chat, bob).read_account_get_group_metadata_multi([clubThread, teamThread, groupThread]));
  assert.deepEqual([clubMeta.kind, clubMeta.club_id, clubMeta.team_id], ["club", ["thread-fixture"], []]);
  assert.deepEqual([teamMeta.kind, teamMeta.club_id, teamMeta.team_id], ["team", ["thread-fixture"], ["team-fixture"]]);
  assert.equal(groupMeta.name, "Fixture Group");
  const openGroup = ok(await as(chat, alice).create_group_with_roles("thread-fixture", [], "Open Club Group", "group", [[alice, "owner"], [bob, "member"]]));
  ok(await as(chat, alice).set_group_join_policy(openGroup.conversation_id, "open_to_club", []));
  await admission.set_thread_fixture_club_pro(false);
  await assert.rejects(as(chat, alice).create_group_with_roles("thread-fixture", [], "Another club group", "group", [[alice, "owner"]]), /Club Pro/);
  await assert.rejects(as(chat, bob).read_account_get_group_metadata(clubThread), /Club Pro/);
  await assert.rejects(as(chat, bob).read_account_get_group_metadata(openGroup.conversation_id), /Club Pro/);
  await assert.rejects(as(chat, alice).set_group_join_policy(groupThread, "open_to_club", []), /Club Pro/);
  assert.equal(ok(await as(chat, bob).read_account_get_group_metadata(groupThread)).name, "Fixture Group");
  assert.equal(ok(await as(chat, bob).read_account_get_group_metadata(teamThread)).kind, "team");
  await admission.set_thread_fixture_club_pro(true);
  assert.equal(ok(await as(chat, bob).read_account_get_group_metadata(clubThread)).kind, "club");
  for (const [id, metadata] of [[clubThread, clubMeta], [teamThread, teamMeta]]) {
    assert.deepEqual(ok(await as(chat, bob).read_account_get_group_metadata(id)), metadata);
    await assert.rejects(as(chat, outsider).read_account_get_group_metadata(id), /access forbidden|membership revoked/i);
    await assert.rejects(as(chat, outsider).read_account_get_group_metadata_multi([id]), /access forbidden|membership revoked/i);
  }
  const broadcastThread = ok(await as(chat, alice).ensure_broadcast_conversation()).id;
  const sealThread = (thread, epoch, token, body, reply = null, sender = alice) => {
    const clear = encoder.encode(JSON.stringify([thread, sender.toText(), token, reply, body]));
    const ciphertext = IbeCiphertext.encrypt(threadPublic, IbeIdentity.fromBytes(threadInput(thread, epoch)), clear, IbeSeed.random());
    return { clear, ciphertext, wire: `ignite-thread-v1:${epoch}:${Buffer.from(ciphertext.serialize()).toString("base64url")}` };
  };
  if (nativeRosterBurst) {
    const club = replica.createActor(clubIdl, clubAuthorityId);
    ok(await as(club, governor).set_messaging_domain_canister(messagingId));
    ok(await as(chat, governor).set_club_domain_canister(clubAuthorityId));
    ok(await as(queue, governor).set_club_domain_canister(clubAuthorityId));
    const canisters = { club: clubAuthorityId, chat: messagingId, queue: queueId, pii: piiId, admission: identityId };
    let events;
    if (eventsId) {
      await replica.updateCanisterSettings({ ...owner, canisterId: eventsId, environmentVariables: common });
      await replica.installCode({ ...owner, canisterId: eventsId, wasm: compile('events_domain'), arg: init });
      events = replica.createActor(eventsIdl, eventsId);
      ok(await as(events, governor).set_club_domain_canister(clubAuthorityId));
      ok(await as(club, governor).set_events_domain_canister(eventsId));
      canisters.events = eventsId;
    }
    await exerciseNativeRosterBurst({ club, chat, queue, events, canisters, replica, threadKey, sealThread });
    return;
  }
  const standardGroup = ok(await as(chat, governor).ensure_default_club_chat(groupClubId, "club_committee", [], [
    [governor, "owner"], [groupSender, "member"], [bob, "member"],
  ])).conversation_id;
  const standardEpoch = ok(await as(chat, groupSender).read_thread_encryption_epoch(standardGroup));
  const legacyGroupKey = `${standardGroup}:${groupSender.toText()}:${Date.now()}`;
  assert.ok(legacyGroupKey.length > 128, "The old composer key exceeds the canister limit for a standard group and a full-length principal");
  const groupText = "Synthetic encrypted committee message";
  const legacyGroupBody = sealThread(standardGroup, standardEpoch, legacyGroupKey, groupText, null, groupSender);
  assert.deepEqual(await as(chat, groupSender).send_thread_message(standardGroup, legacyGroupBody.wire, legacyGroupKey, [], [], []), { Err: "Invalid message" });

  const groupKey = randomUUID();
  denied(await as(chat, groupSender).send_message(standardGroup, groupText, groupKey, [], []));
  const groupBody = sealThread(standardGroup, standardEpoch, groupKey, groupText, null, groupSender);
  const sendStandardGroup = () => as(chat, groupSender).send_thread_message(standardGroup, groupBody.wire, groupKey, [], [], []);
  const groupReceipt = ok(await sendStandardGroup());
  assert.equal(ok(await sendStandardGroup()).id, groupReceipt.id);
  const groupPage = ok(await as(chat, bob).read_account_list_latest_messages_page(standardGroup, [], 20));
  assert.equal(groupPage.messages.length, 1);
  assert.equal(groupPage.messages[0].id, groupReceipt.id);
  assert.equal(groupPage.messages[0].sender.toText(), groupSender.toText());
  assert.equal(groupPage.messages[0].body, groupBody.wire);
  assert.deepEqual(groupBody.ciphertext.decrypt(await threadKey(bob, standardGroup, standardEpoch)), groupBody.clear);
  ok(await as(chat, bob).mark_read(standardGroup, groupReceipt.id));

  assert.deepEqual(await as(chat, bob).list_club_admin_threads("thread-fixture"), [], "Listing never creates a member thread");
  const staffThread = ok(await as(chat, clubAdmin).ensure_club_admin_thread("thread-fixture", clubAdmin)).id;
  const bobAdminThread = ok(await as(chat, bob).ensure_club_admin_thread("thread-fixture", bob)).id;
  const memberEpoch = ok(await as(chat, bob).read_thread_encryption_epoch(bobAdminThread));
  const contact = sealThread(bobAdminThread, memberEpoch, "contact-admin", "Fixture message to club admins", null, bob);
  ok(await as(chat, bob).send_thread_message(bobAdminThread, contact.wire, "contact-admin", [], [], []));
  const ownAdminThreads = await as(chat, bob).list_club_admin_threads("thread-fixture");
  assert.deepEqual(ownAdminThreads.map(row => [row.id, row.member.toText()]), [[bobAdminThread, bob.toText()]]);
  assert.deepEqual((await as(chat, clubAdmin).list_club_admin_threads("thread-fixture")).map(row => row.id).sort(), [staffThread, bobAdminThread].sort());
  assert.deepEqual(await as(chat, alice).list_club_admin_threads("thread-fixture"), [], "Other club members cannot discover the thread");
  await assert.rejects(as(chat, outsider).list_club_admin_threads("thread-fixture"), /Club chat access forbidden/);
  for (const reader of [bob, clubAdmin]) {
    const page = ok(await as(chat, reader).read_account_list_latest_messages_page(bobAdminThread, [], 1));
    assert.equal(page.messages[0].body, contact.wire);
    assert.deepEqual(contact.ciphertext.decrypt(await threadKey(reader, bobAdminThread, memberEpoch)), contact.clear);
  }
  denied(await as(pii, alice).get_thread_vetkey(messagingId, bobAdminThread, memberEpoch, TransportSecretKey.random().publicKeyBytes()));
  assert.equal(await as(chat, governor).authorize_thread_vetkey(alice, groupThread, 1n), false);
  for (const thread of [clubThread, teamThread, groupThread, broadcastThread]) {
    const epoch = ok(await as(chat, alice).read_thread_encryption_epoch(thread));
    const token = `encrypted-${thread}`;
    const { clear, ciphertext, wire: body } = sealThread(thread, epoch, token, "synthetic encrypted chat");
    denied(await as(chat, alice).send_message(thread, "must never be stored", token, [], []));
    const receipt = ok(await as(chat, alice).send_thread_message(thread, body, token, [], [], [bob]));
    assert.equal(ok(await as(chat, alice).send_thread_message(thread, body, token, [], [], [bob])).id, receipt.id);
    const page = ok(await as(chat, bob).read_account_list_latest_messages_page(thread, [], 20));
    assert.equal(page.messages.length, 1);
    assert.equal(page.messages[0].body, body);
    assert.equal(page.messages[0].sender.toText(), alice.toText());
    // The recipient's private profile reader uses this same authenticated
    // metadata to resolve the stored sender against the owning club.
    const metadata = [clubMeta, teamMeta, groupMeta].find(row => row.conversation_id === thread);
    if (metadata) assert.ok(metadata.members.some(member => member.toText() === page.messages[0].sender.toText()));
    const bobKey = await threadKey(bob, thread, epoch);
    assert.deepEqual(ciphertext.decrypt(bobKey), clear);
    const wrongAudience = IbeCiphertext.encrypt(threadPublic, IbeIdentity.fromBytes(threadInput(thread, epoch + 1n)), clear, IbeSeed.random());
    assert.throws(() => wrongAudience.decrypt(bobKey));
    if (thread !== broadcastThread) {
      for (const who of [outsider, admin, governor, Principal.anonymous()]) {
        denied(await as(pii, who).get_thread_vetkey(messagingId, thread, epoch, TransportSecretKey.random().publicKeyBytes()));
        await assert.rejects(as(chat, who).read_account_list_latest_messages_page(thread, [], 20), /access forbidden|Account admission|Encrypted chat unavailable/i);
      }
      denied(await as(pii, bob).get_thread_vetkey(unknownId, thread, epoch, TransportSecretKey.random().publicKeyBytes()));
      denied(await as(pii, bob).get_thread_vetkey(messagingId, thread, epoch + 1n, TransportSecretKey.random().publicKeyBytes()));
    }
    let root = await bobKey.asDerivedKeyMaterial();
    if (prodRecovery) {
      const publicKey = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, bob).get_dev_pii_recovery_public_key())));
      const transport = TransportSecretKey.random();
      const encrypted = ok(await as(pii, bob).get_dev_pii_recovery_vetkey(transport.publicKeyBytes()));
      const rootKey = EncryptedVetKey.deserialize(Uint8Array.from(encrypted)).decryptAndVerify(
        transport, publicKey, encoder.encode(bob.toText() + "\u001f1"),
      );
      root = await rootKey.asDerivedKeyMaterial();
    }
    const wrap = await root.encryptMessage(bobKey.serialize(), "fixture-wrap", thread);
    if (prod && !prodRecovery) {
      denied(await as(pii, bob).save_thread_key_copy(messagingId, thread, epoch, wrap));
      denied(await as(pii, bob).read_thread_key_copy(messagingId, thread, epoch));
    } else {
      ok(await as(pii, bob).save_thread_key_copy(messagingId, thread, epoch, wrap));
      const [saved] = ok(await as(pii, bob).read_thread_key_copy(messagingId, thread, epoch));
      assert.deepEqual(await root.decryptMessage(Uint8Array.from(saved), "fixture-wrap", thread), bobKey.serialize());
      assert.deepEqual(ok(await as(pii, alice).read_thread_key_copy(messagingId, thread, epoch)), []);
      if (prodRecovery) {
        denied(await as(pii, bob).read_thread_key_copy(unknownId, thread, epoch));
        if (thread !== broadcastThread) denied(await as(pii, outsider).save_thread_key_copy(messagingId, thread, epoch, wrap));
      }
    }
  }
  const pollMarker = "sealed:fixture-poll";
  const pollBody = sealThread(groupThread, 1n, pollMarker, JSON.stringify(["Fixture question?", ["One", "Two"]]));
  denied(await as(chat, alice).create_poll(groupThread, [], "Plain question?", ["One", "Two"]));
  const poll = ok(await as(chat, alice).create_poll(groupThread, [], pollBody.wire, [pollMarker, "1"]));
  ok(await as(chat, bob).vote_poll(poll.id, 1));
  const pollResult = ok(await as(chat, bob).read_account_get_poll_results(poll.id));
  assert.deepEqual(pollResult.poll.options, [pollMarker, "1"]);
  assert.deepEqual(pollBody.ciphertext.decrypt(await threadKey(bob, groupThread, 1n)), pollBody.clear);
  const slot = BigInt(await replica.getTime()) + 15_000n;
  const scheduledThreadBody = sealThread(groupThread, 1n, "sched:shared-fixture", "Fixture scheduled message");
  const schedule = body => as(queue, alice).schedule_message("shared-fixture", alice.toText(), { Group: null }, [], [], [groupThread], [],
    body, [], [], slot, { None: null }, [], [{ mentions: [bob], sealed: [sealedPreview] }]);
  denied(await schedule("Plain schedule is forbidden"));
  ok(await schedule(scheduledThreadBody.wire));
  await replica.advanceTime(305_000);
  await replica.tick(15);
  const [delivered] = ok(await as(queue, alice).read_account_list_scheduled(alice.toText(), [groupThread]));
  assert.deepEqual(delivered.status, { Sent: null });
  if (prod) {
    const [legacy] = ok(await as(queue, alice).read_account_list_scheduled(alice.toText(), ["prior-chat"]));
    assert.deepEqual(legacy.status, { Failed: null });
    assert.deepEqual(legacy.error_message, ["Please reschedule this message using encrypted chat"]);
    assert.equal(legacy.body, "Legacy schedule retained");
  }
  const newest = ok(await as(chat, bob).read_account_list_latest_messages_page(groupThread, [], 1)).messages[0];
  assert.equal(newest.body, scheduledThreadBody.wire);
  assert.equal(newest.idempotency_key, `sched:shared-fixture:${slot}`);
  const scheduledAlertId = `chat-${newest.id}-${bob.toText()}`;
  const [scheduledAlert] = await as(queue, bob).get_notification(scheduledAlertId);
  assert.equal(scheduledAlert?.kind, 'message_mention');
  assert.ok(!scheduledAlert.body.includes(sealedPreview.payload));
  const reserveFor = async notificationId => {
    for (let i = 0; i < 40; i++) {
      const [push] = ok(await as(queue, pushSender).reserve_native_push());
      if (!push || push.notification_id === notificationId) return push;
      ok(await as(queue, pushSender).settle_native_push(push.receipt, 'accepted'));
    }
  };
  if (prodNative) {
    const threadPush = await reserveFor(scheduledAlertId);
    assert.deepEqual(threadPush?.private_preview, [{ binding: `sched:shared-fixture:${slot}`, payload: sealedPreview.payload }]);
    ok(await as(queue, pushSender).settle_native_push(threadPush.receipt, 'accepted'));
  }
  await as(admission, governor).remove_bob_chat_membership();
  await assert.rejects(as(chat, bob).list_club_admin_threads("thread-fixture"), /Club chat access forbidden/);
  assert.equal(ok(await as(chat, alice).read_thread_encryption_epoch(teamThread)), 2n);
  denied(await as(pii, bob).get_thread_vetkey(messagingId, teamThread, 1n, TransportSecretKey.random().publicKeyBytes()));
  denied(await as(pii, bob).read_thread_key_copy(messagingId, teamThread, 1n));
  denied(await as(chat, bob).read_thread_encryption_epoch(teamThread));
  assert.ok(await threadKey(alice, teamThread, 1n));
  await assert.rejects(as(chat, bob).read_account_get_group_metadata(teamThread), /access forbidden|membership revoked/i);
  ok(await as(chat, alice).soft_delete_group(groupThread));
  denied(await as(pii, alice).get_thread_vetkey(messagingId, groupThread, 1n, TransportSecretKey.random().publicKeyBytes()));

  if (prod) {
    console.log(prodRecovery
      ? "PASS: PROD shared-chat recovery, account root, group isolation and removal"
      : "PASS: PROD shared chat encryption, scheduling, member-only keys, revocation and portable-key copy denial");
    return;
  }

  denied(await as(unknown, governor).retire_dev_dm_mls());
  denied(await as(chat, outsider).retire_dev_dm_mls());
  const conversation = ok(await as(chat, alice).get_or_create_dm(bob)).id;
  denied(await as(chat, alice).read_dm_vetkeys(conversation, { latest: null }, 32n));
  ok(await as(chat, governor).grant_role(admin, "app_admin", [], []));
  await as(fixture, governor).fixture_seed_retired_dm(conversation, alice);
  assert.equal(await fixture.fixture_retired_dm_rows(), 3n);
  ok(await as(chat, governor).retire_dev_dm_mls());
  ok(await as(chat, governor).retire_dev_dm_mls());

  assert.equal(await fixture.fixture_retired_dm_rows(), 0n);
  const history = ok(await as(chat, alice).read_account_list_latest_messages_page(conversation, [], 1));
  assert.equal(history.messages[0].body, legacyBody, "Retirement preserves unrelated legacy history");
  const batchesBeforeOpen = await admission.eligibility_batch_count();
  assert.deepEqual(ok(await as(chat, alice).read_dm_vetkeys(conversation, { latest: null }, 1n)).records, []);
  assert.equal(await admission.eligibility_batch_count(), batchesBeforeOpen + 1n, "A first page checks both participants in one admission call");

  const verification = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, alice).get_dm_vetkey_public_key())));
  const domain = "ignite-dm-message-v1";
  const aad = (id, sender) => encoder.encode(JSON.stringify([domain, messagingId.toText(), conversation, id, sender.toText()]));
  async function keyFor(participant, thread = conversation) {
    const transport = TransportSecretKey.random();
    const encrypted = ok(await as(pii, participant).get_dm_vetkey(messagingId, thread, transport.publicKeyBytes()));
    const scope = encoder.encode(messagingId.toText() + "\u001f" + thread);
    return await EncryptedVetKey.deserialize(Uint8Array.from(encrypted)).decryptAndVerify(transport, verification, scope).asDerivedKeyMaterial();
  }

  for (const deniedCaller of [outsider, admin, governor, Principal.anonymous()]) {
    denied(await as(chat, deniedCaller).read_dm_vetkeys(conversation, { latest: null }, 32n));
    denied(await as(pii, deniedCaller).get_dm_vetkey(messagingId, conversation, TransportSecretKey.random().publicKeyBytes()));
  }
  denied(await as(pii, alice).get_dm_vetkey(unknownId, conversation, TransportSecretKey.random().publicKeyBytes()));
  denied(await as(chat, alice).send_message(conversation, legacyBody, "old", [], []));
  assert.equal(await as(chat, governor).authorize_dm_vetkey(alice, conversation), false);

  assert.deepEqual(ok(await as(chat, bob).read_my_vetkeys_dm_inbox(100)), []);
  const aliceKey = await keyFor(alice);
  const id = "new-message";
  const envelope = { version: 1n, message_id: id, ciphertext: await aliceKey.encryptMessage(message, domain, aad(id, alice)) };
  // An unavailable queue cannot prevent the DM from committing. The same
  // notice is handed to the restored queue once the retry becomes due.
  ok(await as(chat, governor).set_notification_queue_canister(unknownId));
  const committed = ok(await as(chat, alice).send_dm_vetkeys(conversation, envelope));
  assert.equal(committed.sender.toText(), alice.toText());
  assert.equal(ok(await as(chat, alice).send_dm_vetkeys(conversation, envelope)).sequence, committed.sequence);
  denied(await as(chat, bob).send_dm_vetkeys(conversation, envelope));

  // Rediscovery uses separate actors representing fresh recipient and sender
  // sessions. It does not rely on cached device keys or a preview read.
  const freshChat = replica.createActor(messagingIdl, messagingId);
  for (const [member, peer] of [[bob, alice], [alice, bob]]) {
    const [row] = ok(await as(freshChat, member).read_my_vetkeys_dm_inbox(100));
    assert.equal(row.conversation_id, conversation);
    assert.equal(row.peer.toText(), peer.toText());
    assert.equal(row.message_count, 1n);
    assert.equal(row.last_message_at_ms, committed.created_at_ms);
  }
  assert.deepEqual(ok(await as(freshChat, outsider).read_my_vetkeys_dm_inbox(100)), []);
  await replica.tick(10);
  assert.deepEqual(await as(queue, bob).get_notification(`chat-encrypted-${conversation}-${id}-${bob.toText()}`), []);
  ok(await as(chat, governor).set_notification_queue_canister(queueId));
  await replica.advanceTime(31_000);
  await replica.tick(16);
  let alerts;
  for (let attempt = 0; attempt < 6; attempt++) {
    alerts = ok(await as(queue, bob).list_inbox(bob.toText(), [], 1));
    if (alerts.length) break;
  }
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].related_id[0], conversation);
  assert.equal(alerts[0].body, "New encrypted message");
  assert.equal(alerts[0].kind, "message_chat");
  assert.deepEqual(ok(await as(queue, alice).list_inbox(alice.toText(), [], 1)), []);
  denied(await as(queue, outsider).reserve_native_push());
  denied(await as(queue, alice).enqueue("fake-alert", bob.toText(), "app", "native_test", "Fake", "fake-alert"));
  denied(await as(queue, alice).record_chat_notify_batch("encrypted-fake", conversation, alice.toText(), "Fake", [bob.toText()], []));
  const [reserved] = ok(await as(queue, pushSender).reserve_native_push());
  assert.equal(reserved.user, bob.toText());
  assert.equal(reserved.token, "replica-only-bob");
  assert.equal(reserved.body, "New encrypted message");
  assert.equal(reserved.key, "encrypted-" + conversation + "-" + id);
  ok(await as(queue, pushSender).settle_native_push(reserved.receipt, "accepted"));
  assert.deepEqual(ok(await as(queue, pushSender).reserve_native_push()), []);
  const bobKey = await keyFor(bob);
  const page = ok(await as(chat, bob).read_dm_vetkeys(conversation, { latest: null }, 32n));
  assert.equal(page.records.length, 1);
  const ciphertext = Uint8Array.from(page.records[0].envelope.ciphertext);
  assert.equal(decoder.decode(await bobKey.decryptMessage(ciphertext, domain, aad(id, alice))), message);
  await assert.rejects(bobKey.decryptMessage(ciphertext, domain, aad(id, bob)));
  await assert.rejects(bobKey.decryptMessage(ciphertext, domain, aad("other-id", alice)));
  const reaction = await bobKey.encryptMessage(JSON.stringify("👍"), domain, aad(`reaction-v1:${id}:1`, bob));
  for (const caller of [outsider, admin, governor, Principal.anonymous()]) {
    denied(await as(chat, caller).read_dm_vetkeys_reactions(conversation, id));
    denied(await as(chat, caller).set_dm_vetkeys_reaction(conversation, id, 1n, reaction));
  }
  const savedReaction = ok(await as(chat, bob).set_dm_vetkeys_reaction(conversation, id, 1n, reaction));
  assert.deepEqual(ok(await as(chat, bob).set_dm_vetkeys_reaction(conversation, id, 1n, reaction)), savedReaction);
  const [seenReaction] = ok(await as(chat, alice).read_dm_vetkeys_reactions(conversation, id));
  assert.equal(seenReaction.sender.toText(), bob.toText());
  assert.equal(decoder.decode(await aliceKey.decryptMessage(Uint8Array.from(seenReaction.ciphertext), domain,
    aad(`reaction-v1:${id}:1`, bob))), JSON.stringify("👍"));
  await assert.rejects(aliceKey.decryptMessage(Uint8Array.from(seenReaction.ciphertext), domain, aad(`reaction-v1:${id}:2`, bob)));
  const [reactionPage] = ok(await as(chat, alice).read_dm_vetkeys(conversation, { after: committed.sequence }, 32n)).reactions;
  assert.equal(reactionPage.length, 1);
  assert.deepEqual(ok(await as(chat, alice).read_dm_vetkeys(conversation, { latest: null }, 1n)).reactions, []);
  assert.equal(ok(await as(chat, alice).read_my_vetkeys_dm_inbox(100))[0].message_count, 1n);
  const removed = await bobKey.encryptMessage("null", domain, aad(`reaction-v1:${id}:2`, bob));
  ok(await as(chat, bob).set_dm_vetkeys_reaction(conversation, id, 2n, removed));
  assert.ok("Conflict" in await as(chat, bob).set_dm_vetkeys_reaction(conversation, id, 1n, reaction));
  ciphertext[ciphertext.length - 1] ^= 1;
  await assert.rejects(bobKey.decryptMessage(ciphertext, domain, aad(id, alice)));

  assert.equal((await as(chat, bob).read_account_my_unread_counts())[0].count, 1n);
  ok(await as(chat, bob).mark_read(conversation, id));
  assert.equal((await as(chat, bob).read_account_my_unread_counts()).length, 0);
  assert.equal(ok(await as(chat, alice).read_account_list_read_receipts(conversation))[0].message_id, id);

  assert.equal(await as(chat, alice).read_dm_vetkey_access(conversation), true);
  ok(await as(chat, bob).block_user(alice));
  assert.equal(await as(chat, alice).read_dm_vetkey_access(conversation), false);
  assert.equal(await as(chat, bob).read_dm_vetkey_access(conversation), false);
  denied(await as(chat, alice).read_dm_vetkeys(conversation, { latest: null }, 32n));
  denied(await as(chat, alice).read_dm_vetkeys_reactions(conversation, id));
  denied(await as(chat, bob).set_dm_vetkeys_reaction(conversation, id, 2n, removed));
  denied(await as(pii, alice).get_dm_vetkey(messagingId, conversation, TransportSecretKey.random().publicKeyBytes()));
  ok(await as(chat, bob).unblock_user(alice));
  ok(await as(chat, bob).delete_direct_conversation_for_me(conversation));
  assert.equal(ok(await as(chat, bob).get_or_create_dm(alice)).id, conversation);
  assert.equal(ok(await as(chat, bob).get_direct_conversation(conversation)).id, conversation);
  assert.deepEqual(ok(await as(chat, bob).read_dm_vetkeys_message(conversation, id)), []);
  assert.deepEqual(ok(await as(chat, bob).read_dm_vetkeys_reactions(conversation, id)), []);
  denied(await as(chat, bob).set_dm_vetkeys_reaction(conversation, id, 2n, removed));
  assert.equal(ok(await as(chat, alice).read_dm_vetkeys_message(conversation, id)).length, 1);
  assert.deepEqual(ok(await as(chat, bob).read_my_vetkeys_dm_inbox(100)), []);
  const id2 = "newer-message";
  const reply = { body: "Latest synthetic DM", replyTo: id };
  const ciphertext2 = await aliceKey.encryptMessage(JSON.stringify(reply), domain, aad(`reply-v2:${id2}`, alice));
  ok(await as(chat, alice).send_dm_vetkeys(conversation, { version: 2n, message_id: id2, ciphertext: ciphertext2 }));
  const [sealedReply] = ok(await as(chat, bob).read_dm_vetkeys_message(conversation, id2));
  assert.equal(sealedReply.envelope.version, 2n);
  assert.deepEqual(JSON.parse(decoder.decode(await bobKey.decryptMessage(Uint8Array.from(sealedReply.envelope.ciphertext), domain,
    aad(`reply-v2:${id2}`, alice)))), reply);
  await assert.rejects(bobKey.decryptMessage(Uint8Array.from(sealedReply.envelope.ciphertext), domain, aad(id2, alice)));
  let latestAlert;
  for (let attempt = 0; attempt < 6; attempt++) {
    [latestAlert] = ok(await as(queue, bob).list_inbox(bob.toText(), [], 1));
    if (latestAlert?.idempotency_key.endsWith(id2)) break;
  }
  assert.equal(latestAlert?.idempotency_key, "encrypted-" + conversation + "-" + id2);
  assert.equal(await as(chat, queueId).read_native_dm_notice_access(bob, conversation, `encrypted-${conversation}-${id}`), false);
  assert.equal(await as(chat, queueId).read_native_dm_notice_access(bob, conversation, `encrypted-${conversation}-${id2}`), true);
  assert.equal(await as(chat, outsider).read_native_dm_notice_access(bob, conversation, `encrypted-${conversation}-${id2}`), false);
  ok(await as(chat, bob).block_user(alice));
  assert.deepEqual(ok(await as(queue, pushSender).reserve_native_push()), [], "Blocking stops queued phone delivery");
  ok(await as(chat, bob).unblock_user(alice));

  denied(await as(chat, admin).delete_direct_conversation_for_everyone(conversation));
  ok(await as(chat, alice).delete_direct_conversation_for_everyone(conversation));
  denied(await as(chat, alice).get_direct_conversation(conversation));
  denied(await as(chat, alice).read_dm_vetkeys_reactions(conversation, id));
  denied(await as(pii, bob).get_dm_vetkey(messagingId, conversation, TransportSecretKey.random().publicKeyBytes()));
  const replacement = ok(await as(chat, bob).get_or_create_dm(alice)).id;
  assert.notEqual(replacement, conversation);
  assert.equal(ok(await as(chat, alice).get_or_create_dm(bob)).id, replacement);
  assert.equal(ok(await as(chat, alice).get_direct_conversation(replacement)).id, replacement);
  assert.deepEqual(ok(await as(chat, bob).read_dm_vetkeys(replacement, { latest: null }, 32n)).records, []);

  // A principal relink can update a legacy participant list without changing
  // the pinned cryptographic audience. That old link must not win discovery.
  await as(fixture, governor).fixture_pin_prior_audience(replacement, bob, outsider);
  denied(await as(chat, alice).get_direct_conversation(replacement));
  const reopened = ok(await as(chat, alice).get_or_create_dm(bob)).id;
  assert.notEqual(reopened, replacement);
  assert.equal(ok(await as(chat, bob).get_or_create_dm(alice)).id, reopened);
  denied(await as(chat, outsider).get_direct_conversation(reopened));
  const scope = encoder.encode(JSON.stringify([domain, messagingId.toText(), reopened, id, alice.toText()]));
  const restarted = await keyFor(alice, reopened);
  const newCiphertext = await restarted.encryptMessage(message, domain, scope);
  ok(await as(chat, alice).send_dm_vetkeys(reopened, { ...envelope, ciphertext: newCiphertext }));
  const [newMessage] = ok(await as(chat, bob).read_dm_vetkeys(reopened, { latest: null }, 32n)).records;
  assert.equal(decoder.decode(await (await keyFor(bob, reopened)).decryptMessage(Uint8Array.from(newMessage.envelope.ciphertext), domain, scope)), message);
  assert.equal(ok(await as(chat, bob).read_my_vetkeys_dm_inbox(100))[0].conversation_id, reopened);

  const encodeEpoch = epoch => {
    const wire = new Uint8Array(60);
    wire.set(encoder.encode('IG DMEv1'));
    new DataView(wire.buffer).setBigUint64(8, epoch);
    return wire;
  };
  const makeWraps = recipients => recipients.map((recipient, at) => ({ recipient, ciphertext: new Uint8Array(200).fill(at + 1) }));
  await as(fixture, governor).fixture_enable_general_dm();
  const [first] = ok(await as(chat, alice).plan_dm_account_audience(reopened));
  assert.match((await as(chat, alice).send_dm_vetkeys(reopened, {
    ...envelope, message_id: 'legacy-after-rollout', ciphertext: newCiphertext,
  })).Err, /Account-encrypted DM required/);
  assert.deepEqual(ok(await as(chat, alice).send_dm_vetkeys(reopened, { ...envelope, ciphertext: newCiphertext })), newMessage);
  assert.deepEqual(ok(await as(chat, bob).read_dm_vetkeys_message(reopened, id)), [newMessage]);
  assert.deepEqual(first.current, []);
  assert.deepEqual(first.recipients.map(row => row.principal.toText()).sort(), [alice.toText(), bob.toText()].sort());
  const signed = makeWraps(first.recipients);
  denied(await as(chat, alice).publish_dm_account_audience(reopened, 0n, [signed[0], signed[0]]));
  for (const forbidden of [outsider, admin, governor, Principal.anonymous()]) {
    denied(await as(chat, forbidden).plan_dm_account_audience(reopened));
    denied(await as(chat, forbidden).read_dm_account_audience(reopened, 1n, []));
  }
  const aliceWrap = ok(await as(chat, alice).publish_dm_account_audience(reopened, first.previous, signed));
  assert.equal(aliceWrap.epoch, 1n);
  const bobWrap = ok(await as(chat, bob).read_dm_account_audience(reopened, 1n, []));
  assert.equal(bobWrap.account, 'fixture-bob');
  assert.notDeepEqual(bobWrap.ciphertext, aliceWrap.ciphertext);
  assert.deepEqual(ok(await as(chat, bob).publish_dm_account_audience(reopened, 0n, makeWraps(first.recipients))), bobWrap);
  denied(await as(chat, alice).send_dm_vetkeys(reopened, { ...envelope, message_id: 'legacy-downgrade', ciphertext: newCiphertext }));
  const accountMessage = { version: 3n, message_id: 'account-msg', ciphertext: encodeEpoch(1n) };
  const savedAccountMessage = ok(await as(chat, alice).send_dm_vetkeys(reopened, accountMessage));
  assert.deepEqual(ok(await as(chat, alice).send_dm_vetkeys(reopened, accountMessage)), savedAccountMessage);
  await as(admission, governor).rotate_bob_device();
  denied(await as(chat, alice).send_dm_vetkeys(reopened, { ...accountMessage, message_id: 'stale-generation' }));
  denied(await as(chat, bob).read_dm_account_audience(reopened, 1n, []));
  assert.deepEqual(ok(await as(chat, bob).read_dm_account_audience(reopened, 1n, ['account-msg'])), bobWrap);
  const [rotated] = ok(await as(chat, alice).plan_dm_account_audience(reopened));
  assert.equal(rotated.previous, 1n);
  assert.deepEqual(rotated.current, []);
  denied(await as(chat, alice).publish_dm_account_audience(reopened, rotated.previous, signed));
  const newerWrap = ok(await as(chat, bob).publish_dm_account_audience(reopened, rotated.previous, makeWraps(rotated.recipients)));
  assert.equal(newerWrap.generation, 2n);
  assert.equal(newerWrap.epoch, 2n);
  ok(await as(chat, bob).set_dm_vetkeys_reaction(reopened, 'account-msg', 1n, encodeEpoch(2n)));
  assert.equal(ok(await as(chat, alice).read_dm_account_audience(reopened, 2n, ['account-msg'])).epoch, 2n);

  const now = BigInt(await replica.getTime());
  const due = now + 15_000n;
  const scheduled = { version: 3n, message_id: 'account-scheduled', ciphertext: encodeEpoch(2n) };
  const cancelled = { ...scheduled, message_id: 'account-cancelled' };
  const obsolete = { ...scheduled, message_id: 'account-obsolete' };
  const acceptedSchedule = ok(await as(chat, alice).schedule_account_dm(reopened, due, scheduled, [[sealedPreview]]));
  assert.deepEqual(ok(await as(chat, alice).schedule_account_dm(reopened, due, scheduled, [[sealedPreview]])), acceptedSchedule);
  assert.deepEqual(acceptedSchedule.status, { Pending: null });
  denied(await as(chat, governor).schedule_account_dm(reopened, due, scheduled, []));
  denied(await as(chat, bob).read_my_account_dm_schedule(reopened, scheduled.message_id));
  denied(await as(chat, alice).send_dm_vetkeys(reopened, scheduled));
  ok(await as(chat, alice).schedule_account_dm(reopened, due, cancelled, [[sealedPreview]]));
  denied(await as(chat, bob).cancel_account_dm_schedule(reopened, cancelled.message_id));
  ok(await as(chat, alice).cancel_account_dm_schedule(reopened, cancelled.message_id));
  ok(await as(chat, alice).schedule_account_dm(reopened, due + 30_000n, obsolete, []));
  assert.equal(ok(await as(chat, alice).list_my_account_dm_schedules(reopened, [])).rows.length, 3);
  assert.deepEqual(ok(await as(chat, bob).list_my_account_dm_schedules(reopened, [])).rows, []);
  assert.deepEqual(ok(await as(chat, bob).read_dm_vetkeys_message(reopened, scheduled.message_id)), []);
  await replica.advanceTime(16_000);
  await replica.tick(25);
  assert.deepEqual(ok(await as(chat, alice).read_my_account_dm_schedule(reopened, scheduled.message_id)).status, { Sent: null });
  assert.deepEqual(ok(await as(chat, bob).read_dm_vetkeys_message(reopened, cancelled.message_id)), []);
  const scheduledDmId = `chat-encrypted-${reopened}-${scheduled.message_id}-${bob.toText()}`;
  const dmPush = await reserveFor(scheduledDmId);
  assert.deepEqual(dmPush?.private_preview, [{ binding: scheduled.message_id, payload: sealedPreview.payload }]);
  ok(await as(queue, pushSender).settle_native_push(dmPush.receipt, 'accepted'));
  await as(admission, governor).rotate_bob_device();
  await replica.advanceTime(31_000);
  await replica.tick(25);
  assert.deepEqual(ok(await as(chat, alice).read_my_account_dm_schedule(reopened, obsolete.message_id)).status, { Reencrypt: null });
  assert.deepEqual(ok(await as(chat, bob).read_dm_vetkeys_message(reopened, obsolete.message_id)), []);

  // The sign-in-only audience uses the new relay and accepts no trusted
  // device proof. It leaves the historical device-protected epoch readable.
  const [automatic] = ok(await as(chat, alice).plan_dm_sign_in_audience(reopened));
  assert.deepEqual(automatic.current, []);
  assert.deepEqual(automatic.recipients.map(row => row.account), automatic.recipients.map(row => row.principal.toText()));
  assert.ok(automatic.recipients.every(row => row.generation === 1n));
  const automaticVerification = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, alice).get_dm_sign_in_public_key())));
  const signInInput = principal => encoder.encode(principal.toText() + '\u001f1');
  const rawWrap = new Uint8Array(64).fill(7);
  const automaticWraps = automatic.recipients.map(recipient => ({
    recipient, ciphertext: IbeCiphertext.encrypt(automaticVerification, IbeIdentity.fromBytes(signInInput(recipient.principal)),
      rawWrap, IbeSeed.random()).serialize(),
  }));
  denied(await as(chat, alice).publish_dm_sign_in_audience(reopened, automatic.previous, signed));
  ok(await as(chat, alice).publish_dm_sign_in_audience(reopened, automatic.previous, automaticWraps));
  const autoWire = encodeEpoch(1n);
  autoWire.set(encoder.encode('IG DMEv2'));
  const autoMessage = { version: 4n, message_id: 'sign-in-only', ciphertext: autoWire };
  denied(await as(chat, alice).send_dm_vetkeys(reopened, { ...autoMessage, ciphertext: encodeEpoch(1n) }));
  ok(await as(chat, alice).send_dm_vetkeys(reopened, autoMessage));
  ok(await as(chat, bob).set_dm_vetkeys_reaction(reopened, autoMessage.message_id, 1n, autoWire));
  const nextDevice = TransportSecretKey.random();
  const bobSignedKey = EncryptedVetKey.deserialize(Uint8Array.from(ok(await as(pii, bob).get_dm_sign_in_vetkey(nextDevice.publicKeyBytes()))));
  assert.throws(() => bobSignedKey.decryptAndVerify(nextDevice, automaticVerification, signInInput(alice)));
  const bobKeyOnNewDevice = bobSignedKey.decryptAndVerify(nextDevice, automaticVerification, signInInput(bob));
  assert.equal(ok(await as(chat, bob).read_dm_vetkeys_message(reopened, autoMessage.message_id))[0].envelope.version, 4n);
  const bobAutomaticWrap = ok(await as(chat, bob).read_dm_sign_in_audience(reopened, 1n, [autoMessage.message_id]));
  assert.deepEqual(IbeCiphertext.deserialize(Uint8Array.from(bobAutomaticWrap.ciphertext)).decrypt(bobKeyOnNewDevice), rawWrap);
  denied(await as(chat, bob).read_dm_sign_in_audience(reopened, 1n, [accountMessage.message_id]));
  denied(await as(chat, bob).read_dm_account_audience(reopened, 1n, [autoMessage.message_id]));
  for (const forbidden of [outsider, admin, governor, Principal.anonymous()]) {
    denied(await as(chat, forbidden).plan_dm_sign_in_audience(reopened));
    denied(await as(chat, forbidden).read_dm_sign_in_audience(reopened, 1n, [autoMessage.message_id]));
  }
  denied(await as(pii, Principal.anonymous()).get_dm_sign_in_vetkey(nextDevice.publicKeyBytes()));
  const automaticScheduled = { ...autoMessage, message_id: 'sign-in-scheduled' };
  ok(await as(chat, alice).schedule_account_dm(reopened, BigInt(await replica.getTime()) + 15_000n, automaticScheduled, []));
  await replica.advanceTime(16_000);
  await replica.tick(25);
  assert.deepEqual(ok(await as(chat, alice).read_my_account_dm_schedule(reopened, automaticScheduled.message_id)).status, { Sent: null });

  await as(admission, governor).refuse(bob);
  denied(await as(pii, bob).get_dm_sign_in_vetkey(TransportSecretKey.random().publicKeyBytes()));
  denied(await as(chat, alice).read_dm_vetkeys(reopened, { latest: null }, 32n));
  denied(await as(pii, alice).get_dm_vetkey(messagingId, reopened, TransportSecretKey.random().publicKeyBytes()));
  const accountVerification = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, alice).get_account_unlock_verification_key())));
  const accountTransport = TransportSecretKey.random();
  const accountProof = { revision: 1n, generation: 1n, counter: 1n, expires_at: 2n, device: new Uint8Array(32), signature: new Uint8Array(64) };
  for (const refused of [Principal.anonymous(), outsider, governor, admin]) {
    denied(await as(pii, refused).get_account_unlock_vetkey(accountTransport.publicKeyBytes(), accountProof));
  }
  const accountReply = ok(await as(pii, alice).get_account_unlock_vetkey(accountTransport.publicKeyBytes(), accountProof));
  denied(await as(pii, alice).get_account_unlock_vetkey(accountTransport.publicKeyBytes(), accountProof));
  const accountInput = encoder.encode('fixture-account\u001f1');
  assert.equal(accountReply.account_id, 'fixture-account');
  const encryptedAccountKey = EncryptedVetKey.deserialize(Uint8Array.from(accountReply.encrypted_key));
  assert.throws(() => encryptedAccountKey.decryptAndVerify(accountTransport, accountVerification, encoder.encode('fixture-account\u001f2')));
  const accountKey = encryptedAccountKey.decryptAndVerify(accountTransport, accountVerification, accountInput);
  const wrapped = IbeCiphertext.encrypt(accountVerification, IbeIdentity.fromBytes(accountInput), encoder.encode('synthetic content key'), IbeSeed.random());
  assert.equal(decoder.decode(wrapped.decrypt(accountKey)), 'synthetic content key');
  await as(admission, governor).refuse_account_release();
  denied(await as(pii, alice).get_account_unlock_vetkey(TransportSecretKey.random().publicKeyBytes(), { ...accountProof, counter: 2n }));
  const [measured] = ok(await as(pii, governor).read_vetkeys_cost_pilot(today, 1n)).daily;
  for (const kind of ["club", "unresolved"]) {
    const count = measured.counts.find(row => kind in row.attribution && "direct_message" in row.feature);
    const expected = kind === 'unresolved' ? 3n : 2n;
    assert.deepEqual(count, { attribution: { [kind]: null }, feature: { direct_message: null }, submitted: expected, confirmed: expected });
  }
  assert.equal(measured.counts.filter(row => !("thread" in row.feature)).length, 3, "Only paid participant and approved device calls reached the DM meter");
  assert.deepEqual(measured.counts.find(row => "account_unlock" in row.feature), {
    attribution: { club: null }, feature: { account_unlock: null }, submitted: 2n, confirmed: 2n,
  });
  ok(await as(pii, governor).set_club_domain_canister(identityId));
  const recoveryPublic = DerivedPublicKey.deserialize(Uint8Array.from(ok(await as(pii, alice).get_dev_pii_recovery_public_key())));
  assert.notDeepEqual(recoveryPublic.publicKeyBytes(), Uint8Array.from(ok(await as(pii, alice).get_dm_sign_in_public_key())));
  const recoveryKey = async subject => {
    const transport = TransportSecretKey.random();
    const bytes = ok(await as(pii, subject).get_dev_pii_recovery_vetkey(transport.publicKeyBytes()));
    return EncryptedVetKey.deserialize(Uint8Array.from(bytes))
      .decryptAndVerify(transport, recoveryPublic, encoder.encode(subject.toText() + "\u001f1"));
  };
  denied(await as(pii, Principal.anonymous()).get_dev_pii_recovery_vetkey(TransportSecretKey.random().publicKeyBytes()));
  denied(await as(pii, bob).get_dev_pii_recovery_vetkey(TransportSecretKey.random().publicKeyBytes()));
  const aliceRecovery = await (await recoveryKey(alice)).asDerivedKeyMaterial();
  const photoScope = { club_photo: "recovery-fixture" };
  assert.deepEqual(ok(await as(pii, alice).read_dev_pii_recovery_wrap(photoScope, [])), []);
  const photoTransport = TransportSecretKey.random();
  const photoPublic = DerivedPublicKey.deserialize(Uint8Array.from(await as(pii, alice).pii_vetkey_verification_key()));
  const encryptedPhotoKey = ok(await as(pii, alice).get_club_media_vetkey(photoScope.club_photo, photoTransport.publicKeyBytes()));
  const photoInput = encoder.encode("clubmedia:recovery-fixture\u001fblob");
  const photoKey = EncryptedVetKey.deserialize(Uint8Array.from(encryptedPhotoKey)).decryptAndVerify(photoTransport, photoPublic, photoInput);
  const wrapDomain = 'ignite-opencloud-dev-pii-recovery-wrap-v1';
  const photoWrapScope = JSON.stringify(['https://fixture.invalid', piiId.toText(), piiId.toText(), alice.toText(), Array.from(photoInput)]);
  const photoWrap = await aliceRecovery.encryptMessage(photoKey.serialize(), wrapDomain, photoWrapScope);
  assert.equal(photoWrap.length, 84);
  ok(await as(pii, alice).save_dev_pii_recovery_wrap(photoScope, [], photoWrap));
  denied(await as(pii, alice).save_dev_pii_recovery_wrap(photoScope, [{ ids: [], profile_revision: 0n }], photoWrap));
  for (const nonMember of [outsider, admin, governor]) {
    assert.deepEqual(ok(await as(pii, nonMember).read_dev_pii_recovery_wrap(photoScope, [])), []);
    denied(await as(pii, nonMember).save_dev_pii_recovery_wrap(photoScope, [], photoWrap));
  }
  const [storedWrap] = ok(await as(pii, alice).read_dev_pii_recovery_wrap(photoScope, []));
  const recoveredOnSecondDevice = await (await recoveryKey(alice)).asDerivedKeyMaterial();
  assert.deepEqual(await recoveredOnSecondDevice.decryptMessage(Uint8Array.from(storedWrap), wrapDomain, photoWrapScope), photoKey.serialize());
  const differentAccount = await (await recoveryKey(outsider)).asDerivedKeyMaterial();
  await assert.rejects(differentAccount.decryptMessage(Uint8Array.from(storedWrap), wrapDomain, photoWrapScope));
  const beforeReads = ok(await as(pii, governor).read_vetkeys_cost_pilot(today, 1n)).daily;
  assert.deepEqual(ok(await as(pii, alice).read_dev_pii_recovery_wrap(photoScope, [])), [storedWrap]);
  assert.deepEqual(ok(await as(pii, governor).read_vetkeys_cost_pilot(today, 1n)).daily, beforeReads);

  const historicalEpoch = 1n;
  assert.equal(ok(await as(chat, alice).read_thread_encryption_epoch(teamThread)), 2n);
  const historicalThreadKey = await threadKey(alice, teamThread, historicalEpoch);
  const [historicalMessage] = ok(await as(chat, alice).read_account_list_latest_messages_page(teamThread, [], 1)).messages;
  const [historyTag, historyGeneration, historyCiphertext] = historicalMessage.body.split(':');
  assert.equal(historyTag, 'ignite-thread-v1');
  assert.equal(BigInt(historyGeneration), historicalEpoch);
  const threadDomain = 'ignite-opencloud-dev-thread-key-copy-v1';
  const historicalInput = threadInput(teamThread, historicalEpoch);
  const threadScope = JSON.stringify(['https://fixture.invalid', piiId.toText(), alice.toText(), decoder.decode(historicalInput)]);
  const threadWrap = await aliceRecovery.encryptMessage(historicalThreadKey.serialize(), threadDomain, threadScope);
  assert.equal(threadWrap.length, 84);
  const beforeThreadCopies = ok(await as(pii, governor).read_vetkeys_cost_pilot(today, 1n)).daily;
  ok(await as(pii, alice).save_thread_key_copy(messagingId, teamThread, historicalEpoch, threadWrap));
  const [storedThread] = ok(await as(pii, alice).read_thread_key_copy(messagingId, teamThread, historicalEpoch));
  const recoveredThreadKey = await recoveredOnSecondDevice.decryptMessage(Uint8Array.from(storedThread), threadDomain, threadScope);
  assert.ok(verifyBlsSignature(threadPublic, historicalInput, recoveredThreadKey));
  const openedHistory = IbeCiphertext.deserialize(Buffer.from(historyCiphertext, 'base64url')).decrypt(VetKey.deserialize(recoveredThreadKey));
  assert.deepEqual(JSON.parse(decoder.decode(openedHistory)), [teamThread, alice.toText(), `encrypted-${teamThread}`, null, 'synthetic encrypted chat']);
  await assert.rejects(differentAccount.decryptMessage(Uint8Array.from(storedThread), threadDomain, threadScope));
  denied(await as(pii, bob).read_thread_key_copy(messagingId, teamThread, historicalEpoch));
  assert.deepEqual(ok(await as(pii, governor).read_vetkeys_cost_pilot(today, 1n)).daily, beforeThreadCopies);
  console.log('PASS: retained historical thread encrypted under the account recovery key, with no derivation for copy reads and writes');

  const ownNameScope = { own_display_name: null };
  const nameInput = encoder.encode(alice.toText() + "\u001fdisplay_name");
  const nameCiphertext = IbeCiphertext.encrypt(photoPublic, IbeIdentity.fromBytes(nameInput), encoder.encode('Fixture name'), IbeSeed.random());
  ok(await as(pii, alice).register_pii(alice.toText(), 'display_name', nameCiphertext.serialize(), alice));
  const nameTransport = TransportSecretKey.random();
  const [[encryptedNameKey]] = ok(await as(pii, alice).get_encrypted_pii_vetkeys_batch([alice.toText()], 'display_name', nameTransport.publicKeyBytes()));
  const nameKey = EncryptedVetKey.deserialize(Uint8Array.from(encryptedNameKey)).decryptAndVerify(nameTransport, photoPublic, nameInput);
  const nameWrapScope = JSON.stringify(['https://fixture.invalid', piiId.toText(), piiId.toText(), alice.toText(), Array.from(nameInput)]);
  const nameWrap = await aliceRecovery.encryptMessage(nameKey.serialize(), wrapDomain, nameWrapScope);
  ok(await as(pii, alice).save_dev_pii_recovery_wrap(ownNameScope, [], nameWrap));
  const [storedName] = ok(await as(pii, alice).read_dev_pii_recovery_wrap(ownNameScope, []));
  assert.deepEqual(await recoveredOnSecondDevice.decryptMessage(Uint8Array.from(storedName), wrapDomain, nameWrapScope), nameKey.serialize());
  await assert.rejects(recoveredOnSecondDevice.decryptMessage(Uint8Array.from(storedWrap), wrapDomain, nameWrapScope));
  assert.deepEqual(ok(await as(pii, governor).read_dev_pii_recovery_wrap(ownNameScope, [])), []);
  await as(admission, governor).remove_photo_membership();
  denied(await as(pii, alice).read_dev_pii_recovery_wrap(photoScope, []));
  denied(await as(pii, alice).save_dev_pii_recovery_wrap(photoScope, [], photoWrap));
  console.log("PASS: disposable canister DM vetKeys, encrypted replies and reactions, fresh-session inboxes, recipient-only alerts, delete and recreate, stale linked audience, and removal denial");
}

async function exerciseNativeRosterBurst({ club, chat, queue, events, canisters, replica, threadKey, sealThread }) {
  const teamCount = 8;
  const playersPerTeam = 15;
  const privateBody = 'Synthetic encrypted roster message';
  const fields = Object.fromEntries([
    'division', 'gender', 'age_group', 'description', 'logo_url', 'team_type', 'deleted_at_ms',
    'shell_claim_token', 'shell_claimed_at_ms', 'shell_claimed_by', 'shell_contact_email', 'shell_contact_name',
    'shell_invited_by', 'playhq_team_id', 'playhq_competition_id', 'folder_id',
  ].map(key => [key, []]));
  const teams = [];
  for (let team = 0; team < teamCount; team++) {
    const clubId = `burst-club-${team}`;
    const teamId = `burst-team-${team}`;
    ok(await as(club, governor).create_club(clubId, clubId, clubId, [], []));
    ok(await club.save_team({ ...fields, id: teamId, name: teamId, club_id: clubId, is_active: true,
      archived: false, is_shell: false, playhq_auto_create_events: false }));
    const players = Array.from({ length: playersPerTeam }, (_, index) => {
      const principal = person(20 + team * playersPerTeam + index);
      return { principal, platform: index % 2 === 0 ? 'android' : 'ios', token: `fixture-device-${team}-${index}` };
    });
    const roster = [alice, ...players.map(player => player.principal)];
    assert.equal(ok(await club.bulk_add_team_members(clubId, teamId, 'player', roster)), BigInt(roster.length));
    if (events) ok(await club.add_role_grant(alice, clubId, 'coach', [teamId]));
    const { id } = ok(await as(chat, governor).ensure_conversation(clubId, [teamId], roster));
    for (const player of players) {
      ok(await as(queue, player.principal).register_device_token(player.platform, player.token, [], []));
    }
    const epoch = ok(await as(chat, alice).read_thread_encryption_epoch(id));
    teams.push({ clubId, teamId, id, epoch, players });
  }
  if (events) {
    // Activate event delivery after fixture setup so roster grants do not
    // add their own role-assigned pushes to the measured burst.
    await replica.tick(8);
    ok(await as(club, governor).set_notification_queue_canister(canisters.queue));
  }

  const expected = new Map();
  const revoked = new Map();
  const optedOut = new Map();
  function expectNotice(noticeId, player, scope, kind, target = scope) {
    const entry = { ...player, scope, kind, target };
    if (player === teams[0].players[0]) revoked.set(noticeId, entry);
    else if (events && player === teams[0].players[1] && kind !== 'message_chat') optedOut.set(noticeId, entry);
    else expected.set(noticeId, entry);
  }
  const resourceStart = await readLocalBurstResources(replica, canisters);
  for (let message = 0; message < 2; message++) {
    const wave = await Promise.all(teams.map(async ({ id, epoch }, index) => {
      const key = `burst-${index}-${message}`;
      const encrypted = sealThread(id, epoch, key, privateBody);
      const send = () => as(chat, alice).send_thread_message(id, encrypted.wire, key, [], [], []);
      const receipt = ok(await send());
      if (message === 0) assert.equal(ok(await send()).id, receipt.id, 'A message retry must retain its ID');
      return { receipt, encrypted };
    }));
    for (const [index, { receipt, encrypted }] of wave.entries()) {
      const { id, epoch, players } = teams[index];
      for (const player of players) {
        expectNotice(`chat-${receipt.id}-${player.principal.toText()}`, player, id, 'message_chat');
      }
      if (index === 0 && message === 0) {
        const reader = players[1].principal;
        const page = ok(await as(chat, reader).read_account_list_latest_messages_page(id, [], 1));
        assert.equal(page.messages[0].body, encrypted.wire);
        assert.deepEqual(encrypted.ciphertext.decrypt(await threadKey(reader, id, epoch)), encrypted.clear);
      }
    }
  }
  if (events) {
    const kickoff = BigInt(await replica.getTime()) + 172_800_000n;
    const eventInput = ['Fixture kickoff', 'Synthetic announcement', 'game', [], [], [], [], kickoff,
      kickoff + 3_600_000n, ['players_only'], false, [], []];
    as(events, alice);
    const eventRows = await Promise.all(teams.map(({ clubId, teamId }) =>
      events.create_event(clubId, [teamId], ...eventInput).then(ok)));
    for (const [index, event] of eventRows.entries()) {
      const { clubId, players } = teams[index];
      const updateInput = [...eventInput];
      updateInput[0] = 'Fixture kickoff updated';
      const updated = ok(await as(events, alice).update_event(event.id, ...updateInput));
      assert.equal(ok(await events.notify_event_audience(event.id, 'event_updated')), players.length);
      assert.equal(ok(await events.notify_event_audience(event.id, 'event_updated')), 0);
      for (const player of players) {
        const who = player.principal.toText();
        expectNotice(`event_invite-${event.id}-invite-${who}`, player, clubId, 'event_invite', event.id);
        expectNotice(`event_updated-${event.id}-${updated.revision}-${who}`, player, clubId, 'event_updated', event.id);
      }
    }
  }
  await replica.tick(20);
  const removed = teams[0].players[0].principal;
  for (const [id, { principal }] of [...revoked, ...optedOut]) {
    assert.equal((await as(queue, principal).get_notification(id)).length, 1);
  }
  if (events) {
    const player = teams[0].players[1].principal;
    const preferences = await as(queue, player).read_account_get_preferences(player.toText());
    ok(await queue.upsert_preferences(player.toText(), { ...preferences, events_enabled: false }));
  }
  ok(await as(club, governor).remove_member(teams[0].clubId, removed));
  denied(await as(chat, removed).read_thread_encryption_epoch(teams[0].id));

  await acknowledgeFixtureWakes(replica);
  const continuationQueue = continuationBurst ? replica.createActor(({ IDL: I }) => I.Service({
    request_native_push_continuation: I.Func([], [I.Variant({ Ok: I.Null, Err: I.Text })], []),
  }), canisters.queue) : undefined;
  if (continuationQueue) denied(await as(continuationQueue, outsider).request_native_push_continuation());
  const resourceBeforeDrain = await readLocalBurstResources(replica, canisters);
  const started = performance.now();
  const totals = { android: 0, ios: 0 };
  const kinds = {};
  let removalAlertSeen = false;
  const intended = expected.size;
  const senderRoot = '../../supabase/functions/icp-dev-push-sender/';
  const [{ createNativeQueueAuthority }, { deliverReservedNativePush }, { drainNativePush, runNativePushQueues }] = await Promise.all([
    import(`${senderRoot}authority.ts`), import(`${senderRoot}delivery.ts`), import(`${senderRoot}drain.ts`),
  ]);
  const rawQueue = as(queue, pushSender);
  const authority = createNativeQueueAuthority({
    async reserve_native_push() {
      const reply = await rawQueue.reserve_native_push();
      if ('Err' in reply) return reply;
      return { Ok: reply.Ok.map(row => ({ ...row, body: row.body ? [row.body] : [] })) };
    },
    settle_native_push: (receipt, outcome) => rawQueue.settle_native_push(receipt, outcome),
  });

  let providerAssertion;
  async function acceptLocally(device, payload) {
    try {
      checkPayload(device, payload);
      return { ok: true, status: 200, body: {} };
    } catch (error) {
      providerAssertion = error;
      throw error;
    }
  }
  function checkPayload(device, payload) {
    const id = payload.data.notification_id;
    const kind = payload.data.kind;
    const route = new URL(payload.data.url, 'https://native-push.fixture.invalid');
    assert.ok(!revoked.has(id), 'Removed player must not receive any queued private club alerts');
    assert.ok(!optedOut.has(id), 'A changed notification preference must apply at reservation');
    if (events && kind === 'membership_removed') {
      assert.equal(removalAlertSeen, false, 'Only one access-removal receipt is expected');
      assert.equal(device.user, removed.toText());
      assert.equal(route.pathname, '/roles');
      removalAlertSeen = true;
      return;
    }
    const player = expected.get(id);
    assert.ok(player, `Unexpected or duplicate notice ${id}`);
    assert.deepEqual([device.user, device.token, device.platform, kind],
      [player.principal.toText(), player.token, player.platform, player.kind]);
    if (kind === 'message_chat') {
      assert.equal(route.pathname, '/messages');
      assert.equal(route.searchParams.get('conversation'), player.scope);
    } else {
      assert.equal(route.pathname, `/events/${encodeURIComponent(player.target)}`);
    }
    assert.ok(!payload.notification.body.includes(privateBody), 'Native reservation must omit plaintext');
    expected.delete(id);
    totals[device.platform]++;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }

  const workerRuns = [];
  const simulatedBackupWaitSeconds = [];
  let immediateContinuations = 0;
  let fixtureWorkerClock = 0;
  async function runBatch() {
    const report = await deliverReservedNativePush(authority, acceptLocally);
    if (providerAssertion) throw providerAssertion;
    assert.equal(report.held + report.inactive + report.retry + report.stopped, 0);
    return report;
  }
  for (let wake = 0; wake < 10; wake++) {
    if (continuationQueue) {
      let released = false;
      let failure;
      await runNativePushQueues([{
        async runBatch() {
          // Force repeatable budget boundaries independently of host speed.
          fixtureWorkerClock += 1_000;
          return runBatch();
        },
        async requestContinuation() {
          assert.ok(released, 'Continuation must run after the sender releases its lock');
          await acknowledgeFixtureWakes(replica);
          ok(await as(continuationQueue, pushSender).request_native_push_continuation());
          assert.ok(await acknowledgeFixtureWakes(replica) > 0, 'The queue must wake the worker without advancing the clock');
          immediateContinuations++;
        },
        onDrain: report => workerRuns.push({ ...report, remaining: expected.size }),
        onError: (_phase, error) => { failure = error; },
      }], () => false, () => { released = true; }, () => fixtureWorkerClock);
      if (failure) throw failure;
    } else {
      const result = await drainNativePush(runBatch, () => false);
      workerRuns.push({ ...result, remaining: expected.size });
    }
    const result = workerRuns.at(-1);
    if (result.complete && expected.size === 0) break;
    if (expected.size > 0 && !continuationBurst) {
      await acknowledgeFixtureWakes(replica);
      let timerWake = false;
      // The backup timer scans 200 queue rows per pass. It can pass a
      // delivered prefix before reaching the remaining pending notices.
      for (let scan = 1; scan <= 4; scan++) {
        await replica.advanceTime(60_000);
        if (await acknowledgeFixtureWakes(replica) > 0) {
          simulatedBackupWaitSeconds.push(60 * scan);
          timerWake = true;
          break;
        }
      }
      assert.ok(timerWake, 'Pending alerts must trigger another wake through the backup timer');
    }
  }
  if (continuationBurst) assert.ok(immediateContinuations > 0);
  assert.equal(removalAlertSeen, Boolean(events));
  assert.equal(expected.size, 0, 'All retained recipients must receive their expected reservations');
  assert.deepEqual(ok(await as(queue, pushSender).reserve_native_push()), []);
  const localDrainMs = Math.round(performance.now() - started);
  const resourcesAfter = await readLocalBurstResources(replica, canisters);
  const resources = Object.fromEntries(Object.keys(canisters).map(name => [name, {
    stagingCycles: resourceStart[name].cycles - resourceBeforeDrain[name].cycles,
    drainCycles: resourceBeforeDrain[name].cycles - resourcesAfter[name].cycles,
    memoryBytesAfter: resourcesAfter[name].memorySize,
  }]));
  console.log(JSON.stringify({ scenario: continuationBurst ? 'native-continuation-burst' : events ? 'native-mixed-burst' : 'native-roster-burst',
    teams: teamCount, players: teamCount * playersPerTeam,
    simultaneousTeamSendsPerWave: teamCount, encryptedMessages: teamCount * 2, settled: intended, withheldAfterRemoval: revoked.size,
    withheldAfterOptOut: optedOut.size, removalAlertSeen, platforms: totals, kinds, localDrainMs, workerRuns,
    immediateContinuations, simulatedBackupWaitSeconds, resources },
  (_, value) => typeof value === 'bigint' ? value.toString() : value));
}

async function acknowledgeFixtureWakes(replica) {
  let acknowledged = 0;
  for (let round = 0; round < 6; round++) {
    await replica.tick(5);
    const requests = (await replica.getPendingHttpsOutcalls()).filter(request => request.url === fixtureWakeUrl);
    if (!requests.length) return acknowledged;
    for (const request of requests) {
      assert.equal(request.httpMethod, 'POST');
      assert.equal(request.body.length, 0, 'Wake must be content-free');
      await replica.mockPendingHttpsOutcall({ requestId: request.requestId, subnetId: request.subnetId,
        response: { type: 'success', body: new Uint8Array(), statusCode: 202, headers: [] } });
    }
    acknowledged += requests.length;
  }
  throw Error('Fixture wake requests did not quiesce');
}

async function readLocalBurstResources(replica, canisters) {
  return Object.fromEntries(await Promise.all(Object.entries(canisters).map(async ([name, canisterId]) => {
    const { cycles, memorySize } = await replica.canisterStatus({ canisterId, sender: governor });
    return [name, { cycles, memorySize }];
  })));
}

try {
  await run();
} catch (error) {
  primaryError = error;
} finally {
  await finishRemovalLocalTest({
    pic: replica, server, primaryError, report: {},
    writeReport: () => rmSync(work, { recursive: true, force: true }),
  });
}
