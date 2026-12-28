import VetKeysDmScope "VetKeysDmScope";
import ThreadVetKeys "../../shared/ThreadVetKeys";
import VetKeysCostMeter "VetKeysCostMeter";
import PiiRecoveryWraps "PiiRecoveryWraps";
import DevDmAuthorities "../../shared/DevDmAuthorities";
import OpenCloudDmAuthorities "../../shared/OpenCloudDmAuthorities";
import PrivateNameWriterWindow "../../shared/PrivateNameWriterWindow";
import PrivateNameWriterEndpoints "../../shared/PrivateNameWriterEndpoints";
import AccountAdmission "../../shared/AccountAdmission";
import AccountProtection "../../shared/AccountProtection";
import AccountProtectionEndpoints "../../shared/AccountProtectionEndpoints";
import OpeningConfiguration "../../shared/OpeningConfiguration";
import RemovalReceiver "../../shared/RemovalReceiver";
import PrivateNameReleaseFence "../../shared/PrivateNameReleaseFence";
import PrivateNameCleanup "../../shared/PrivateNameCleanup";
import AppAdminNames "AppAdminNames";
import Error "mo:core/Error";
import PrimMem "mo:⛔";
/// PII Access Control Canister
/// Mediates access to personally identifiable information (PII) with
/// field-level access policies and an audit trail.
///
/// Encryption construction (vetKeys / IBE):
/// - The canister holds NO key material. Values are encrypted client-side
///   with identity-based encryption (IBE) under the subnet's vetKD master
///   key: the writer derives this canister's IBE public key offline (master
///   public key -> canister key -> context subkey) and encrypts to the
///   identity `pii_id ++ "\u{1F}" ++ field_id` — no canister call needed to
///   write, so first registration of a record needs no key ceremony.
/// - Readers call `get_encrypted_pii_vetkeys_batch`, which enforces the
///   exact same authorization as the old decrypt path (governor, domain
///   owner, granted readers, verified guardians, club-scoped read grants
///   verified live via club_domain) and only then relays the vetKey for the
///   record's identity, encrypted under the caller's one-time transport key.
///   The subnet never sees the raw key; the canister only relays the
///   still-encrypted key and never sees plaintext.
/// - The frontend (@icp-sdk/vetkeys) does all cryptography: transport keys,
///   decryptAndVerify, IBE encrypt/decrypt. The Motoko vetKeys library
///   deliberately exposes only the management-canister relay.
/// - VETKD_KEY_NAME selects the subnet key ("test_key_1" local, "key_1"
///   production). It is captured at first install and immutable for the life
///   of the derived keys — the deploy script MUST set it before first use.
/// - `vetkd_derive_key` costs cycles per derivation; readers cache derived
///   vetKeys client-side per session, so each (pii_id, field_id) costs one
///   derivation per reader session.

import Cycles "mo:core/Cycles";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Int "mo:core/Int";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Nat64 "mo:core/Nat64";
import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Principal "mo:core/Principal";
import Runtime "mo:core/Runtime";
import Text "mo:core/Text";
import Time "mo:core/Time";
import ManagementCanister "mo:ic-vetkeys/ManagementCanister";
import EngineVetKd "EngineVetKd";

persistent actor class Main(governorInit : Principal) = this {
  // Opt-in local rehearsal only; production deploy scripts must never set these.
  // Candidate protection modes; rollout tooling never enables these flags.
  transient let accountRehearsalEnabled = Runtime.envVar<system>("IGNITE_ACCOUNT_GROUP_LOCAL_REHEARSAL") == ?"1";
  transient let accountProtectionMode = AccountProtection.mode(accountRehearsalEnabled,
    Runtime.envVar<system>("IGNITE_ACCOUNT_ADMISSION_RELEASE") == ?"1",
    Runtime.envVar<system>("IGNITE_ACCOUNT_REMOVAL_RELEASE") == ?"1");
  // Effective protection, not the local rehearsal flag, governs every guarded path.
  transient let accountAdmissionEnabled = AccountProtection.admissionRequired(accountProtectionMode);
  transient let accountAdmissionAuthority = switch (Runtime.envVar<system>("IGNITE_ACCOUNT_SERVICE_IDENTITY")) {
    case (?id) ?Principal.fromText(id); case null null
  };
  include AccountProtectionEndpoints(accountProtectionMode, accountAdmissionAuthority, Principal.fromActor(this));
  var removal_intents : Map.Map<Text, RemovalReceiver.Request>;
  var removal_subjects : Map.Map<Principal, Text>;
  var removal_active : Map.Map<Principal, Nat>;
  transient let removalReceiver = RemovalReceiver.Gate(AccountProtection.removalEnabled(accountProtectionMode), accountAdmissionAuthority, removal_intents, removal_subjects, removal_active);
  transient let accountAdmission = AccountAdmission.Gate(AccountProtection.admissionRequired(accountProtectionMode), accountAdmissionAuthority);
  var private_name_writer_intents : Map.Map<Text, PrivateNameWriterWindow.Intent>;
  transient let privateNameWriterGate = PrivateNameWriterWindow.Gate(Runtime.envVar<system>("IGNITE_PRIVATE_NAME_WRITER_REHEARSAL") == ?"1", accountAdmissionAuthority, private_name_writer_intents, 4096);
  include PrivateNameWriterEndpoints(privateNameWriterGate, Principal.fromActor(this));

  func admitAccount(subject : Principal) : async () {
    if (not AccountProtection.valid(accountProtectionMode)) throw Error.reject("Conflicting account protection configuration");
    if (removalReceiver.denied(subject)) throw Error.reject("Account removal fenced");
    let eligible = await accountAdmission.eligible(subject);
    if (removalReceiver.denied(subject) or not eligible) throw Error.reject("Account admission denied or unavailable");
  };
  func denyLegacyAccountQuery() {
    if (AccountProtection.admissionRequired(accountProtectionMode) or removalReceiver.protectedReadsRequired()) Runtime.trap("Use protected consensus account read");
  };

  /// Public: remaining cycles (shown in admin settings).
  public query func cycles_balance() : async Nat { Cycles.balance() };
  public shared ({ caller }) func read_group_opening_configuration() : async [(Text, Text)] {
    if (not isGovernor(caller)) Runtime.trap("Governor required");
    [("club_domain", OpeningConfiguration.optional(club_domain_canister)),
     ("competition_domain", OpeningConfiguration.optional(competition_domain_canister))]
  };
  // Live memory reading for the admin health page (public, like cycles_balance).
  public query func memory_stats() : async { heap_bytes : Nat; memory_bytes : Nat; stable_bytes : Nat } {
    {
      heap_bytes = PrimMem.rts_heap_size();
      memory_bytes = PrimMem.rts_memory_size();
      stable_bytes = PrimMem.nat64ToNat(PrimMem.stableMemorySize()) * 65536;
    }
  };


  // ==================== Types ====================
  // Own-name saving does not release club audiences, conversion or cleanup.
  transient let secureAdultNameSave = Runtime.envVar<system>("IGNITE_SECURE_ADULT_NAME_SAVE_RELEASE") == ?"1";
  transient let secureAdultNameIdentity = Runtime.envVar<system>("IGNITE_SECURE_ADULT_NAME_IDENTITY");
  public shared ({ caller }) func verify_secure_profile_name(subject : Principal) : async { #Ok : Bool; #Err : Text } {
    if (not secureAdultNameSave or caller.isAnonymous() or subject.isAnonymous()) return #Err("Secure own-name verification is not released");
    switch (secureAdultNameIdentity) {
      case null return #Err("Secure name identity is not configured");
      case (?id) { if (caller.toText() != id) return #Err("Configured identity required") }
    };
    switch (pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name")) {
      case null #Ok(false);
      case (?r) #Ok(r.domain_owner == subject and r.master_key_id == vetkeySchemeId() and r.ciphertext.size() > 0 and r.ciphertext.size() <= 4096)
    }
  };

  public type EncryptedPii = {
    pii_id : Text;
    field_id : Text;
    ciphertext : [Nat8];
    nonce : [Nat8];
    master_key_id : Text;
  };
  public type AppAdminNameKey = { generation : Nat; encrypted_key : Blob };
  public type AppAdminNamePreparation = { generation : Nat; copy : ?EncryptedPii };

  public type AuditRecord = {
    timestamp : Nat64;
    requesting_principal : Principal;
    pii_id : Text;
    field_id : Text;
    operation : Text;
    allowed : Bool;
    purpose : Text;
  };

  public type PiiDeleteResult = {
    shredded_at : Nat64;
    key_destroyed : Bool;
  };

  public type AuditFilter = {
    opt_principal : ?Principal;
    opt_field_id : ?Text;
    opt_pii_id : ?Text;
    opt_from_ts : ?Nat64;
    opt_to_ts : ?Nat64;
  };

  public type PiiRecord = {
    pii_id : Text;
    field_id : Text;
    ciphertext : [Nat8];
    nonce : [Nat8];
    master_key_id : Text;
    created_at : Nat64;
    last_accessed : Nat64;
    access_count : Nat64;
    domain_owner : Principal;
    // Principals (beyond the domain owner and governor) allowed to read this
    // record — e.g. both parents/guardians of a child. Managed via
    // grant_pii_read/revoke_pii_read by the domain owner or governor.
    readers : [Principal];
  };

  // A guardian relationship: `guardian` may read the PII of every pii_id in
  // `children`. Verified (i.e. created) only via add_guardian_relationship,
  // which requires either the governor or the guardian acting on their own
  // behalf (self-registration flow — the caller can only ever add themself
  // as the guardian, never impersonate another principal).
  public type GuardianRelationship = {
    guardian : Principal;
    children : [Text]; // pii_id set
  };

  // Display-only guardian metadata preserved from the source system during
  // migration (e.g. "parent"/"guardian", primary-contact flag). Sidecar to
  // GuardianRelationship so the stored relationship shape stays untouched;
  // never gates access — only the children set does.
  public type GuardianLabel = {
    guardian : Principal;
    rel_label : ?Text;
    is_primary : ?Bool;
  };

  // A club-scoped read grant: members of `club_id` (per club_domain) may
  // read the (pii_id, field_id) record via the decrypt methods.
  public type ClubReadGrant = {
    pii_id : Text;
    field_id : Text;
    club_id : Text;
  };

  public type CompetitionReadGrant = {
    pii_id : Text;
    field_id : Text;
    competition_id : Text;
  };

  // ==================== Constants ====================

  // vetKD domain separator (context) and the marker stored in each record's
  // legacy master_key_id field. Both are immutable once any record exists —
  // changing either makes stored ciphertext undecryptable. Kept as functions
  // (not actor-level constants) because --enhanced-migration forbids
  // initializers on actor-level declarations.
  func vetkdContext() : Blob { Text.encodeUtf8("ignite-pii-v1") };
  func vetkeySchemeId() : Text { "vetkey-ibe-v1" };

  // The vetKD key id, read from the VETKD_KEY_NAME canister environment
  // variable ("test_key_1" local, "key_1" production). The deploy script
  // MUST set it at first install and never change it afterwards — the key
  // name feeds key derivation, so changing it makes every stored record
  // undecryptable. Read per call (system capability is only available
  // inside shared methods).
  func vetkdKeyId<system>() : ManagementCanister.VetKdKeyid {
    let keyName = establishedVetkdKeyName ?? Runtime.trap("vetKD key name not established");
    { curve = #bls12_381_g2; name = keyName }
  };

  // IBE identity for a record: pii_id, unit separator, field_id. Neither id
  // may contain the separator (ids are UUIDs / "prefix:..." slugs).
  func ibeIdentity(pii_id : Text, field_id : Text) : Blob {
    Text.encodeUtf8(pii_id # "\u{1F}" # field_id)
  };
  // The shared photo identity is accessible ONLY through its membership
  // relay. Generic records must never alias it, even with separator injection.
  func reservedMediaIdentity(pii_id : Text, field_id : Text) : Bool {
    Text.startsWith(pii_id, #text "clubmedia:") or Text.startsWith(pii_id, #text "clubnames:") or Text.startsWith(pii_id, #text "appadminnames:") or Text.startsWith(field_id, #text "club_display_name:") or field_id == AppAdminNames.field() or Text.contains(pii_id, #char '\u{1F}') or Text.contains(field_id, #char '\u{1F}')
  };

  // ==================== State ====================

  // Enhanced orthogonal persistence: state is declared without initializers
  // and seeded by the migration chain in src/backend/migrations (initial
  // bootstrap 20260913_000000.mo).
  var pii_records : [PiiRecord];
  var audit_log : [AuditRecord];

  var metadata_version : Nat32;
  var governor : Principal;

  if (governor.equal(Principal.anonymous()) and not governorInit.equal(Principal.anonymous())) {
    governor := governorInit;
  };

  // Verified guardian -> child (pii_id) relationships backing can_read /
  // grant_pii_read authorization. Seeded empty, populated via
  // add_guardian_relationship.
  var guardian_relationships : [GuardianRelationship];
  // Display-only guardian metadata sidecar (migration 20261110_000000).
  var guardianLabels : [GuardianLabel];

  // Club-scoped read grants: any principal holding a role in `club_id`
  // (verified via club_domain's has_club_staff_role at read time) may read
  // the record. Lets club staff (e.g. a coach viewing an event roster) read
  // child/guest names without a per-principal grant.
  var club_read_grants : [ClubReadGrant];
  var transferFences : [Text];
  var competition_read_grants : [CompetitionReadGrant];

  // Principal of the club_domain canister used to verify club membership
  // for club-scoped read grants. Set post-deploy by the governor via
  // set_club_domain_canister; while unset, club grants never authorize.
  var club_domain_canister : ?Principal;
  var competition_domain_canister : ?Principal;
  type ClubMediaAuthority = { authority : ?Principal; revision : Nat; move_id : Text };
  var clubMediaAuthorities : Map.Map<Text, ClubMediaAuthority>;
  var mediaAuthEpoch : Nat;
  var establishedVetkdKeyName : ?Text;
  var establishedVetkdRoute : ?{ #Direct; #Proxy : Principal };
  var vetkeys_cost_pilot : ?VetKeysCostMeter.Pilot;
  var vetkeys_cost_ledger : VetKeysCostMeter.Ledger;
  var vetkeys_usage_first_day : ?Nat;
  var vetkeys_usage_ledger : VetKeysCostMeter.Ledger;
  var privateMediaAuthorities : Map.Map<Text, { competition : ?Principal; revision : Nat; move_id : Text }>;
  // A legacy upgrade captures its existing environment key, so the operator
  // must attest it matches the original deployment BEFORE that first upgrade.
  // All subsequent upgrades ignore environment changes and preserve the key.
  if (establishedVetkdKeyName == null) {
    establishedVetkdKeyName := ?(Runtime.envVar<system>("VETKD_KEY_NAME") ?? "test_key_1");
  };
  if (establishedVetkdRoute == null) {
    // Only an offline fresh-engine candidate includes this compile sentinel.
    // Ordinary mainnet upgrades cannot adopt a proxy from environment drift.
    let freshEngineBuild = false; // IGNITE_FRESH_ENGINE_BUILD
    establishedVetkdRoute := ?(if (freshEngineBuild) {
      let id = Runtime.envVar<system>("PROXY_CANISTER_ID") ?? Runtime.trap("Engine encryption proxy required");
      #Proxy(Principal.fromText(id))
    } else #Direct);
  };
  func encryptionProxy<system>() : ?Principal {
    EngineVetKd.select(establishedVetkdRoute ?? Runtime.trap("Encryption authority unset"), Runtime.envVar<system>("PROXY_CANISTER_ID"))
  };
  func encryptionPublicKey<system>(canister : ?Principal, context : Blob, key : ManagementCanister.VetKdKeyid) : async Blob {
    switch (encryptionProxy<system>()) {
      case null await ManagementCanister.vetKdPublicKey(canister, context, key);
      case (?p) await EngineVetKd.publicKey(p, context, key)
    }
  };
  func utcDay() : Nat = Int.abs(Time.now()) / 86_400_000_000_000;

  func isDevCostPilotAuthority() : Bool {
    accountAdmissionEnabled and DevDmAuthorities.messagingFor(Principal.fromActor(this)) != null and
      accountAdmissionAuthority == ?DevDmAuthorities.identity()
  };

  func isVetKeysUsageAuthority() : Bool {
    isDevCostPilotAuthority() or (
      accountAdmissionEnabled and OpenCloudDmAuthorities.isProdPii(Principal.fromActor(this)) and
      accountAdmissionAuthority == ?OpenCloudDmAuthorities.prodIdentity()
    )
  };

  /// Opt in on each pinned shard before the first fully measured UTC day.
  public shared ({ caller }) func enable_vetkeys_usage(first_day : Nat) : async { #Ok; #Err : Text } {
    if (not isGovernor(caller) or not isVetKeysUsageAuthority()) return #Err("OpenCloud PII governor required");
    switch (vetkeys_usage_first_day) {
      case (?configured) {
        if (configured == first_day) return #Ok;
        return #Err("Meter start day is already set");
      };
      case null {};
    };
    let today = utcDay();
    if (first_day <= today or first_day > today + 7) return #Err("Start day must be in the next seven UTC days");
    vetkeys_usage_first_day := ?first_day;
    #Ok
  };

  public shared ({ caller }) func read_vetkeys_usage(first_day : Nat, days : Nat) : async {
    #Ok : { daily : [VetKeysCostMeter.Day] }; #Err : Text
  } {
    if (not isGovernor(caller) or not isVetKeysUsageAuthority()) return #Err("OpenCloud PII governor required");
    let ?configured = vetkeys_usage_first_day else return #Err("Usage meter is disabled");
    if (not VetKeysCostMeter.canReadUsage(configured, utcDay(), first_day, days)) {
      return #Err("Range must cover complete, retained UTC days after meter activation");
    };
    #Ok({ daily = VetKeysCostMeter.range(vetkeys_usage_ledger, first_day, days) })
  };

  /// One club per measurement window, configured on both pinned DEV PII shards.
  public shared ({ caller }) func configure_vetkeys_cost_pilot(club : Text, authority : Principal, first_day : Nat) : async { #Ok; #Err : Text } {
    if (not isDevCostPilotAuthority() or not isGovernor(caller)) return #Err("DEV pilot governor required");
    if (club.size() == 0 or club.size() > 64) return #Err("Invalid club identifier");
    if (not ["him2v-zqaaa-aaac5-aadta-cai", "ed2mw-7iaaa-aaac5-aadzq-cai"].any(func id = id == authority.toText())) {
      return #Err("Exact OpenCloud DEV club authority required");
    };
    let pilot = { club; authority; first_day };
    switch (vetkeys_cost_pilot) {
      case (?existing) { if (existing == pilot) return #Ok };
      case null {};
    };
    let today = utcDay();
    if (first_day < today or first_day > today + 7) return #Err("Pilot must start within the next seven days");
    switch (vetkeys_cost_pilot) {
      case (?existing) {
        if (today < existing.first_day + VetKeysCostMeter.windowDays) return #Err("A measurement window is already configured");
      };
      case null {};
    };
    vetkeys_cost_pilot := ?pilot;
    #Ok
  };

  public shared ({ caller }) func read_vetkeys_cost_pilot(first_day : Nat, days : Nat) : async {
    #Ok : { pilot : ?VetKeysCostMeter.Pilot; daily : [VetKeysCostMeter.Day] }; #Err : Text
  } {
    if (not isDevCostPilotAuthority() or not isGovernor(caller)) return #Err("DEV pilot governor required");
    if (days == 0 or days > VetKeysCostMeter.windowDays) return #Err("Invalid measurement range");
    let ?pilot = vetkeys_cost_pilot else return #Ok({ pilot = null; daily = [] });
    if (first_day < pilot.first_day or first_day + days > pilot.first_day + VetKeysCostMeter.windowDays) {
      return #Err("Measurement range is outside the configured window");
    };
    #Ok({ pilot = ?pilot; daily = VetKeysCostMeter.range(vetkeys_cost_ledger, first_day, days) })
  };

  type PilotAttribution = { pilot : VetKeysCostMeter.Pilot; kind : VetKeysCostMeter.Attribution };

  func pilotAttribution(caller : Principal) : async* ?PilotAttribution {
    let ?pilot = vetkeys_cost_pilot else return null;
    if (not isDevCostPilotAuthority() or not VetKeysCostMeter.active(pilot, utcDay())) return null;
    let club : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(pilot.authority.toText());
    try {
      if (await (with timeout = 3) club.read_has_club_membership(caller, pilot.club)) {
        ?{ pilot; kind = #club }
      } else null
    } catch (_) { ?{ pilot; kind = #unresolved } }
  };

  func encryptionDeriveKey<system>(input : Blob, context : Blob, key : ManagementCanister.VetKdKeyid, transport : Blob,
    attribution : ?PilotAttribution, feature : VetKeysCostMeter.Feature) : async Blob {
    let proxy = encryptionProxy<system>();
    let day = utcDay();
    let measurement : ?VetKeysCostMeter.Label = switch (attribution) {
      case (?a) {
        if (vetkeys_cost_pilot == ?a.pilot and VetKeysCostMeter.active(a.pilot, day)) {
          ?{ day; attribution = a.kind; feature }
        } else null
      };
      case null null;
    };
    switch (measurement) { case (?entry) VetKeysCostMeter.record(vetkeys_cost_ledger, entry, false); case null {} };
    let usage : ?VetKeysCostMeter.Label = switch (vetkeys_usage_first_day) {
      case (?first_day) {
        if (day >= first_day and isVetKeysUsageAuthority()) ?{ day; feature; attribution = #unresolved } else null
      };
      case null null;
    };
    switch (usage) { case (?entry) VetKeysCostMeter.record(vetkeys_usage_ledger, entry, false); case null {} };
    let bytes = switch (proxy) {
      case null await ManagementCanister.vetKdDeriveKey(input, context, key, transport);
      case (?p) await EngineVetKd.derive(p, input, context, key, transport)
    };
    // A rejection, timeout, or interrupted settlement remains submitted but
    // unconfirmed. The pilot counts it conservatively until billing readback.
    switch (measurement, attribution) {
      case (?entry, ?a) {
        if (vetkeys_cost_pilot == ?a.pilot) VetKeysCostMeter.record(vetkeys_cost_ledger, entry, true);
      };
      case _ {};
    };
    switch (usage) { case (?entry) VetKeysCostMeter.record(vetkeys_usage_ledger, entry, true); case null {} };
    bytes
  };

  // ==================== Helper Functions ====================


  // ---- Club transfer fence + snapshot (governor-only operator tooling) ----
  // Inspect is advisory only; the runner re-digests the source before cutover.
  func fenceGov(caller : Principal) : Bool = isGovernor(caller);
  func isFenced(club : Text) : Bool = transferFences.any(func(c) = c == club);
  func fenceBlobHas(hay : Blob, needle : Text) : Bool {
    let h = Blob.toArray(hay); let n = Blob.toArray(Text.encodeUtf8(needle));
    if (n.size() == 0 or n.size() > h.size()) return false;
    var i = 0;
    while (i + n.size() <= h.size()) { var j = 0; while (j < n.size() and h[i + j] == n[j]) j += 1; if (j == n.size()) return true; i += 1 };
    false
  };
  system func inspect({ caller : Principal; arg : Blob }) : Bool {
    if (transferFences.size() == 0 or fenceGov(caller)) return true;
    not transferFences.any(func(c) = fenceBlobHas(arg, c))
  };
  public shared ({ caller }) func set_transfer_fence(club : Text, fenced : Bool) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not fenceGov(caller)) return #Err("Governor required");
    mediaAuthEpoch += 1;
    transferFences := transferFences.filter(func(c) = c != club);
    if (fenced) transferFences := transferFences.concat([club]);
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  type FenceSnapshot = { grants : [ClubReadGrant]; records : [PiiRecord]; guardians : [GuardianRelationship]; guardian_labels : ?[GuardianLabel] };
  func fenceSnapshot(c : Text) : FenceSnapshot {
    let rootG = club_read_grants.filter(func(x) = x.club_id == c);
    let inG = func(k : Text) : Bool = rootG.any(func(x) = x.pii_id == k);
    let gs = guardian_relationships.filter(func(x) = x.children.any(inG));
    { grants = club_read_grants.filter(func(x) = x.club_id == c);
      records = pii_records.filter(func(x) = inG(x.pii_id) and not reservedMediaIdentity(x.pii_id, x.field_id));
      guardians = gs;
      guardian_labels = ?guardianLabels.filter(func(x) = gs.any(func(g) = g.guardian.equal(x.guardian))) }
  };
  func fenceDrop(c : Text) {
    let rootG = club_read_grants.filter(func(x) = x.club_id == c);
    let inG = func(k : Text) : Bool = rootG.any(func(x) = x.pii_id == k);
    mediaAuthEpoch += 1;
    // Existing private files still derive at this ORIGINAL key authority.
    // Keep their grant, but evaluate staff at the destination authority.
    club_read_grants := club_read_grants.filter(func(x) = x.club_id != c or (x.field_id == "blob" and mediaAuthority(c).authority != null));
  };
  public query ({ caller }) func export_club_snapshot(club : Text) : async { #Ok : Blob; #Err : Text } {
    if (not fenceGov(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before export");
    #Ok(to_candid (fenceSnapshot(club)))
  };
  public shared ({ caller }) func import_club_snapshot(club : Text, snapshot : Blob) : async { #Ok : Nat; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not fenceGov(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before import");
    let decoded : ?FenceSnapshot = from_candid (snapshot);
    let s = switch (decoded) { case (?x) x; case null return #Err("Invalid snapshot") };
    let c = club;
    let rootG = s.grants;
    let inG = func(k : Text) : Bool = rootG.any(func(x) = x.pii_id == k);
    if (s.grants.any(func(x) = not (x.club_id == c))
        or s.records.any(func(x) = reservedMediaIdentity(x.pii_id, x.field_id))
        or s.records.any(func(x) = not (inG(x.pii_id)))
        or s.guardians.any(func(x) = not (x.children.any(inG)))) return #Err("Snapshot contains foreign records");
    let incomingLabels = s.guardian_labels ?? [];
    if (incomingLabels.any(func(x) = not s.guardians.any(func(g) = g.guardian.equal(x.guardian)))) return #Err("Guardian label without a relationship");
    if (s.records.any(func(e) = pii_records.any(func(x) = x.pii_id == e.pii_id and x.field_id == e.field_id and x.ciphertext != e.ciphertext))) return #Err("Snapshot id collides with another club");
    fenceDrop(club); // idempotent replace
    mediaAuthEpoch += 1;
    club_read_grants := club_read_grants.concat(s.grants);
    mediaAuthEpoch += 1;
    pii_records := pii_records.filter(func(y) = not s.records.any(func(x) = y.pii_id == x.pii_id and y.field_id == x.field_id)).concat(s.records);
    // Guardian links merge: add the moved children to each guardian's set.
    for (g in s.guardians.values()) {
      let kids = g.children.filter(inG);
      mediaAuthEpoch += 1;
      guardian_relationships := switch (guardian_relationships.find(func(y) = y.guardian.equal(g.guardian))) {
        // Existing destination entry stays authoritative for label/primary;
        // only the child set merges.
        case (?cur) guardian_relationships.map(func(y) = if (y.guardian.equal(g.guardian)) { { y with children = y.children.concat(kids.filter(func(k) = not y.children.any(func(z) = z == k))) } } else y);
        case null guardian_relationships.concat([{ g with children = kids }]);
      };
    };
    // Display-only labels: an existing destination entry stays authoritative.
    for (l in incomingLabels.values()) {
      if (not guardianLabels.any(func(y) = y.guardian.equal(l.guardian))) {
        mediaAuthEpoch += 1;
        guardianLabels := guardianLabels.concat([l]);
      };
    };
    #Ok(s.grants.size())
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  public shared ({ caller }) func purge_club_snapshot(club : Text) : async { #Ok : Nat; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not fenceGov(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before purge");
    let n = fenceSnapshot(club).grants.size(); fenceDrop(club); #Ok(n)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func now_ns() : Nat64 {
    Nat.toNat64(Int.abs(Time.now()))
  };

  func auth(caller : Principal) {
    if (caller.equal(Principal.anonymous())) {
      Runtime.trap("Authenticated caller required");
    };
  };

  func isGovernor(caller : Principal) : Bool {
    not caller.equal(Principal.anonymous()) and governor.equal(caller)
  };

  // True when `caller` has a verified guardian relationship (added via
  // add_guardian_relationship) covering `pii_id`.
  func isVerifiedGuardian(caller : Principal, pii_id : Text) : Bool {
    not caller.equal(Principal.anonymous()) and guardian_relationships.any(
      func(g) = g.guardian.equal(caller) and g.children.any(func(c) = c == pii_id)
    )
  };

  // Governor, the record's domain owner, an explicitly granted reader, or a
  // verified guardian of the child (pii_id) may read. Readers are per-record
  // so e.g. a parent can read their own children's PII without domain-owner
  // rights over the whole id space; guardian relationships grant the same
  // access without requiring an explicit per-field grant.
  func can_read(caller : Principal, r : PiiRecord) : Bool {
    isGovernor(caller) or caller.equal(r.domain_owner) or r.readers.any(func(p) = p.equal(caller))
  };

  // A stored guardian mirror alone is never proof of current parent access.
  func currentGuardian(caller : Principal, child : Text) : async Bool {
    switch (club_domain_canister) {
      case null false;
      case (?cid) {
        let domain : actor { read_has_child_guardian : shared (Principal, Text) -> async Bool } = actor (Principal.toText(cid));
        try { await (with timeout = 10) domain.read_has_child_guardian(caller, child) } catch (_) { false }
      };
    }
  };

  func directRead(caller : Principal, r : PiiRecord) : async Bool {
    if (can_read(caller, r)) return true;
    if (not isVerifiedGuardian(caller, r.pii_id)) return false;
    await currentGuardian(caller, r.pii_id)
  };

  // Club ids holding a club-scoped read grant for this record (deduped).
  func grantClubIds(pii_id : Text, field_id : Text) : [Text] {
    var ids : [Text] = [];
    for (g in club_read_grants.values()) {
      if (g.pii_id == pii_id and g.field_id == field_id and not ids.any(func(c) = c == g.club_id)) {
        ids := ids.concat([g.club_id]);
      };
    };
    ids
  };

  // Verifies the caller's club membership for each club id via club_domain.
  // Fails closed: an unset canister id or any call error yields no
  // authorized clubs, so a misconfigured deployment denies rather than
  // leaks.
  func clubsWhereStaff(caller : Principal, clubIds : [Text]) : async [Text] {
    var ok : [Text] = [];
    for (club_id in clubIds.values()) {
      let authority = switch (mediaAuthority(club_id).authority) { case (?p) ?p; case null club_domain_canister };
      switch (authority) {
      case null {};
      case (?cid) {
        let clubDomain : actor { read_has_club_staff_role : shared (Principal, Text) -> async Bool } = actor (Principal.toText(cid));
          try {
            if (not isFenced(club_id) and (await (with timeout = 10) clubDomain.read_has_club_staff_role(caller, club_id))) {
              ok := ok.concat([club_id]);
            };
          } catch (_) {};
      };
      };
    };
    ok
  };

  func canReadViaClub(r : PiiRecord, allowedClubs : [Text]) : Bool {
    club_read_grants.any(
      func(g) = g.pii_id == r.pii_id and g.field_id == r.field_id and allowedClubs.any(func(c) = c == g.club_id)
    )
  };

  func competitionIdsForRecords(pii_ids : [Text], field_id : Text) : [Text] {
    var ids : [Text] = [];
    for (grant in competition_read_grants.values()) {
      if (grant.field_id == field_id and pii_ids.any(func(id) = id == grant.pii_id) and not ids.any(func(id) = id == grant.competition_id)) {
        ids := ids.concat([grant.competition_id]);
      };
    };
    ids
  };

  func resolveAllowedCompetitions(caller : Principal, pii_ids : [Text], field_id : Text) : async [Text] {
    let competitionIds = competitionIdsForRecords(pii_ids, field_id);
    if (competitionIds.size() == 0 or competitionIds.size() > 25) return [];
    var allowed : [Text] = [];
    for (competitionId in competitionIds.values()) {
      // Path selects the authority ONLY for an already verified competition
      // grant; it never creates an entitlement from a browser path.
      let grant = competition_read_grants.find(func(g) = g.competition_id == competitionId and g.field_id == field_id and pii_ids.any(func(id) = id == g.pii_id));
      let authority = switch (grant) {
        case null competition_domain_canister;
        case (?g) {
          let parts = Iter.toArray(Text.split(g.pii_id, #char '/'));
          if (parts.size() >= 4 and parts[0] == "clubs" and parts[2] == "competitions" and parts[3] == competitionId) {
            switch (privateMediaAuthorities.get(parts[1])) { case (?a) { switch (a.competition) { case (?p) ?p; case null competition_domain_canister } }; case null competition_domain_canister }
          } else competition_domain_canister
        };
      };
      switch (authority) {
      case null {};
      case (?canister) {
        let competitionDomain : actor {
          get_vault_access : shared (Text, Principal) -> async { #Ok : { club_id : Text; is_member : Bool; can_manage : Bool }; #Err : Text };
        } = actor (Principal.toText(canister));
          let result = try {
            await (with timeout = 10) competitionDomain.get_vault_access(competitionId, caller)
          } catch (_) {
            continue;
          };
          switch (result) {
            case (#Ok(access)) {
              if (access.is_member) allowed := allowed.concat([competitionId]);
            };
            case (#Err(_)) {};
          };
      };
      };
    };
    allowed
  };

  func canReadViaCompetition(r : PiiRecord, allowedCompetitions : [Text]) : Bool {
    competition_read_grants.any(
      func(grant) = grant.pii_id == r.pii_id and grant.field_id == r.field_id and allowedCompetitions.any(func(id) = id == grant.competition_id)
    )
  };

  func log_audit(requesting_principal : Principal, pii_id : Text, field_id : Text, operation : Text, allowed : Bool, purpose : Text) {
    let record : AuditRecord = {
      timestamp = now_ns();
      requesting_principal = requesting_principal;
      pii_id = pii_id;
      field_id = field_id;
      operation = operation;
      allowed = allowed;
      purpose = purpose;
    };
    // Bounded: every append copies the whole array, so an unbounded log made
    // each read/write steadily more expensive in cycles. Keep the newest
    // AUDIT_KEEP entries, trimming in chunks so the copy happens rarely.
    let AUDIT_KEEP = 5000;
    let next = audit_log.concat([record]);
    audit_log := if (next.size() > AUDIT_KEEP + 1000) {
      Array.tabulate<AuditRecord>(AUDIT_KEEP, func(i) = next[next.size() - AUDIT_KEEP + i])
    } else { next };
  };

  // Resolves club-scoped read access for a batch: collects the club ids
  // granting any requested record, then verifies the caller's membership in
  // each via club_domain (one inter-canister round per club, not per record).
  func resolveAllowedClubs(caller : Principal, pii_ids : [Text], field_id : Text) : async [Text] {
    var clubIds : [Text] = [];
    for (pii_id in pii_ids.values()) {
      for (cid in grantClubIds(pii_id, field_id).values()) {
        if (not clubIds.any(func(c) = c == cid)) {
          clubIds := clubIds.concat([cid]);
        };
      };
    };
    if (clubIds.size() > 0) {
      await clubsWhereStaff(caller, clubIds)
    } else {
      []
    }
  };

  // A parent who authored EVERY requested child-name record already passes
  // can_read as its domain_owner. The separate same-team visibility route is
  // needed for members/guardians who rely on that audience, not to establish
  // the owner's own record access. Never skip it for a missing record, a mixed
  // batch, an explicit reader grant, an old guardian mirror, or any other PII
  // field. Account admission, removal fences, local authorization epochs and
  // closing checks still run in both read and vetKey endpoints.
  func ownsEveryRequestedChildName(caller : Principal, ids : [Text], fieldId : Text) : Bool {
    if (caller.isAnonymous() or fieldId != "name" or ids.size() == 0) return false;
    ids.all(func(id) =
      switch (pii_records.find(func(r) = r.pii_id == id and r.field_id == fieldId)) {
        case (?record) record.domain_owner == caller;
        case null false;
      }
    )
  };

  // Pinned club-domain source verifies *same-team* child names only.
  // Input child IDs cannot grant access: the Club canister checks its own
  // Child.teams and the viewer's currently admitted team membership.
  // Any unavailable authority or denial fails closed.
  func verifiedTeamChildNames(viewer : Principal, ids : [Text], fieldId : Text) : async [Text] {
    if (fieldId != "name" or ids.size() == 0 or ids.size() > 100) return [];
    switch (club_domain_canister) {
      case null [];
      case (?cid) {
        let clubDomain : actor {
          read_can_team_child_name_visibility : shared (Principal, [Text]) -> async [Text];
        } = actor(cid.toText());
        try { await (with timeout = 10) clubDomain.read_can_team_child_name_visibility(viewer, ids) }
        catch (_) { [] }
      };
    }
  };

  // ==================== vetKeys (IBE) ====================

  // The canister's IBE public key for the vetKD context. Not sensitive —
  // anyone can derive it offline from the subnet master public key — so no
  // authorization is required. Writers use it to encrypt new records without
  // any canister call; readers use it to verify derived vetKeys.
  public shared func pii_vetkey_verification_key() : async Blob {
    await encryptionPublicKey<system>(null, vetkdContext(), vetkdKeyId<system>());
  };

  // Relays the caller's vetKeys for the requested records, each encrypted
  // under the caller's one-time transport key. Authorization is identical to
  // the ciphertext read path: governor, domain owner, granted reader,
  // verified guardian, or club-scoped grant (verified live via club_domain).
  // Result is index-aligned with `pii_ids`: null where the caller has no
  // access or the record does not exist. Every attempt is audited.
  // Capped at 25: each derivation is a paid vetkd_derive_key call.
  public shared ({ caller }) func get_encrypted_pii_vetkeys_batch(
    pii_ids : [Text],
    field_id : Text,
    transport_public_key : Blob
  ) : async { #Ok : [?Blob]; #Err : Text } {
    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (pii_ids.size() > 25) return #Err("Batch too large");
    if (transport_public_key.size() == 0) return #Err("Invalid transport key");
    if (pii_ids.any(func(id) = reservedMediaIdentity(id, field_id))) return #Err("Reserved or invalid PII identity");
    let costAttribution = await* pilotAttribution(caller);
    let epoch = mediaAuthEpoch;
    // A directly owned set of exact child-name records needs no unrelated
    // club-staff, competition or team-audience check: the owner is already
    // authorized by can_read. For any mixed/unowned/missing record, perform
    // the complete existing external authority chain (fail closed).
    let ownerChildNames = ownsEveryRequestedChildName(caller, pii_ids, field_id);
    let allowedClubs = if (ownerChildNames) [] else await resolveAllowedClubs(caller, pii_ids, field_id);
    let allowedCompetitions = if (ownerChildNames) [] else await resolveAllowedCompetitions(caller, pii_ids, field_id);
    let teamChildNames = if (ownerChildNames) [] else await verifiedTeamChildNames(caller, pii_ids, field_id);
    if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
    let feature : VetKeysCostMeter.Feature = if (field_id == "blob") #private_media
      else if (field_id == "name" or field_id == "display_name") #individual_names else #private_record;
    var out : [?Blob] = [];
    for (pii_id in pii_ids.values()) {
      switch (pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id)) {
        case (?r) {
          let direct = await directRead(caller, r);
          if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
          let allowed = direct or canReadViaClub(r, allowedClubs) or canReadViaCompetition(r, allowedCompetitions) or teamChildNames.any(func(id) = id == pii_id);
          log_audit(caller, pii_id, field_id, "vetkey_derive", allowed, "PII vetKey derivation");
          if (allowed) {
            let encryptedKey = await encryptionDeriveKey<system>(
              ibeIdentity(pii_id, field_id), vetkdContext(), vetkdKeyId<system>(), transport_public_key, costAttribution, feature
            );
            // Never return a key authorized by a revoked record, stale club
            // role, removed guardian, changed authority or intervening fence.
            await admitAccount(caller);
            let freshClubs = if (ownerChildNames) [] else await resolveAllowedClubs(caller, [pii_id], field_id);
            let freshCompetitions = if (ownerChildNames) [] else await resolveAllowedCompetitions(caller, [pii_id], field_id);
            let freshDirect = await directRead(caller, r);
            let freshTeamChildNames = if (ownerChildNames) [] else await verifiedTeamChildNames(caller, [pii_id], field_id);
            await admitAccount(caller);
            if (epoch != mediaAuthEpoch or not (freshDirect or canReadViaClub(r, freshClubs) or canReadViaCompetition(r, freshCompetitions) or freshTeamChildNames.any(func(id) = id == pii_id)))
              return #Err("PII authorization changed");
            out := out.concat([?encryptedKey]);
          } else {
            out := out.concat([null]);
          };
        };
        case null {
          log_audit(caller, pii_id, field_id, "vetkey_derive", false, "PII vetKey derivation");
          out := out.concat([null]);
        };
      };
    };
    await admitAccount(caller);
    if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
    #Ok(out)
  
    } finally { removalReceiver.leave(caller) };
  };

  type PrivateNameScope = { kind : Text; authority : Principal; resource : Text; profile_revision : Nat64 };
  type VersionedClubName = { club : Text; epoch : Nat64; original : Blob; ciphertext : Blob };
  type VersionedNameRow = { subject : Principal; epoch : Nat64; ciphertext : Blob };
  var versioned_club_names : Map.Map<Principal, [VersionedClubName]>;
  type PrivateNameRow = { account_id : Text; principal : Principal; display_name : Text; avatar_ref : ?Text };

  // Explicit local configuration only. Neither scope nor PII references can
  // choose the trusted identity verifier; no new permanent reader grants.
  transient let privateNamesRehearsal = Runtime.envVar<system>("IGNITE_PRIVATE_PROFILE_READS_REHEARSAL") == ?"1";
  transient let privateClubNameDisplays = Runtime.envVar<system>("IGNITE_PRIVATE_CLUB_NAME_DISPLAY_RELEASE") == ?"1";
  // The original G1 encrypted profiles are legacy. Do not turn a team-name
  // read into a club-wide name grant merely by upgrading a DEV canister.
  transient let devG2SharedClubNames = Runtime.envVar<system>("IGNITE_DEV_G2_SHARED_CLUB_NAMES_RELEASE") == ?"1";
  // This global release enforces shared club-name ciphertext on EVERY club
  // served by this PII canister, including each team under its owning club.
  // It is off until the encrypted-copy inventory is prepared for all clubs.
  transient let sharedClubNameEnforcement = Runtime.envVar<system>("IGNITE_SHARED_CLUB_NAME_ENFORCEMENT_RELEASE") == ?"1";
  func devG2SharedClubScope(scope : PrivateNameScope) : Bool {
    let self = Principal.fromActor(this).toText();
    (self == "iui5p-aaaaa-aaaal-qxllq-cai" or self == "zt5a6-yiaaa-aaaal-qxp5q-cai")
    and scope.kind == "club" and validMediaClub(scope.resource)
    and scope.authority.toText() == "yfwyv-nyaaa-aaaal-qxpyq-cai"
  };
  func devG1SharedClubScope(scope : PrivateNameScope) : Bool {
    Principal.fromActor(this).toText() == "iui5p-aaaaa-aaaal-qxllq-cai" and devG2SharedClubScope(scope)
  };
  transient let privateNamesIdentity = Runtime.envVar<system>("IGNITE_PRIVATE_PROFILE_IDENTITY");
  var private_name_release_intents : Map.Map<Text, PrivateNameReleaseFence.Intent>;
  var private_name_release_epoch : Nat;
  var private_name_cleanup_receipts : Map.Map<Text, { caller : Principal; receipt : PrivateNameCleanup.Receipt }>;
  var app_admin_name_generation : Nat;
  func privateNameVerifier() : ?Principal {
    if (not privateNamesRehearsal and not privateClubNameDisplays) return null;
    switch (privateNamesIdentity) {
      case null null;
      case (?id) { let p = Principal.fromText(id); if (p.isAnonymous() or p == Principal.fromText("aaaaa-aa")) null else ?p }
    }
  };
  transient let privateNameReleaseFence = PrivateNameReleaseFence.Gate(privateNamesRehearsal, privateNameVerifier(), private_name_release_intents, 4096);
  func canReleasePrivateName(captured : Nat, scope : PrivateNameScope) : Bool {
    // Teams inherit their club key, never a team-specific or personal key.
    (not sharedClubNameEnforcement or scope.kind != "team")
    and (not devG1SharedClubScope(scope) or devG2SharedClubNames)
    and (privateNamesRehearsal or (privateClubNameDisplays and (scope.kind == "club" or scope.kind == "team" or (scope.kind == "app_admin" and scope.resource == "all" and ?scope.authority == privateNameVerifier()))))
    and privateNameVerifier() != null and captured == private_name_release_epoch and not privateNameReleaseFence.blocked()
  };
  // Sink acknowledgements certify only this receiver. The coordinator must
  // fence the COMPLETE original-PII inventory before acknowledging revocation.
  public shared ({ caller }) func prepare_private_name_release_fence(request : PrivateNameReleaseFence.Request) : async { #Ok : PrivateNameReleaseFence.Receipt; #Err : Text } {
    switch (privateNameReleaseFence.prepare(caller, request)) {
      case (#Err(e)) #Err(e);
      case (#Ok(changed)) {
        if (changed) private_name_release_epoch += 1;
        privateNameReleaseFence.receipt(caller, request, Principal.fromActor(this), private_name_release_epoch)
      }
    }
  };
  public shared ({ caller }) func read_private_name_release_fence(request : PrivateNameReleaseFence.Request) : async { #Ok : PrivateNameReleaseFence.Receipt; #Err : Text } {
    privateNameReleaseFence.receipt(caller, request, Principal.fromActor(this), private_name_release_epoch)
  };
  public shared ({ caller }) func complete_private_name_release_fence(request : PrivateNameReleaseFence.Request) : async { #Ok : PrivateNameReleaseFence.Receipt; #Err : Text } {
    switch (privateNameReleaseFence.complete(caller, request)) {
      case (#Err(e)) #Err(e);
      case (#Ok(changed)) {
        if (changed) private_name_release_epoch += 1;
        privateNameReleaseFence.receipt(caller, request, Principal.fromActor(this), private_name_release_epoch)
      }
    }
  };
  // DEV Group 2 direct club check (Paul 2026-11-18): for the pinned G2
  // shared-club-name scope, ask the pinned G2 club service directly instead of
  // the shared identity service (which crossed groups twice per check).
  // Caller and every subject must be current club members; account removal
  // fences and admission still apply. One check per request: removal is
  // prompt (next unlock), not mid-request.
  func directG2ClubNames(scope : PrivateNameScope) : Bool {
    devG2SharedClubNames and devG2SharedClubScope(scope)
  };
  func authorizeDirectG2ClubNames(caller : Principal, ids : [Text], scope : PrivateNameScope) : async () {
    if (ids.size() == 0 or ids.size() > 25 or ids.any(func id = id == "" or id.size() > 63)) throw Error.reject("Bounded exact private-name audience required");
    let subjects = ids.map(func id = Principal.fromText(id));
    if (subjects.any(func p = p.isAnonymous() or p.toText() == "aaaaa-aa") or subjects.size() != ids.filter(func id = ids.filter(func x = x == id).size() == 1).size()) throw Error.reject("Distinct active private-name subjects required");
    let club : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(scope.authority.toText());
    let epoch = mediaAuthEpoch;
    // Start every membership check at once, then collect.
    let callerCheck = club.read_has_club_membership(caller, scope.resource);
    var pending : [async Bool] = [];
    for (p in subjects.values()) { pending := pending.concat([club.read_has_club_membership(p, scope.resource)]) };
    let callerOk = try { await callerCheck } catch (_) { false };
    if (not callerOk) throw Error.reject("Not a member of this club");
    for (f in pending.values()) {
      let ok = try { await f } catch (_) { false };
      if (not ok) throw Error.reject("Private-name subject is not a club member");
    };
    if (epoch != mediaAuthEpoch or removalReceiver.denied(caller) or subjects.any(func p = removalReceiver.denied(p))) throw Error.reject("Private-name authority changed");
    for (i in ids.keys()) {
      let record = pii_records.find(func r = r.pii_id == ids[i] and r.field_id == "display_name") ?? throw Error.reject("Private name not found");
      if (record.domain_owner != subjects[i]) throw Error.reject("Private-name owner changed");
    };
  };
  func authorizePrivateNames(caller : Principal, ids : [Text], scope : PrivateNameScope) : async [PrivateNameRow] {
    let verifier = privateNameVerifier() ?? throw Error.reject("Private name audiences are not released or configured");
    if (ids.size() > 25 or ids.any(func id = id == "" or id.size() > 63) or scope.resource == "" or scope.resource.size() > 128) throw Error.reject("Bounded exact private-name audience required");
    let subjects = ids.map(func id = Principal.fromText(id));
    if (subjects.any(func p = p.isAnonymous() or p.toText() == "aaaaa-aa") or subjects.size() != ids.filter(func id = ids.filter(func x = x == id).size() == 1).size()) throw Error.reject("Distinct active private-name subjects required");
    let identity : actor { read_private_profile_name_authorization : shared (Principal, [Principal], PrivateNameScope) -> async { #Ok : [PrivateNameRow]; #Err : Text } } = actor(verifier.toText());
    let epoch = mediaAuthEpoch;
    let reply = await (with timeout = 60) identity.read_private_profile_name_authorization(caller, subjects, scope);
    if (epoch != mediaAuthEpoch or privateNameVerifier() != ?verifier or removalReceiver.denied(caller)) throw Error.reject("Private-name authority changed");
    let rows = switch (reply) { case (#Err(e)) throw Error.reject(e); case (#Ok(rows)) rows };
    if (rows.size() != ids.size()) throw Error.reject("Incomplete private-name authorization");
    for (i in ids.keys()) {
      let row = rows[i];
      if (row.principal != subjects[i] or row.display_name != "pii-display-name:v1:" # Principal.fromActor(this).toText() # ":" # ids[i]) throw Error.reject("Original private-name reference changed");
      let record = pii_records.find(func r = r.pii_id == ids[i] and r.field_id == "display_name") ?? throw Error.reject("Private name not found");
      if (record.domain_owner != subjects[i]) throw Error.reject("Private-name owner changed");
    };
    rows
  };

  func currentVersionedClubName(subject : Principal, club : Text) : ?VersionedClubName {
    let id = subject.toText();
    let ?original = pii_records.find(func row = row.pii_id == id and row.field_id == "display_name" and row.domain_owner == subject) else return null;
    (versioned_club_names.get(subject) ?? []).find(func row = row.club == club and row.original == Blob.fromArray(original.ciphertext))
  };

  func versionedNameWrites<system>() : Bool =
    Runtime.envVar<system>("IGNITE_DEV_VERSIONED_AUDIENCES") == ?"1" and isDevCostPilotAuthority();

  func versionedNamesDev<system>(scope : PrivateNameScope) : Bool =
    versionedNameWrites<system>() and
    scope.kind == "club" and validMediaClub(scope.resource) and club_domain_canister == ?scope.authority;

  // Alternate, owner-authored copy. Older clients retain their original read
  // path while the cohort is being migrated. The exact original bytes stop
  // a delayed copy from replacing a newer name.
  public shared ({ caller }) func save_versioned_club_name(scope : PrivateNameScope, epoch : Nat64, original : Blob, ciphertext : Blob)
    : async { #Ok; #Err : Text } {
    let release = private_name_release_epoch;
    if (not versionedNamesDev<system>(scope) or not canReleasePrivateName(release, scope) or caller.isAnonymous() or
        epoch == 0 or original.size() == 0 or original.size() > 4096 or ciphertext.size() < 29 or ciphertext.size() > 540)
      return #Err("Versioned club name unavailable");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(k)) k; case (#Err(e)) return #Err(e) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
      try {
        await admitAccount(caller);
        let id = caller.toText();
        let now = mediaAuthEpoch;
        if (directG2ClubNames(scope)) await authorizeDirectG2ClubNames(caller, [id], scope)
        else ignore await authorizePrivateNames(caller, [id], scope);
        let club : actor { check_versioned_club_name_epoch : shared (Principal, Text, Nat64) -> async Bool } = actor(scope.authority.toText());
        if (not (await (with timeout = 10) club.check_versioned_club_name_epoch(caller, scope.resource, epoch))) return #Err("Club encryption epoch changed");
        if (not versionedNamesDev<system>(scope) or now != mediaAuthEpoch or not canReleasePrivateName(release, scope) or removalReceiver.denied(caller))
          return #Err("Club name access changed");
        let ?source = pii_records.find(func row = row.pii_id == id and row.field_id == "display_name" and row.domain_owner == caller)
          else return #Err("Original encrypted display name required");
        if (Blob.fromArray(source.ciphertext) != original) return #Err("Original display name changed");
        let rows = versioned_club_names.get(caller) ?? [];
        switch (currentVersionedClubName(caller, scope.resource)) {
          case (?prior) {
            if (prior.epoch > epoch or (prior.epoch == epoch and prior.ciphertext != ciphertext)) return #Err("Newer or different name copy already saved");
            if (prior.epoch == epoch) return #Ok;
          };
          case null {};
        };
        let remaining = rows.filter(func row = row.club != scope.resource);
        if (remaining.size() >= 64) return #Err("Versioned name storage limit reached");
        versioned_club_names.add(caller, remaining.concat([{ club = scope.resource; epoch; original; ciphertext }]));
        #Ok
      } catch (_) { #Err("Versioned club name unavailable") } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  public shared ({ caller }) func read_versioned_club_names(ids : [Text], scope : PrivateNameScope)
    : async { #Ok : [VersionedNameRow]; #Err : Text } {
    let release = private_name_release_epoch;
    if (not versionedNamesDev<system>(scope) or not canReleasePrivateName(release, scope) or caller.isAnonymous() or
        ids.size() == 0 or ids.size() > 25 or not removalReceiver.enter(caller)) return #Err("Versioned club names unavailable");
    try {
      await admitAccount(caller);
      let now = mediaAuthEpoch;
      if (directG2ClubNames(scope)) await authorizeDirectG2ClubNames(caller, ids, scope)
      else {
        let first = await authorizePrivateNames(caller, ids, scope);
        await admitAccount(caller);
        if (first != (await authorizePrivateNames(caller, ids, scope))) return #Err("Club name access changed");
      };
      if (not versionedNamesDev<system>(scope) or now != mediaAuthEpoch or not canReleasePrivateName(release, scope) or removalReceiver.denied(caller))
        return #Err("Club name access changed");
      #Ok(ids.filterMap<Text, VersionedNameRow>(func id {
        let subject = Principal.fromText(id);
        switch (currentVersionedClubName(subject, scope.resource)) {
          case (?name) ?{ subject; epoch = name.epoch; ciphertext = name.ciphertext };
          case null null;
        }
      }))
    } catch (_) { #Err("Versioned club names unavailable") } finally { removalReceiver.leave(caller) }
  };

  // Field is fixed: guardian/family/member scopes NEVER unlock email/media.
  public shared ({ caller }) func get_private_profile_names_batch(ids : [Text], scope : PrivateNameScope) : async { #Ok : [EncryptedPii]; #Err : Text } {
    let releaseEpoch = private_name_release_epoch;
    let adminGeneration = app_admin_name_generation;
    if (not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name release fenced or not configured");
    if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
    try {
      await admitAccount(caller); auth(caller);
      let epoch = mediaAuthEpoch;
      if (directG2ClubNames(scope)) {
        await authorizeDirectG2ClubNames(caller, ids, scope);
        if (epoch != mediaAuthEpoch or not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name authorization changed");
      } else {
        let first = await authorizePrivateNames(caller, ids, scope);
        await admitAccount(caller);
        let final = await authorizePrivateNames(caller, ids, scope);
        if (epoch != mediaAuthEpoch or first != final or not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name authorization changed");
      };
      if (scope.kind == "app_admin" and adminGeneration != app_admin_name_generation) return #Err("Admin name key generation changed");
      var out : [EncryptedPii] = [];
      for (id in ids.values()) {
        let r = pii_records.find(func r = r.pii_id == id and r.field_id == "display_name") ?? return #Err("Private name not found");
        let selected = if (scope.kind == "club") {
          let replica = pii_records.find(func row = row.pii_id == id and row.field_id == clubNameField(scope.resource));
          if (sharedClubNameEnforcement or (devG2SharedClubNames and devG2SharedClubScope(scope))) {
            switch (replica) {
              case (?copy) {
                if (copy.domain_owner.toText() != id or copy.master_key_id != clubNameScheme(scope.resource)) return #Err("Invalid club-encrypted name copy");
                copy
              };
              // A member who has not opened the app since club copies were
              // introduced still has their original encrypted display name.
              // The exact club audience has already authorized this caller
              // and subject, so ordinary members get the same name-only
              // fallback that app admins already receive. No other field or
              // audience is relaxed; owner backfill still adds the cheap
              // shared copy for subsequent reads.
              case null r
            }
          } else replica ?? r
        } else if (scope.kind == "app_admin") {
          switch (pii_records.find(func row = row.pii_id == id and row.field_id == AppAdminNames.field())) {
            case (?copy) {
              if (copy.domain_owner.toText() != id or copy.ciphertext.size() == 0 or copy.ciphertext.size() > 4096) return #Err("Invalid app-admin name copy");
              // During initial backfill or rotation, retain the original
              // person-key fallback. Completed copies share one current key.
              if (AppAdminNames.isCurrent(copy.master_key_id, adminGeneration)) copy else r
            };
            case null r
          }
        } else r;
        log_audit(caller, id, "display_name", "private_name_read", true, scope.kind);
        out := out.concat([{ pii_id = id; field_id = "display_name"; ciphertext = selected.ciphertext; nonce = selected.nonce; master_key_id = selected.master_key_id }]);
      };
      #Ok(out)
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };
  public shared ({ caller }) func get_private_profile_name_vetkeys_batch(ids : [Text], scope : PrivateNameScope, transport : Blob) : async { #Ok : [?Blob]; #Err : Text } {
    let releaseEpoch = private_name_release_epoch;
    // Club copies use the separate shared-key relay. This endpoint remains
    // available ONLY for an original display name whose club copy is absent;
    // the per-record check below refuses unnecessary personal derivations
    // when a shared copy exists. Exact club membership is still authorized
    // before and after derivation, and the field is fixed to display_name.
    if (not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name release fenced or not configured");
    if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
    try {
      await admitAccount(caller); auth(caller);
      if (transport.size() != 48) return #Err("Invalid transport key");
      let costAttribution = await* pilotAttribution(caller);
      let epoch = mediaAuthEpoch;
      let first = await authorizePrivateNames(caller, ids, scope);
      let selectShared = (scope.kind == "club" and sharedClubNameEnforcement) or (devG2SharedClubNames and devG2SharedClubScope(scope));
      let sharedField = clubNameField(scope.resource);
      func hasSharedCopy(id : Text) : Bool {
        selectShared and pii_records.any(func row = row.pii_id == id and row.field_id == sharedField)
      };
      // A mixed batch cannot be returned by this relay. Check it before
      // charging for earlier rows, then recheck each row after intervening awaits.
      if (ids.size() > 1 and ids.any(hasSharedCopy)) return #Err("Existing club name copy requires shared-key relay");
      var out : [?Blob] = [];
      for (id in ids.values()) {
        if (hasSharedCopy(id)) return #Err("Existing club name copy requires shared-key relay");
        let key = await encryptionDeriveKey<system>(ibeIdentity(id, "display_name"), vetkdContext(), vetkdKeyId<system>(), transport, costAttribution, #individual_names);
        if (epoch != mediaAuthEpoch or not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name authorization changed");
        out := out.concat([?key]);
      };
      // One whole-batch closing authorization AFTER all derivations.
      await admitAccount(caller);
      let final = await authorizePrivateNames(caller, ids, scope);
      if (epoch != mediaAuthEpoch or first != final or not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name authorization changed");
      for (id in ids.values()) { log_audit(caller, id, "display_name", "private_name_vetkey", true, scope.kind) };
      #Ok(out)
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  // ==================== Rehearsal-only club adult-name replicas ====================
  // Original per-person ciphertext remains for restricted audiences. Club
  // replicas never enter generic grants, snapshots or key endpoints.
  func clubNameField(club : Text) : Text { "club_display_name:" # club };
  func clubNameScheme(club : Text) : Text { "vetkey-club-names-v1:" # club };

  func cleanupReceiptKey(caller : Principal, id : Text) : Text { caller.toText() # "\u{1f}" # id };
  transient let cleanupReleased = Runtime.envVar<system>("IGNITE_PRIVATE_NAME_CLEANUP_REHEARSAL") == ?"1" or Runtime.envVar<system>("IGNITE_PRIVATE_NAME_CLEANUP_RELEASE") == ?"1";
  func cleanupVerifier() : ?Principal {
    if (not cleanupReleased) return null;
    switch (privateNamesIdentity) { case null null; case (?id) { let p = Principal.fromText(id); if (p.isAnonymous() or p == Principal.fromText("aaaaa-aa")) null else ?p } }
  };
  // Identity checks every registered sink before declaring an unconverted
  // account a cleanup no-op. This reveals no names or ciphertext.
  public shared ({ caller }) func read_private_name_cleanup_absence(subjects : [Principal], club : ?Text) : async { #Ok : Bool; #Err : Text } {
    if (cleanupVerifier() != ?caller or caller.isAnonymous() or subjects.size() == 0 or subjects.size() > 8) return #Err("Configured cleanup identity required");
    switch (club) { case (?c) { if (not validMediaClub(c)) return #Err("Exact cleanup club required") }; case null {} };
    #Ok(not pii_records.any(func r = subjects.any(func p = r.pii_id == p.toText()) and (switch (club) { case (?c) r.field_id == clubNameField(c); case null Text.startsWith(r.field_id, #text "club_display_name:") })))
  };
  public shared ({ caller }) func read_removed_private_club_name_receipt(id : Text, club : Text, subject : Principal) : async { #Ok : ?PrivateNameCleanup.Receipt; #Err : Text } {
    if (cleanupVerifier() == null or caller.isAnonymous() or id.size() > 256) return #Err("Approved cleanup configuration required");
    switch (private_name_cleanup_receipts.get(cleanupReceiptKey(caller, id))) {
      case null #Ok(null);
      case (?saved) { if (saved.caller != caller or saved.receipt.club != club or saved.receipt.subject != subject) return #Err("Cleanup receipt binding changed"); #Ok(?saved.receipt) }
    }
  };
  public shared ({ caller }) func purge_removed_private_club_name(id : Text, club : Text, subject : Principal) : async { #Ok : PrivateNameCleanup.Receipt; #Err : Text } {
    if (caller.isAnonymous() or id == "" or id.size() > 256 or not validMediaClub(club)) return #Err("Exact approved cleanup required");
    let verifier = cleanupVerifier() ?? return #Err("Configured cleanup identity required");
    let key = cleanupReceiptKey(caller, id);
    if (private_name_cleanup_receipts.containsKey(key)) return #Err("Read retained cleanup receipt; never replay purge");
    if (private_name_cleanup_receipts.size() >= 4096) return #Err("Cleanup receipt capacity reached; retain intent");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(value)) value; case (#Err(e)) return #Err(e) };
    try {
      let original = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name") ?? return #Err("Original private name required");
      if (original.domain_owner != subject or original.master_key_id != vetkeySchemeId()) return #Err("Original cleanup binding changed");
      let field = clubNameField(club);
      let replica = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == field);
      switch (replica) { case (?r) { if (r.domain_owner != subject or r.master_key_id != clubNameScheme(club)) return #Err("Replica binding changed") }; case null {} };
      let identity : actor { authorize_private_name_removal : shared (Principal, Text, Principal, Text) -> async { #Ok : PrivateNameCleanup.Account; #Err : Text } } = actor(verifier.toText());
      var first : ?PrivateNameCleanup.Account = null;
      for (_ in [0, 1].values()) {
        let account = switch (await (with timeout = 10) identity.authorize_private_name_removal(caller, club, subject, id)) { case (#Ok(value)) value; case (#Err(e)) return #Err(e) };
        if (cleanupVerifier() != ?verifier or (first != null and first != ?account)) return #Err("Cleanup authorization changed");
        first := ?account;
      };
      // Exact saved original and replica checks, purge and tombstone commit form
      // one synchronous segment. The club retains its membership-write lock.
      if (private_name_cleanup_receipts.containsKey(key) or private_name_cleanup_receipts.size() >= 4096 or pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name") != ?original or pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == field) != replica) return #Err("Name generation changed; retain cleanup intent");
      pii_records := pii_records.filter(func r = not (r.pii_id == subject.toText() and r.field_id == field));
      mediaAuthEpoch += 1;
      let receipt = { id; club; subject; original_retained = true; replica_absent = true };
      private_name_cleanup_receipts.add(key, { caller; receipt });
      log_audit(caller, subject.toText(), field, "club_name_removal", true, "Authorized retained member removal");
      #Ok(receipt)
    } catch (e) { #Err(Error.message(e)) } finally { privateNameWriterGate.leave(lease) }
  };

  // Lifecycle readbacks distinguish confirmed absence from denied/unavailable
  // reads. These synchronous owner/governor methods never issue a shared key.
  public shared ({ caller }) func read_private_club_name_lifecycle(subject : Principal, club : Text, expectedOriginal : ?[Nat8]) : async { #Ok : ?EncryptedPii; #Err : Text } {
    if ((not privateNamesRehearsal and not privateClubNameDisplays) or not validMediaClub(club) or subject.isAnonymous() or subject == Principal.fromText("aaaaa-aa")) return #Err("Exact released name target required");
    if (not privateNamesRehearsal and caller != subject) return #Err("Name owner required");
    if (not isGovernor(caller) and caller != subject) return #Err("Name owner required");
    switch (expectedOriginal) {
      case null {};
      case (?bytes) {
        if (bytes.size() == 0 or bytes.size() > 4096) return #Err("Bounded saved original bytes required");
        let original = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name") ?? return #Err("Original private name required");
        if (original.domain_owner != subject or original.master_key_id != vetkeySchemeId() or original.ciphertext != bytes) return #Err("Original name changed; retain lifecycle lock")
      }
    };
    switch (pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == clubNameField(club))) {
      case null #Ok(null);
      case (?r) {
        if (r.domain_owner != subject or r.master_key_id != clubNameScheme(club)) return #Err("Name replica binding changed");
        #Ok(?{ pii_id = subject.toText(); field_id = "display_name"; ciphertext = r.ciphertext; nonce = []; master_key_id = r.master_key_id })
      }
    }
  };

  // DEV-only, governor-only encrypted-copy METADATA audit. Unlike the
  // owner-only lifecycle read, this returns no ciphertext, names, derived
  // keys, saved original bytes, readers or grants. A valid copy must match
  // the exact original owner and the reusable per-club key scheme. Never
  // infer an active membership or approved release from this response.
  public shared ({ caller }) func read_dev_private_club_name_replica_coverage(
    subjects : [Principal], club : Text,
  ) : async { #Ok : [{ subject : Principal; state : Text }]; #Err : Text } {
    let self = Principal.fromActor(this).toText();
    if (self != "iui5p-aaaaa-aaaal-qxllq-cai" and
        self != "zt5a6-yiaaa-aaaal-qxp5q-cai") return #Err("Only pinned DEV name authorities permitted");
    if (not isGovernor(caller)) return #Err("Governor required");
    if (not validMediaClub(club) or subjects.size() == 0 or subjects.size() > 25)
      return #Err("Bounded exact DEV club-name coverage required");
    var seen : [Principal] = [];
    for (subject in subjects.vals()) {
      if (subject.isAnonymous() or subject.toText() == "aaaaa-aa" or
          seen.any(func (p : Principal) : Bool { p == subject }))
        return #Err("Distinct nonanonymous subjects required");
      seen := seen.concat([subject]);
    };
    let rows = subjects.map(func (subject : Principal) : { subject : Principal; state : Text } {
      let id = subject.toText();
      let originals = pii_records.filter(func (r) : Bool {
        r.pii_id == id and r.field_id == "display_name"
      });
      let copies = pii_records.filter(func (r) : Bool {
        r.pii_id == id and r.field_id == clubNameField(club)
      });
      let state =
        if (originals.size() > 1 or copies.size() > 1) "ambiguous"
        else if (originals.size() == 0) "original_missing"
        else if (originals[0].domain_owner != subject or
                 originals[0].master_key_id != vetkeySchemeId() or
                 originals[0].ciphertext.size() == 0 or
                 originals[0].ciphertext.size() > 4096) "original_invalid"
        else if (copies.size() == 0) "copy_missing"
        else if (copies[0].domain_owner != subject or
                 copies[0].master_key_id != clubNameScheme(club) or
                 copies[0].ciphertext.size() == 0 or
                 copies[0].ciphertext.size() > 4096) "copy_invalid"
        else "copy_verified";
      { subject; state }
    });
    #Ok(rows)
  };

  // Create-only refresh pins the ORIGINAL saved bytes, not just a subject or
  // sampled timestamp. Check and commit have no await boundary.
  public shared ({ caller }) func refresh_private_club_name_lifecycle(subject : Principal, club : Text, originalCiphertext : [Nat8], ciphertext : [Nat8]) : async { #Ok; #Err : Text } {
    if (versionedNameWrites<system>()) return #Err("Versioned club name writer required");
    if ((not privateNamesRehearsal and not privateClubNameDisplays) or not validMediaClub(club) or subject.isAnonymous() or subject == Principal.fromText("aaaaa-aa")) return #Err("Exact released name target required");
    if (not privateNamesRehearsal and caller != subject) return #Err("Name owner required");
    if (not isGovernor(caller) and caller != subject) return #Err("Name owner required");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(e)) return #Err(e) };
    try {
      if (originalCiphertext.size() == 0 or originalCiphertext.size() > 4096 or ciphertext.size() == 0 or ciphertext.size() > 4096) return #Err("Bounded saved name bytes required");
      let original = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name") ?? return #Err("Original private name required");
      if (original.domain_owner != subject or original.master_key_id != vetkeySchemeId() or original.ciphertext != originalCiphertext) return #Err("Original name changed; retain lifecycle lock");
      let field = clubNameField(club);
      switch (pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == field)) {
        case (?r) {
          if (r.domain_owner != subject or r.master_key_id != clubNameScheme(club) or r.ciphertext != ciphertext) return #Err("Conflicting replica retained; never overwrite");
          return #Ok
        };
        case null {}
      };
      pii_records := pii_records.concat([{ original with field_id = field; ciphertext; nonce = []; master_key_id = clubNameScheme(club); readers = [] }]);
      mediaAuthEpoch += 1;
      log_audit(caller, subject.toText(), field, "club_name_refresh", true, "Exact saved name bytes");
      #Ok
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Exact-byte purge cannot delete a newer refresh after delayed delivery.
  public shared ({ caller }) func purge_private_club_name_lifecycle(subject : Principal, club : Text, expectedCiphertext : [Nat8]) : async { #Ok; #Err : Text } {
    if (not privateNamesRehearsal or not validMediaClub(club) or subject.isAnonymous() or subject == Principal.fromText("aaaaa-aa")) return #Err("Exact rehearsal name target required");
    if (not isGovernor(caller) and caller != subject) return #Err("Name owner required");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(e)) return #Err(e) };
    try {
      if (expectedCiphertext.size() == 0 or expectedCiphertext.size() > 4096) return #Err("Bounded saved name bytes required");
      let field = clubNameField(club);
      switch (pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == field)) {
        case null return #Ok;
        case (?r) { if (r.domain_owner != subject or r.master_key_id != clubNameScheme(club) or r.ciphertext != expectedCiphertext) return #Err("Replica changed; retain lifecycle lock") }
      };
      pii_records := pii_records.filter(func r = not (r.pii_id == subject.toText() and r.field_id == field));
      mediaAuthEpoch += 1;
      log_audit(caller, subject.toText(), field, "club_name_purge", true, "Exact saved name bytes");
      #Ok
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Only identity's signed exact-row relay can enter this window. Public
  // register_pii/register_private_club_name remain ordinary locked writers.
  public shared ({ caller }) func register_conversion_name(request : PrivateNameReleaseFence.Request, subject : Principal, club : ?Text, ciphertext : [Nat8]) : async { #Ok; #Err : Text } {
    if (club != null and versionedNameWrites<system>()) return #Err("Versioned club name writer required");
    if (not privateNamesRehearsal) return #Err("Private-name conversion is not released");
    let lease = switch (privateNameWriterGate.enterConversion(caller, request)) { case (#Ok(key)) key; case (#Err(e)) return #Err(e) };
    try {
      if (subject.isAnonymous() or subject == Principal.fromText("aaaaa-aa") or ciphertext.size() == 0 or ciphertext.size() > 4096) return #Err("Invalid approved name ciphertext");
      let id = subject.toText();
      let field = switch (club) { case null "display_name"; case (?c) { if (not validMediaClub(c)) return #Err("Invalid approved club"); clubNameField(c) } };
      let prior = pii_records.find(func r = r.pii_id == id and r.field_id == field);
      switch (prior) { case (?r) { if (r.ciphertext != ciphertext or r.domain_owner != subject) return #Err("Existing name ciphertext differs; retain conversion lock"); return #Ok }; case null {} };
      let original = switch (club) {
        case null null;
        case (?_) { let r = pii_records.find(func r = r.pii_id == id and r.field_id == "display_name") ?? return #Err("Original private name required"); if (r.domain_owner != subject) return #Err("Original name owner changed"); ?r }
      };
      let scheme = switch (club) { case null vetkeySchemeId(); case (?c) clubNameScheme(c) };
      let record : PiiRecord = switch (original) {
        case (?r) { { r with field_id = field; ciphertext; nonce = []; master_key_id = scheme; readers = [] } };
        case null { { pii_id = id; field_id = field; ciphertext; nonce = []; master_key_id = scheme; created_at = now_ns(); last_accessed = now_ns(); access_count = 0; domain_owner = subject; readers = [] } }
      };
      mediaAuthEpoch += 1;
      pii_records := pii_records.concat([record]);
      #Ok
    } finally { privateNameWriterGate.leave(lease) }
  };

  public shared ({ caller }) func register_private_club_name(subject : Principal, club : Text, ciphertext : [Nat8]) : async { #Ok : EncryptedPii; #Err : Text } {
    if (versionedNameWrites<system>()) return #Err("Versioned club name writer required");
    if (not privateNamesRehearsal or not validMediaClub(club)) return #Err("Club names are not released or club is invalid");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(e)) return #Err(e) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
      try {
        await admitAccount(caller); auth(caller);
        if (subject.isAnonymous() or ciphertext.size() == 0 or ciphertext.size() > 4096) return #Err("Invalid adult name replica");
        if (not isGovernor(caller) and caller != subject) return #Err("Name owner required");
        let original = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name") ?? return #Err("Original private name required");
        if (original.domain_owner != subject) return #Err("Original name owner changed");
        let field = clubNameField(club);
        let record : PiiRecord = { original with field_id = field; ciphertext; nonce = []; master_key_id = clubNameScheme(club); readers = [] };
        mediaAuthEpoch += 1;
        pii_records := pii_records.filter(func r = not (r.pii_id == subject.toText() and r.field_id == field)).concat([record]);
        log_audit(caller, subject.toText(), field, "club_name_register", true, "Rehearsal adult name replica");
        #Ok({ pii_id = subject.toText(); field_id = "display_name"; ciphertext; nonce = []; master_key_id = record.master_key_id })
      } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Owner/governor ciphertext readback only. No shared key is issued here.
  public shared ({ caller }) func read_private_club_name_preparation(subject : Principal, club : Text) : async { #Ok : EncryptedPii; #Err : Text } {
    if (not privateNamesRehearsal or not validMediaClub(club)) return #Err("Club names are not released or club is invalid");
    if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
    try {
      await admitAccount(caller); auth(caller);
      if (not isGovernor(caller) and caller != subject) return #Err("Name owner required");
      let r = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == clubNameField(club)) ?? return #Err("Club name replica not found");
      if (r.domain_owner != subject) return #Err("Name owner changed");
      #Ok({ pii_id = subject.toText(); field_id = "display_name"; ciphertext = r.ciphertext; nonce = []; master_key_id = r.master_key_id })
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func get_private_profile_club_name_vetkey(ids : [Text], scope : PrivateNameScope, transport : Blob) : async { #Ok : Blob; #Err : Text } {
    let releaseEpoch = private_name_release_epoch;
    if (scope.kind != "club" or not validMediaClub(scope.resource) or ids.size() == 0 or transport.size() != 48) return #Err("Exact club adult-name audience required");
    if (not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name release fenced or not configured");
    if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
    try {
      let costAttribution = await* pilotAttribution(caller);
      await admitAccount(caller); auth(caller);
      let epoch = mediaAuthEpoch;
      let direct = directG2ClubNames(scope);
      let first = if (direct) { await authorizeDirectG2ClubNames(caller, ids, scope); [] } else await authorizePrivateNames(caller, ids, scope);
      for (id in ids.values()) {
        let r = pii_records.find(func r = r.pii_id == id and r.field_id == clubNameField(scope.resource)) ?? return #Err("Club name replica not found");
        if (r.master_key_id != clubNameScheme(scope.resource) or r.domain_owner.toText() != id) return #Err("Invalid club name replica");
      };
      let key = await encryptionDeriveKey<system>(ibeIdentity("clubnames:" # scope.resource, "display_name"), vetkdContext(), vetkdKeyId<system>(), transport, costAttribution, #club_names);
      if (not direct) {
        await admitAccount(caller);
        let final = await authorizePrivateNames(caller, ids, scope);
        if (first != final) return #Err("Private-name authorization changed");
      } else if (removalReceiver.denied(caller)) return #Err("Account removal fenced");
      if (epoch != mediaAuthEpoch or not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name authorization changed");
      log_audit(caller, "clubnames:" # scope.resource, "display_name", "club_name_vetkey", true, scope.kind);
      #Ok(key)
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  // ==================== Shared app-admin adult-name key ====================
  // One dedicated scope and current generation per PII canister. It is not a
  // simulated club and never aliases personal, club, team, photo or email keys.
  func appAdminCopy(id : Text) : ?PiiRecord {
    pii_records.find(func r = r.pii_id == id and AppAdminNames.invalidatedByOriginal(r.field_id))
  };
  func publicAppAdminCopy(r : PiiRecord) : EncryptedPii {
    { pii_id = r.pii_id; field_id = "display_name"; ciphertext = r.ciphertext; nonce = []; master_key_id = r.master_key_id }
  };

  // Owner-only preparation/readback. Expected original bytes bind the copy to
  // exactly the name version being maintained; no plaintext or key is returned.
  public shared ({ caller }) func read_private_app_admin_name_lifecycle(subject : Principal, expectedOriginal : [Nat8]) : async { #Ok : AppAdminNamePreparation; #Err : Text } {
    if ((not privateNamesRehearsal and not privateClubNameDisplays) or subject.isAnonymous() or subject == Principal.fromText("aaaaa-aa")) return #Err("Exact released admin-name target required");
    if (not privateNamesRehearsal and caller != subject) return #Err("Name owner required");
    if (not isGovernor(caller) and caller != subject) return #Err("Name owner required");
    if (expectedOriginal.size() == 0 or expectedOriginal.size() > 4096) return #Err("Bounded saved original bytes required");
    let original = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name") ?? return #Err("Original private name required");
    if (original.domain_owner != subject or original.master_key_id != vetkeySchemeId() or original.ciphertext != expectedOriginal) return #Err("Original name changed; retain lifecycle lock");
    switch (appAdminCopy(subject.toText())) {
      case null #Ok({ generation = app_admin_name_generation; copy = null });
      case (?copy) {
        if (copy.domain_owner != subject) return #Err("Admin-name copy binding changed");
        #Ok({ generation = app_admin_name_generation; copy = ?publicAppAdminCopy(copy) })
      }
    }
  };

  // Create or advance the caller's own copy. Original-name replacement already
  // deletes this copy. A same-generation conflicting write is never replayed;
  // an older generation may advance only against the unchanged original bytes.
  public shared ({ caller }) func refresh_private_app_admin_name_lifecycle(subject : Principal, originalCiphertext : [Nat8], ciphertext : [Nat8]) : async { #Ok : AppAdminNamePreparation; #Err : Text } {
    if ((not privateNamesRehearsal and not privateClubNameDisplays) or subject.isAnonymous() or subject == Principal.fromText("aaaaa-aa")) return #Err("Exact released admin-name target required");
    if (not privateNamesRehearsal and caller != subject) return #Err("Name owner required");
    if (not isGovernor(caller) and caller != subject) return #Err("Name owner required");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(e)) return #Err(e) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
      try {
        await admitAccount(caller); auth(caller);
        if (originalCiphertext.size() == 0 or originalCiphertext.size() > 4096 or ciphertext.size() == 0 or ciphertext.size() > 4096) return #Err("Bounded saved name bytes required");
        let original = pii_records.find(func r = r.pii_id == subject.toText() and r.field_id == "display_name") ?? return #Err("Original private name required");
        if (original.domain_owner != subject or original.master_key_id != vetkeySchemeId() or original.ciphertext != originalCiphertext) return #Err("Original name changed; retain lifecycle lock");
        let generation = app_admin_name_generation;
        switch (appAdminCopy(subject.toText())) {
          case (?copy) {
            if (copy.domain_owner != subject) return #Err("Admin-name copy binding changed");
            if (AppAdminNames.isCurrent(copy.master_key_id, generation)) {
              if (copy.ciphertext != ciphertext) return #Err("Conflicting admin-name copy retained; never replay");
              return #Ok({ generation; copy = ?publicAppAdminCopy(copy) })
            }
          };
          case null {}
        };
        let record : PiiRecord = { original with field_id = AppAdminNames.field(); ciphertext; nonce = []; master_key_id = AppAdminNames.scheme(generation); readers = [] };
        pii_records := pii_records.filter(func r = not (r.pii_id == subject.toText() and AppAdminNames.invalidatedByOriginal(r.field_id))).concat([record]);
        mediaAuthEpoch += 1;
        log_audit(caller, subject.toText(), AppAdminNames.field(), "app_admin_name_refresh", true, "Exact original name generation");
        #Ok({ generation; copy = ?publicAppAdminCopy(record) })
      } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Governor-only rotation does not decrypt, delete or rewrite any name. Old
  // copies temporarily fall back to personal keys and advance on owner sign-in.
  public shared ({ caller }) func rotate_app_admin_name_key(expected : Nat) : async { #Ok : Nat; #Err : Text } {
    auth(caller);
    if (not isGovernor(caller) or privateNameVerifier() == null) return #Err("Configured governor and name identity required");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(e)) return #Err(e) };
    try {
      let next = AppAdminNames.rotate(expected, app_admin_name_generation) ?? return #Err("Admin name key generation changed");
      app_admin_name_generation := next;
      mediaAuthEpoch += 1;
      log_audit(caller, AppAdminNames.piiId(next), "display_name", "app_admin_name_rotate", true, "Rotated shared admin-name generation");
      #Ok(next)
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Current app_admin permission is checked by the pinned identity service
  // before and after ONE derivation for the whole batch. No old-generation or
  // person-specific key is released through this endpoint.
  public shared ({ caller }) func get_private_profile_app_admin_name_vetkey(ids : [Text], scope : PrivateNameScope, transport : Blob) : async { #Ok : AppAdminNameKey; #Err : Text } {
    let releaseEpoch = private_name_release_epoch;
    let generation = app_admin_name_generation;
    if (scope.kind != "app_admin" or scope.resource != "all" or ids.size() == 0 or transport.size() != 48) return #Err("Exact app-admin name audience required");
    if (not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name release fenced or not configured");
    if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
    try {
      let costAttribution = await* pilotAttribution(caller);
      await admitAccount(caller); auth(caller);
      let epoch = mediaAuthEpoch;
      let first = await authorizePrivateNames(caller, ids, scope);
      for (id in ids.values()) {
        let copy = appAdminCopy(id) ?? return #Err("App-admin name copy not backfilled");
        if (copy.domain_owner.toText() != id or not AppAdminNames.isCurrent(copy.master_key_id, generation) or copy.ciphertext.size() == 0 or copy.ciphertext.size() > 4096) return #Err("App-admin name copy is not current")
      };
      let key = await encryptionDeriveKey<system>(ibeIdentity(AppAdminNames.piiId(generation), "display_name"), vetkdContext(), vetkdKeyId<system>(), transport, costAttribution, #admin_names);
      await admitAccount(caller);
      let final = await authorizePrivateNames(caller, ids, scope);
      if (epoch != mediaAuthEpoch or first != final or generation != app_admin_name_generation or not canReleasePrivateName(releaseEpoch, scope)) return #Err("Private-name authorization changed");
      log_audit(caller, AppAdminNames.piiId(generation), "display_name", "app_admin_name_vetkey", true, "One current shared key per PII canister");
      #Ok({ generation; encrypted_key = key })
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  // ==================== Per-club photo key ====================

  // Club photos are IBE-encrypted to ONE identity per club
  // (`clubmedia:<club_id>` U+001F `blob`), so a member derives a single key
  // per club per session instead of one paid derivation per photo. No record
  // is stored: access is decided live by club_domain.is_club_member (or the
  // governor). Fails closed while club_domain_canister is unset or the call
  // errors.
  public query func club_media_lock_version() : async Nat { 1 };

  func validMediaClub(club : Text) : Bool {
    PiiRecoveryWraps.validClub(club)
  };
  func mediaAuthority(club : Text) : ClubMediaAuthority {
    clubMediaAuthorities.get(club) ?? ({ authority = null; revision = 0; move_id = "" })
  };
  // Consensus operator receipt, never browser membership evidence.
  public shared ({ caller }) func read_club_media_authority(club : Text) : async { #Ok : ClubMediaAuthority; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    if (not validMediaClub(club)) return #Err("Invalid club");
    #Ok(mediaAuthority(club))
  };
  public shared ({ caller }) func read_private_media_authority(club : Text) : async { #Ok : { competition : ?Principal; revision : Nat; move_id : Text }; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    #Ok(privateMediaAuthorities.get(club) ?? ({ competition = null; revision = 0; move_id = "" }))
  };
  public shared ({ caller }) func set_private_media_authority(club : Text, competition : ?Principal, move_id : Text, expected : Nat) : async { #Ok : { competition : ?Principal; revision : Nat; move_id : Text }; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not isGovernor(caller)) return #Err("Governor required");
    if (not validMediaClub(club) or not isFenced(club) or move_id == "" or move_id.size() > 128) return #Err("Fenced valid private-media binding required");
    switch (competition) { case (?p) { if (p.equal(Principal.anonymous())) return #Err("Invalid competition authority") }; case null {} };
    let previous = privateMediaAuthorities.get(club) ?? ({ competition = null; revision = 0; move_id = "" });
    if (previous.revision != expected) return #Err("Private media authority revision changed");
    let next = { competition; move_id; revision = previous.revision + 1 };
    privateMediaAuthorities.add(club, next); mediaAuthEpoch += 1; #Ok(next)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  // Only changes authorization. The original canister continues deriving
  // the original IBE identity; no key, ciphertext or PII grants are copied.
  // The operator must independently prove destination/deployment ownership.
  public shared ({ caller }) func set_club_media_authority(
    club : Text, authority : ?Principal, move_id : Text, expected_revision : Nat
  ) : async { #Ok : ClubMediaAuthority; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not isGovernor(caller)) return #Err("Governor required");
    if (not validMediaClub(club) or move_id.size() == 0 or move_id.size() > 128) return #Err("Invalid media authority binding");
    if (not isFenced(club)) return #Err("Club must be fenced before changing media authority");
    switch (authority) { case (?p) { if (p.equal(Principal.anonymous())) return #Err("Invalid authority") }; case null {} };
    let previous = mediaAuthority(club);
    if (previous.revision != expected_revision) return #Err("Media authority revision changed");
    let next = { authority; move_id; revision = previous.revision + 1 };
    clubMediaAuthorities.add(club, next);
    mediaAuthEpoch += 1;
    #Ok(next)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // A trusted device may reuse a protected local key only after an
  // authoritative membership read. This path never derives or returns a key.
  public shared ({ caller }) func read_dev_cached_pii_audience_access(kind : Text, scope : Text) : async Bool {
    if (not piiRecoveryEnabled() or caller.isAnonymous() or scope == "" or scope.size() > 512) return false;
    if (not removalReceiver.enter(caller)) return false;
    try {
      await admitAccount(caller);
      let initial = mediaAuthEpoch;
      let configured = club_domain_canister;
      let allowed = if (kind == "club_media") {
        await* checkDevPhotoMember(caller, scope, configured)
      } else {
        if (kind != "clubchildren" and kind != "teamnames" and kind != "vaultrole") return false;
        let ?id = configured else return false;
        let club : actor { read_has_pii_audience : shared (Principal, Text, Text) -> async Bool } = actor(id.toText());
        await (with timeout = 8) club.read_has_pii_audience(caller, kind, scope)
      };
      allowed and not removalReceiver.denied(caller) and mediaAuthEpoch == initial and configured == club_domain_canister
    } catch (_) { false } finally { removalReceiver.leave(caller) }
  };

  func checkDevPhotoMember(caller : Principal, clubId : Text, configured : ?Principal) : async* Bool {
    if (not validMediaClub(clubId) or isFenced(clubId)) return false;
    let binding = mediaAuthority(clubId);
    let ?id = (switch (binding.authority) { case (?authority) ?authority; case null configured }) else return false;
    let club : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(id.toText());
    let member = await (with timeout = 8) club.read_has_club_membership(caller, clubId);
    member and not isFenced(clubId) and mediaAuthority(clubId) == binding
  };

  type PiiRecoveryNameProof = { ids : [Text]; profile_revision : Nat64 };
  var dev_pii_recovery_wraps : Map.Map<Principal, [PiiRecoveryWraps.Entry]>;

  func authorizePiiRecovery(caller : Principal, scope : PiiRecoveryWraps.Scope, proof : ?PiiRecoveryNameProof) : async* Bool {
    let epoch = mediaAuthEpoch;
    let configured = club_domain_canister;
    let allowed = switch (scope) {
      case (#club_photo(club)) {
        if (proof != null) return false;
        await* checkDevPhotoMember(caller, club, configured)
      };
      case (#club_name(name)) {
        let ?p = proof else return false;
        let release = private_name_release_epoch;
        if (p.ids.size() == 0 or configured != ?name.authority) return false;
        let scope : PrivateNameScope = {
          kind = "club"; authority = name.authority; resource = name.club; profile_revision = p.profile_revision;
        };
        if (not canReleasePrivateName(release, scope)) return false;
        if (directG2ClubNames(scope)) await authorizeDirectG2ClubNames(caller, p.ids, scope)
        else {
          let first = await authorizePrivateNames(caller, p.ids, scope);
          await admitAccount(caller);
          if (first != (await authorizePrivateNames(caller, p.ids, scope))) return false;
        };
        canReleasePrivateName(release, scope) and p.ids.values().all(func id {
          switch (pii_records.find(func row = row.pii_id == id and row.field_id == clubNameField(name.club))) {
            case (?r) r.domain_owner.toText() == id and r.master_key_id == clubNameScheme(name.club);
            case null false;
          }
        })
      };
      case (#own_display_name) {
        proof == null and pii_records.values().any(func row =
          row.pii_id == caller.toText() and row.domain_owner == caller and row.field_id == "display_name" and row.master_key_id == vetkeySchemeId()
        )
      };
    };
    allowed and epoch == mediaAuthEpoch and configured == club_domain_canister and not removalReceiver.denied(caller)
  };

  // Opaque copies are account-owned and confer no access. A read and a write
  // both recheck the exact original audience on its owning PII authority.
  public shared ({ caller }) func read_dev_pii_recovery_wrap(scope : PiiRecoveryWraps.Scope, proof : ?PiiRecoveryNameProof) : async { #Ok : ?Blob; #Err : Text } {
    if (not piiRecoveryEnabled() or caller.isAnonymous() or not PiiRecoveryWraps.valid(scope) or not removalReceiver.enter(caller))
      return #Err("PII recovery unavailable");
    try {
      await admitAccount(caller);
      if (PiiRecoveryWraps.read(dev_pii_recovery_wraps.get(caller) ?? [], scope) == null) return #Ok(null);
      if (not (await* authorizePiiRecovery(caller, scope, proof))) return #Err("PII recovery access denied");
      // Re-read the owner's current slot after all authorization awaits.
      #Ok(PiiRecoveryWraps.read(dev_pii_recovery_wraps.get(caller) ?? [], scope))
    } catch (_) { #Err("PII recovery unavailable") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func save_dev_pii_recovery_wrap(scope : PiiRecoveryWraps.Scope, proof : ?PiiRecoveryNameProof, ciphertext : Blob) : async { #Ok; #Err : Text } {
    if (not piiRecoveryEnabled() or caller.isAnonymous() or ciphertext.size() != PiiRecoveryWraps.ciphertextSize or not PiiRecoveryWraps.valid(scope) or not removalReceiver.enter(caller))
      return #Err("PII recovery unavailable");
    try {
      await admitAccount(caller);
      if (not (await* authorizePiiRecovery(caller, scope, proof))) return #Err("PII recovery access denied");
      let ?next = PiiRecoveryWraps.store(dev_pii_recovery_wraps.get(caller) ?? [], scope, ciphertext) else return #Err("PII recovery storage unavailable");
      dev_pii_recovery_wraps.add(caller, next);
      #Ok
    } catch (_) { #Err("PII recovery unavailable") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func get_club_media_vetkey(
    club_id : Text,
    transport_public_key : Blob
  ) : async { #Ok : Blob; #Err : Text } {
    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not validMediaClub(club_id)) return #Err("Invalid club");
    if (transport_public_key.size() != 48) return #Err("Invalid transport key");
    let costAttribution = await* pilotAttribution(caller);
    let binding = mediaAuthority(club_id);
    let configured = club_domain_canister;
    let epoch = mediaAuthEpoch;
    let authority = switch (binding.authority) { case (?p) ?p; case null configured };
    let unchanged = func() : Bool {
      not isFenced(club_id) and mediaAuthEpoch == epoch and mediaAuthority(club_id) == binding and club_domain_canister == configured
    };
    var allowed = isGovernor(caller);
    if (not allowed) {
      switch (authority) {
        case null {};
        case (?cid) {
          let clubDomain : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor (Principal.toText(cid));
          try { allowed := await (with timeout = 10) clubDomain.read_has_club_membership(caller, club_id) } catch (_) {};
        };
      };
    };
    if (not unchanged()) return #Err("Media authority or transfer fence changed");
    let pii_id = "clubmedia:" # club_id;
    log_audit(caller, pii_id, "blob", "vetkey_derive", allowed, "Club media vetKey derivation");
    if (not allowed) return #Err("Not a member of this club");
    let encryptedKey = await encryptionDeriveKey<system>(
      ibeIdentity(pii_id, "blob"), vetkdContext(), vetkdKeyId<system>(), transport_public_key, costAttribution, #club_photos
    );
    await admitAccount(caller);
    if (not isGovernor(caller)) {
      let cid = switch (authority) { case null return #Err("Club authority unavailable"); case (?id) id };
      let clubDomain : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(cid.toText());
      let member = try { await (with timeout = 10) clubDomain.read_has_club_membership(caller, club_id) } catch (_) { false };
      if (not member) return #Err("Club membership changed");
    };
    await admitAccount(caller);
    if (not unchanged()) return #Err("Media authority or transfer fence changed");
    #Ok(encryptedKey)
  
    } finally { removalReceiver.leave(caller) };
  };

  // Shared audience keys for children's names (club), guest/fill-in/POTM
  // names (team) and role-restricted Vault files. The club service decides
  // membership; checked before derivation and again after it.
  public shared ({ caller }) func get_shared_audience_vetkey(
    kind : Text, scope : Text, transport_public_key : Blob
  ) : async { #Ok : Blob; #Err : Text } {
    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    let prefix = if (kind == "clubchildren") "clubchildren:" else if (kind == "teamnames") "teamnames:" else if (kind == "vaultrole") "vaultrole:" else return #Err("Invalid audience");
    if (scope == "" or scope.size() > 512) return #Err("Invalid audience scope");
    if (transport_public_key.size() != 48) return #Err("Invalid transport key");
    let costAttribution = await* pilotAttribution(caller);
    let configured = club_domain_canister;
    let cid = switch (configured) { case (?id) id; case null return #Err("Club authority unavailable") };
    let clubDomain : actor { read_has_pii_audience : shared (Principal, Text, Text) -> async Bool } = actor (cid.toText());
    let ask = func() : async Bool {
      if (isGovernor(caller)) return true;
      try { await (with timeout = 10) clubDomain.read_has_pii_audience(caller, kind, scope) } catch (_) { false }
    };
    let pii_id = prefix # scope;
    let allowed = await ask();
    log_audit(caller, pii_id, "shared", "vetkey_derive", allowed, "Shared audience vetKey derivation");
    if (not allowed or club_domain_canister != configured) return #Err("Not in this audience");
    let encryptedKey = await encryptionDeriveKey<system>(
      ibeIdentity(pii_id, "shared"), vetkdContext(), vetkdKeyId<system>(), transport_public_key, costAttribution, if (kind == "vaultrole") #private_media else #scoped_names
    );
    await admitAccount(caller);
    if (not (await ask())) return #Err("Audience membership changed");
    if (club_domain_canister != configured) return #Err("Club authority changed");
    #Ok(encryptedKey)
    } finally { removalReceiver.leave(caller) };
  };


  transient let prodDm = OpenCloudDmAuthorities.isProdPii(Principal.fromActor(this));
  transient let dmMessagingAuthority : ?Principal = switch (OpenCloudDmAuthorities.messagingFor(Principal.fromActor(this))) {
    case (?authority) {
      let identity = if (prodDm) OpenCloudDmAuthorities.prodIdentity() else DevDmAuthorities.identity();
      if (accountAdmissionEnabled and accountAdmissionAuthority == ?identity
        and (if (prodDm) Runtime.envVar<system>("IGNITE_DM_VETKEYS_PROD") == ?"1"
          else Runtime.envVar<system>("IGNITE_DM_VETKEYS_DEV") == ?"1")
        and Runtime.envVar<system>("IGNITE_DM_MESSAGING_AUTHORITY") == ?authority.toText()) ?authority else null
    };
    case null null;
  };

  public shared ({ caller }) func get_dm_vetkey_public_key() : async { #Ok : Blob; #Err : Text } {
    if (dmMessagingAuthority == null or caller.isAnonymous()) return #Err("DM vetKeys disabled");
    try {
      await admitAccount(caller);
      #Ok(await encryptionPublicKey<system>(null, VetKeysDmScope.context(), vetkdKeyId<system>()))
    } catch (_) { #Err("DM verification key unavailable") }
  };

  transient let threadVetKeysEnabled = dmMessagingAuthority != null and (if (prodDm)
    Runtime.envVar<system>("IGNITE_CHAT_VETKEYS_PROD") == ?"1"
    else Runtime.envVar<system>("IGNITE_CHAT_VETKEYS_DEV") == ?"1");
  transient let prodPiiRecoveryEnabled = prodDm and threadVetKeysEnabled and
    Runtime.envVar<system>("IGNITE_PII_RECOVERY_PROD") == ?"1";
  func piiRecoveryEnabled() : Bool { isDevCostPilotAuthority() or prodPiiRecoveryEnabled };
  func piiRecoveryRootEnabled() : Bool {
    isDevAccountUnlockAuthority() or
      (prodPiiRecoveryEnabled and Principal.fromActor(this) == OpenCloudDmAuthorities.prodRecoveryRoot())
  };
  var dev_thread_recovery_wraps : Map.Map<Principal, [(Text, Blob)]>;

  public shared ({ caller }) func get_thread_vetkey_public_key() : async { #Ok : Blob; #Err : Text } {
    if (not threadVetKeysEnabled or caller.isAnonymous()) return #Err("Encrypted thread keys unavailable");
    try {
      await admitAccount(caller);
      #Ok(await encryptionPublicKey<system>(null, ThreadVetKeys.context(), vetkdKeyId<system>()))
    } catch (_) { #Err("Thread verification key unavailable") }
  };

  func authorizeThreadKey(caller : Principal, authority : Principal, id : Text, epoch : Nat64) : async* Bool {
    let messaging : actor { authorize_thread_vetkey : shared (Principal, Text, Nat64) -> async Bool } = actor(authority.toText());
    try { await (with timeout = 10) messaging.authorize_thread_vetkey(caller, id, epoch) } catch (_) { false }
  };

  public shared ({ caller }) func get_thread_vetkey(authority : Principal, id : Text, epoch : Nat64, transport : Blob) : async { #Ok : Blob; #Err : Text } {
    if (not threadVetKeysEnabled or dmMessagingAuthority != ?authority or caller.isAnonymous() or transport.size() != 48)
      return #Err("Thread key access denied");
    let ?input = ThreadVetKeys.input(authority, id, epoch) else return #Err("Invalid encrypted thread scope");
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let attribution = await* pilotAttribution(caller);
      if (not (await* authorizeThreadKey(caller, authority, id, epoch))) return #Err("Thread key access denied");
      let encrypted = await encryptionDeriveKey<system>(input, ThreadVetKeys.context(), vetkdKeyId<system>(), transport, attribution, #thread);
      await admitAccount(caller);
      if (not (await* authorizeThreadKey(caller, authority, id, epoch)) or removalReceiver.denied(caller)) return #Err("Thread key access changed");
      #Ok(encrypted)
    } catch (_) { #Err("Thread key service unavailable") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_thread_key_copy(authority : Principal, id : Text, epoch : Nat64) : async { #Ok : ?Blob; #Err : Text } {
    if (prodDm and not prodPiiRecoveryEnabled) return #Err("Thread key recovery disabled");
    if (not threadVetKeysEnabled or dmMessagingAuthority != ?authority or caller.isAnonymous() or not removalReceiver.enter(caller))
      return #Err("Thread key copy access denied");
    try {
      let ?input = ThreadVetKeys.input(authority, id, epoch) else return #Err("Invalid encrypted thread scope");
      let ?slot = Text.decodeUtf8(input) else return #Err("Invalid encrypted thread scope");
      if (not (dev_thread_recovery_wraps.get(caller) ?? []).any(func (key, _) = key == slot)) return #Ok(null);
      await admitAccount(caller);
      if (not (await* authorizeThreadKey(caller, authority, id, epoch)) or removalReceiver.denied(caller)) return #Err("Thread key copy access denied");
      let found = (dev_thread_recovery_wraps.get(caller) ?? []).find(func (key, _) = key == slot);
      #Ok(switch (found) { case (?(_, bytes)) ?bytes; case null null })
    } catch (_) { #Err("Thread key copy unavailable") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func save_thread_key_copy(authority : Principal, id : Text, epoch : Nat64, ciphertext : Blob) : async { #Ok; #Err : Text } {
    if ((prodDm and not prodPiiRecoveryEnabled) or not threadVetKeysEnabled or dmMessagingAuthority != ?authority or caller.isAnonymous() or
        ciphertext.size() != 84 or not removalReceiver.enter(caller)) return #Err("Thread key copy access denied");
    try {
      let ?input = ThreadVetKeys.input(authority, id, epoch) else return #Err("Invalid encrypted thread scope");
      let ?slot = Text.decodeUtf8(input) else return #Err("Invalid encrypted thread scope");
      await admitAccount(caller);
      if (not (await* authorizeThreadKey(caller, authority, id, epoch)) or removalReceiver.denied(caller)) return #Err("Thread key copy access denied");
      let old = (dev_thread_recovery_wraps.get(caller) ?? []).filter(func (key, _) = key != slot);
      let retained = if (old.size() < 128) old else old.sliceToArray(Nat.sub(old.size(), 127), old.size());
      dev_thread_recovery_wraps.add(caller, retained.concat([(slot, ciphertext)]));
      #Ok
    } catch (_) { #Err("Thread key copy unavailable") } finally { removalReceiver.leave(caller) }
  };

  // Only the exact same-environment messaging service can authorize a conversation key.
  public shared ({ caller }) func get_dm_vetkey(authority : Principal, conversation : Text, transport : Blob) : async { #Ok : Blob; #Err : Text } {
    if (dmMessagingAuthority != ?authority or caller.isAnonymous() or transport.size() != 48) return #Err("DM key access denied");
    let ?input = VetKeysDmScope.input(authority, conversation) else return #Err("Invalid DM scope");
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      let messaging : actor { authorize_dm_vetkey : shared (Principal, Text) -> async Bool } = actor(Principal.toText(authority));
      await admitAccount(caller);
      let costAttribution = await* pilotAttribution(caller);
      if (not (await (with timeout = 10) messaging.authorize_dm_vetkey(caller, conversation))) return #Err("DM key access denied");
      let encrypted = await encryptionDeriveKey<system>(input, VetKeysDmScope.context(), vetkdKeyId<system>(), transport, costAttribution, #direct_message);
      await admitAccount(caller);
      if (not (await (with timeout = 10) messaging.authorize_dm_vetkey(caller, conversation)) or removalReceiver.denied(caller)) return #Err("DM key access changed");
      #Ok(encrypted)
    } catch (_) { #Err("DM key service unavailable") } finally { removalReceiver.leave(caller) }
  };

  type EncryptionUnlockProof = {
    revision : Nat64; generation : Nat64; device : Blob; counter : Nat64; expires_at : Nat64; signature : Blob;
  };
  type EncryptionUnlockLease = {
    account_id : Text; account_version : Nat64; revision : Nat64; pilot_revision : Nat64; expires_at : Nat64;
  };

  func isDevAccountUnlockAuthority() : Bool {
    isDevCostPilotAuthority() and Principal.fromActor(this).toText() == "ekzhk-jaaaa-aaac5-aadya-cai"
  };

  func accountUnlockContext() : Blob = "ignite-opencloud-dev-account-unlock-v1";

  public shared ({ caller }) func get_account_unlock_verification_key() : async { #Ok : Blob; #Err : Text } {
    if (not isDevAccountUnlockAuthority() or caller.isAnonymous()) return #Err("DEV account unlock unavailable");
    try {
      await admitAccount(caller);
      #Ok(await encryptionPublicKey<system>(null, accountUnlockContext(), vetkdKeyId<system>()))
    } catch (_) { #Err("DEV account verification key unavailable") }
  };

  func dmSignInContext() : Blob = "ignite-opencloud-dev-dm-sign-in-v1";

  func piiRecoveryContext() : Blob =
    if (prodDm) "ignite-opencloud-prod-pii-recovery-v1" else "ignite-opencloud-dev-pii-recovery-v1";

  public shared ({ caller }) func get_dev_pii_recovery_public_key() : async { #Ok : Blob; #Err : Text } {
    if (not piiRecoveryRootEnabled() or caller.isAnonymous()) return #Err("PII recovery unavailable");
    try {
      await admitAccount(caller);
      let key = await encryptionPublicKey<system>(null, piiRecoveryContext(), vetkdKeyId<system>());
      await admitAccount(caller);
      #Ok(key)
    } catch (_) { #Err("PII recovery verification key unavailable") }
  };

  // The transport can request only the authenticated caller's PII recovery
  // key. Conversation wrapping keys use a separate derivation context.
  public shared ({ caller }) func get_dev_pii_recovery_vetkey(transport : Blob) : async { #Ok : Blob; #Err : Text } {
    if (not piiRecoveryRootEnabled() or caller.isAnonymous() or transport.size() != 48 or not removalReceiver.enter(caller))
      return #Err("PII recovery unavailable");
    try {
      await admitAccount(caller);
      let attribution = await* pilotAttribution(caller);
      if (removalReceiver.denied(caller)) return #Err("PII recovery unavailable");
      let input = Text.encodeUtf8(caller.toText() # "\u{1f}1");
      let key = await encryptionDeriveKey<system>(input, piiRecoveryContext(), vetkdKeyId<system>(), transport, attribution, #account_unlock);
      await admitAccount(caller);
      #Ok(key)
    } catch (_) { #Err("PII recovery unavailable") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func get_dm_sign_in_public_key() : async { #Ok : Blob; #Err : Text } {
    if (not isDevAccountUnlockAuthority() or dmMessagingAuthority == null or caller.isAnonymous()) return #Err("DM sign-in key unavailable");
    try {
      await admitAccount(caller);
      #Ok(await encryptionPublicKey<system>(null, dmSignInContext(), vetkdKeyId<system>()))
    } catch (_) { #Err("DM sign-in verification key unavailable") }
  };

  // The caller can request only their own DM wrapping key. Messaging
  // separately authorizes and returns only the caller's conversation wrap.
  public shared ({ caller }) func get_dm_sign_in_vetkey(transport : Blob) : async { #Ok : Blob; #Err : Text } {
    if (not isDevAccountUnlockAuthority() or dmMessagingAuthority == null or caller.isAnonymous() or transport.size() != 48)
      return #Err("DM sign-in key unavailable");
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let attribution = await* pilotAttribution(caller);
      if (removalReceiver.denied(caller)) return #Err("Account fenced");
      let input = Text.encodeUtf8(caller.toText() # "\u{1f}1");
      let key = await encryptionDeriveKey<system>(input, dmSignInContext(), vetkdKeyId<system>(), transport, attribution, #direct_message);
      await admitAccount(caller);
      #Ok(key)
    } catch (_) { #Err("DM sign-in key unavailable") } finally { removalReceiver.leave(caller) }
  };

  // A device proof covers this exact fresh transport key, account generation,
  // and counter. The pinned identity service consumes it before the paid call
  // and rechecks the lease after the derivation. No privileged bypass.
  public shared ({ caller }) func get_account_unlock_vetkey(transport : Blob, proof : EncryptionUnlockProof) : async { #Ok : { encrypted_key : Blob; account_id : Text }; #Err : Text } {
    if (not isDevAccountUnlockAuthority() or caller.isAnonymous() or transport.size() != 48 or proof.device.size() != 32 or proof.signature.size() != 64) {
      return #Err("DEV account unlock unavailable");
    };
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      let identity : actor {
        consume_encryption_unlock : shared (Principal, Blob, EncryptionUnlockProof) -> async { #Ok : EncryptionUnlockLease; #Err : Text };
        confirm_encryption_unlock : shared (Principal, EncryptionUnlockLease) -> async { #Ok; #Err : Text };
      } = actor(DevDmAuthorities.identity().toText());
      await admitAccount(caller);
      let attribution = await* pilotAttribution(caller);
      let lease = switch (await (with timeout = 10) identity.consume_encryption_unlock(caller, transport, proof)) {
        case (#Ok(value)) value;
        case (#Err(_)) return #Err("Account unlock proof refused");
      };
      let input = Text.encodeUtf8(lease.account_id # "\u{1f}" # Nat64.toText(proof.generation));
      let encrypted_key = await encryptionDeriveKey<system>(input, accountUnlockContext(), vetkdKeyId<system>(), transport, attribution, #account_unlock);
      await admitAccount(caller);
      switch (await (with timeout = 10) identity.confirm_encryption_unlock(caller, lease)) {
        case (#Err(_)) return #Err("Account unlock authorization changed");
        case (#Ok) {};
      };
      if (removalReceiver.denied(caller)) return #Err("Account unlock authorization changed");
      #Ok({ encrypted_key; account_id = lease.account_id })
    } catch (_) { #Err("DEV account unlock unavailable") } finally { removalReceiver.leave(caller) }
  };

  // ==================== Public Methods ====================

  public shared ({ caller }) func transfer_governorship(new_governor : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Only governor can transfer governorship");
    if (new_governor.equal(Principal.anonymous())) return #Err("New governor cannot be anonymous");
    mediaAuthEpoch += 1;
    governor := new_governor;
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Stores a client-encrypted PII field. The caller encrypts offline (IBE
  // under the canister's derived public key, identity = pii_id ++ SEP ++
  // field_id) — the canister never sees plaintext and holds no keys. The
  // legacy nonce/master_key_id fields are kept for record-shape stability
  // and set to empty / the vetKeys scheme marker.
  public shared ({ caller }) func register_pii(
    pii_id : Text,
    field_id : Text,
    ciphertext : [Nat8],
    domain_owner : Principal
  ) : async { #Ok : EncryptedPii; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);

    if (pii_id == "" or field_id == "") {
      return #Err("Invalid pii_id or field_id");
    };
    if (reservedMediaIdentity(pii_id, field_id)) return #Err("Reserved or invalid PII identity");
    if (domain_owner.equal(Principal.anonymous())) {
      return #Err("Invalid domain owner");
    };
    if (not isGovernor(caller) and not caller.equal(domain_owner)) {
      return #Err("Domain owner authorization required");
    };
    switch (pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id)) {
      case (?existing) {
        if (not isGovernor(caller) and not caller.equal(existing.domain_owner)) return #Err("Existing domain owner authorization required");
      };
      case null {};
    };

    let now = now_ns();

    let record : PiiRecord = {
      pii_id = pii_id;
      field_id = field_id;
      ciphertext = ciphertext;
      nonce = [];
      master_key_id = vetkeySchemeId();
      created_at = now;
      last_accessed = now;
      access_count = 0;
      domain_owner = domain_owner;
      readers = [];
    };

    // Remove existing if any, then append
    mediaAuthEpoch += 1;
    pii_records := Array.filter<PiiRecord>(pii_records, func(r) {
      not (r.pii_id == pii_id and (r.field_id == field_id or (field_id == "display_name" and (Text.startsWith(r.field_id, #text "club_display_name:") or AppAdminNames.invalidatedByOriginal(r.field_id)))))
    }).concat([record]);

    log_audit(caller, pii_id, field_id, "register", true, "PII Registration");

    #Ok({
      pii_id = pii_id;
      field_id = field_id;
      ciphertext = ciphertext;
      nonce = [];
      master_key_id = vetkeySchemeId();
    })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Batch read of encrypted PII fields. The canister returns ciphertext only
  // — decryption happens client-side with the reader's vetKey. Records the
  // caller cannot read are omitted rather than failing the whole batch;
  // every attempt is audited. Does not bump access_count/last_accessed.
  public shared ({ caller }) func get_encrypted_pii_batch(
    pii_ids : [Text],
    field_id : Text,
    operation : Text,
    purpose : Text
  ) : async { #Ok : [EncryptedPii]; #Err : Text } {
    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (pii_ids.size() > 100) return #Err("Batch too large");
    if (pii_ids.any(func(id) = reservedMediaIdentity(id, field_id))) return #Err("Reserved or invalid PII identity");
    let epoch = mediaAuthEpoch;
    // A directly owned set of exact child-name records needs no unrelated
    // club-staff, competition or team-audience check: the owner is already
    // authorized by can_read. For any mixed/unowned/missing record, perform
    // the complete existing external authority chain (fail closed).
    let ownerChildNames = ownsEveryRequestedChildName(caller, pii_ids, field_id);
    let allowedClubs = if (ownerChildNames) [] else await resolveAllowedClubs(caller, pii_ids, field_id);
    let allowedCompetitions = if (ownerChildNames) [] else await resolveAllowedCompetitions(caller, pii_ids, field_id);
    let teamChildNames = if (ownerChildNames) [] else await verifiedTeamChildNames(caller, pii_ids, field_id);
    if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
    var out : [EncryptedPii] = [];
    for (pii_id in pii_ids.values()) {
      switch (pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id)) {
        case (?r) {
          let direct = await directRead(caller, r);
          if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
          let allowed = direct or canReadViaClub(r, allowedClubs) or canReadViaCompetition(r, allowedCompetitions) or teamChildNames.any(func(id) = id == pii_id);
          log_audit(caller, pii_id, field_id, operation, allowed, purpose);
          if (allowed) {
            out := out.concat([{
              pii_id = r.pii_id;
              field_id = r.field_id;
              ciphertext = r.ciphertext;
              nonce = r.nonce;
              master_key_id = r.master_key_id;
            }]);
          };
        };
        case null {
          log_audit(caller, pii_id, field_id, operation, false, purpose);
        };
      };
    };
    await admitAccount(caller);
    // An in-flight team removal/revocation must not release ciphertext after
    // the viewer loses access. The verifier rechecks the authoritative ACL.
    if (teamChildNames.size() > 0 and (await verifiedTeamChildNames(caller, pii_ids, field_id)) != teamChildNames)
      return #Err("Team child-name authorization changed");
    if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
    #Ok(out)
  
    } finally { removalReceiver.leave(caller) };
  };

  // Grants a reader read access to a record. The caller must be the
  // governor, the record's domain owner, OR a verified guardian of the
  // child (pii_id) — self-registered via add_guardian_relationship. This
  // lets a verified guardian extend read access (e.g. to a co-guardian)
  // without needing domain-owner rights over the whole id space.
  public shared ({ caller }) func grant_pii_read(pii_id : Text, field_id : Text, reader : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (reader.equal(Principal.anonymous())) return #Err("Invalid reader");
    switch (pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id)) {
      case null { #Err("PII not found") };
      case (?r) {
        let epoch = mediaAuthEpoch;
        let authorized = isGovernor(caller) or caller.equal(r.domain_owner) or (isVerifiedGuardian(caller, pii_id) and (await currentGuardian(caller, pii_id)));
        if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
        if (not authorized) return #Err("Domain owner or verified guardian authorization required");
        if (not r.readers.any(func(p) = p.equal(reader))) {
          mediaAuthEpoch += 1;
          pii_records := pii_records.map(func(rec) = if (rec.pii_id == pii_id and rec.field_id == field_id) { { rec with readers = rec.readers.concat([reader]) } } else { rec });
        };
        log_audit(caller, pii_id, field_id, "grant_read", true, "Reader access granted");
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Registers a verified guardian relationship: `guardian` may thereafter
  // read all PII records with pii_id == child_id via can_read, and grant
  // reads on that child's records via grant_pii_read. Callable by the
  // governor for any guardian, or by a principal registering themself as a
  // guardian (self-registration — a caller can never claim guardianship on
  // another principal's behalf).
  public shared ({ caller }) func add_guardian_relationship(guardian : Principal, child_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (guardian.equal(Principal.anonymous())) return #Err("Invalid guardian");
    if (child_id == "") return #Err("Invalid child_id");
    if (not isGovernor(caller) and not caller.equal(guardian)) {
      return #Err("Only the governor or the guardian themself may register this relationship");
    };
    let epoch = mediaAuthEpoch;
    if (not isGovernor(caller) and not (await currentGuardian(guardian, child_id))) return #Err("Verified guardian relationship required");
    if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
    let existing = guardian_relationships.find(func(g) = g.guardian.equal(guardian));
    switch (existing) {
      case (?g) {
        if (not g.children.any(func(c) = c == child_id)) {
          mediaAuthEpoch += 1;
          guardian_relationships := guardian_relationships.map(func(rec) = if (rec.guardian.equal(guardian)) { { rec with children = rec.children.concat([child_id]) } } else { rec });
        };
      };
      case null {
        mediaAuthEpoch += 1;
        guardian_relationships := guardian_relationships.concat([{ guardian = guardian; children = [child_id] }]);
      };
    };
    log_audit(caller, child_id, "guardian_relationship", "add", true, "Guardian relationship registered");
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Removes a guardian relationship. Callable by the governor, or by the
  // guardian themself (a guardian may always revoke their own standing
  // link, e.g. after a custody change).
  public shared ({ caller }) func remove_guardian_relationship(guardian : Principal, child_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller) and not caller.equal(guardian)) {
      return #Err("Only the governor or the guardian themself may remove this relationship");
    };
    mediaAuthEpoch += 1;
    guardian_relationships := Array.filter<GuardianRelationship>(
      guardian_relationships.map(func(g) = if (g.guardian.equal(guardian)) { { g with children = g.children.filter(func(c) = c != child_id) } } else { g }),
      func(g) = g.children.size() > 0
    );
    // Drop the display-only label when the guardian has no children left.
    if (not guardian_relationships.any(func(g) = g.guardian.equal(guardian))) {
      guardianLabels := guardianLabels.filter(func(l) = not l.guardian.equal(guardian));
    };
    log_audit(caller, child_id, "guardian_relationship", "remove", true, "Guardian relationship removed");
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Lists the pii_ids (children) the caller is a verified guardian of.
  public composite query ({ caller }) func my_guardian_children() : async [Text] {
    denyLegacyAccountQuery();
    auth(caller);
    let id = switch (club_domain_canister) { case null return []; case (?id) id };
    let service : actor { has_child_guardian : shared query (Principal, Text) -> async Bool } = actor(id.toText());
    let candidates = switch (guardian_relationships.find(func(g) = g.guardian.equal(caller))) { case (?g) g.children; case null [] };
    var out : [Text] = [];
    for (child in candidates.values()) {
      let allowed = try { await service.has_child_guardian(caller, child) } catch (_) { false };
      if (allowed and club_domain_canister == ?id) out := out.concat([child]);
    };
    out
  };

  public shared ({ caller }) func revoke_pii_read(pii_id : Text, field_id : Text, reader : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    switch (pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id)) {
      case null { #Err("PII not found") };
      case (?r) {
        if (not isGovernor(caller) and not caller.equal(r.domain_owner)) return #Err("Domain owner authorization required");
        mediaAuthEpoch += 1;
        pii_records := pii_records.map(func(rec) = if (rec.pii_id == pii_id and rec.field_id == field_id) { { rec with readers = rec.readers.filter(func(p) = not p.equal(reader)) } } else { rec });
        log_audit(caller, pii_id, field_id, "revoke_read", true, "Reader access revoked");
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Sets the club_domain canister used to verify club membership for
  // club-scoped read grants. Governor only; must be called by the deploy
  // script after all canisters are created.
  public shared ({ caller }) func set_club_domain_canister(canister : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    if (canister.equal(Principal.anonymous())) return #Err("Invalid canister");
    club_domain_canister := ?canister;
    mediaAuthEpoch += 1;
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func set_competition_domain_canister(canister : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    if (canister.equal(Principal.anonymous())) return #Err("Invalid canister");
    mediaAuthEpoch += 1;
    competition_domain_canister := ?canister;
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func grant_pii_read_competition(pii_id : Text, field_id : Text, competition_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (field_id != "blob" or competition_id == "" or competition_id.size() > 128) return #Err("Invalid competition grant");
    switch (pii_records.find(func(record) = record.pii_id == pii_id and record.field_id == field_id)) {
      case null { #Err("PII not found") };
      case (?record) {
        if (not isGovernor(caller) and not caller.equal(record.domain_owner)) return #Err("Domain owner authorization required");
        let canister = switch (competition_domain_canister) {
          case null { return #Err("competition_domain canister not configured") };
          case (?value) value;
        };
        let competitionDomain : actor {
          get_vault_access : shared (Text, Principal) -> async { #Ok : { club_id : Text; is_member : Bool; can_manage : Bool }; #Err : Text };
        } = actor (Principal.toText(canister));
        let epoch = mediaAuthEpoch;
        let access = try {
          await competitionDomain.get_vault_access(competition_id, caller)
        } catch (_) {
          return #Err("Competition authorization unavailable");
        };
        if (epoch != mediaAuthEpoch) return #Err("PII authorization changed");
        let organizer = switch (access) {
          case (#Err(_)) { return #Err("Competition authorization unavailable") };
          case (#Ok(value)) {
            if (not value.can_manage) return #Err("Competition admin required");
            value.club_id
          };
        };
        let prefix = "clubs/" # organizer # "/competitions/" # competition_id # "/";
        if (not Text.startsWith(pii_id, #text prefix)) return #Err("PII record is outside the competition vault");
        if (not competition_read_grants.any(func(grant) = grant.pii_id == pii_id and grant.field_id == field_id and grant.competition_id == competition_id)) {
          mediaAuthEpoch += 1;
          competition_read_grants := competition_read_grants.concat([{ pii_id; field_id; competition_id }]);
        };
        log_audit(caller, pii_id, field_id, "grant_read_competition", true, "Competition vault grant created");
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func revoke_pii_read_competition(pii_id : Text, field_id : Text, competition_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    switch (pii_records.find(func(record) = record.pii_id == pii_id and record.field_id == field_id)) {
      case null { #Err("PII not found") };
      case (?record) {
        if (not isGovernor(caller) and not caller.equal(record.domain_owner)) return #Err("Domain owner authorization required");
        mediaAuthEpoch += 1;
        competition_read_grants := competition_read_grants.filter(func(grant) = not (grant.pii_id == pii_id and grant.field_id == field_id and grant.competition_id == competition_id));
        log_audit(caller, pii_id, field_id, "revoke_read_competition", true, "Competition vault grant revoked");
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Grants every member of `club_id` (verified via club_domain at read
  // time) read access to one record — e.g. a child's name so coaches can
  // render event rosters. Governor or the record's domain owner only.
  public shared ({ caller }) func grant_pii_read_club(pii_id : Text, field_id : Text, club_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (club_id == "") return #Err("Invalid club_id");
    switch (pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id)) {
      case null { #Err("PII not found") };
      case (?r) {
        if (not isGovernor(caller) and not caller.equal(r.domain_owner)) return #Err("Domain owner authorization required");
        if (not club_read_grants.any(func(g) = g.pii_id == pii_id and g.field_id == field_id and g.club_id == club_id)) {
          mediaAuthEpoch += 1;
          club_read_grants := club_read_grants.concat([{ pii_id; field_id; club_id }]);
        };
        log_audit(caller, pii_id, field_id, "grant_read_club", true, "Club read access granted");
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Removes a club-scoped read grant. Governor or domain owner only.
  public shared ({ caller }) func revoke_pii_read_club(pii_id : Text, field_id : Text, club_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id)) {
      case null { #Err("PII not found") };
      case (?r) {
        if (not isGovernor(caller) and not caller.equal(r.domain_owner)) return #Err("Domain owner authorization required");
        mediaAuthEpoch += 1;
        club_read_grants := club_read_grants.filter(func(g) = not (g.pii_id == pii_id and g.field_id == field_id and g.club_id == club_id));
        log_audit(caller, pii_id, field_id, "revoke_read_club", true, "Club read access revoked");
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Removes every club-scoped read grant for a permanently deleted club.
  // Called by club_domain's permanent-delete / 30-day auto-purge fan-out;
  // only the configured club_domain canister may call (fail-closed while
  // unset). The encrypted records themselves stay — they are parent- or
  // event-creator-owned, not club-owned — but without a grant no club
  // member can ever derive a vetKey for them again.
  public shared ({ caller }) func purge_club_grants(club_id : Text) : async { #Ok : Nat32; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    switch (club_domain_canister) {
      case null { return #Err("club_domain canister not configured") };
      case (?c) { if (not c.equal(caller)) return #Err("club_domain only") };
    };
    if (club_id == "") return #Err("Invalid club_id");
    let before = club_read_grants.size();
    mediaAuthEpoch += 1;
    club_read_grants := club_read_grants.filter(func(g) = g.club_id != club_id);
    pii_records := pii_records.filter(func r = r.field_id != clubNameField(club_id));
    privateMediaAuthorities.remove(club_id);
    // Permanent deletion is not a transfer: neither authority may survive
    // identifier reuse. Existing owner records remain independently owned.
    clubMediaAuthorities.remove(club_id);
    log_audit(caller, club_id, "*", "purge_club_grants", true, "Club read grants purged for deleted club");
    #Ok(Nat.toNat32(before - club_read_grants.size()))
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func delete_pii(
    pii_id : Text,
    field_id : Text
  ) : async { #Ok : PiiDeleteResult; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);

    let match_record = pii_records.find(func(r) = r.pii_id == pii_id and r.field_id == field_id);
    switch (match_record) {
      case (?r) {
        if (not isGovernor(caller) and not caller.equal(r.domain_owner)) {
          log_audit(caller, pii_id, field_id, "delete", false, "Cryptographic erasure");
          return #Err("Access denied: cannot delete PII");
        };

        // Remove the record (cryptographic erasure)
        mediaAuthEpoch += 1;
        pii_records := Array.filter<PiiRecord>(pii_records, func(rec) {
          not (rec.pii_id == pii_id and (rec.field_id == field_id or (field_id == "display_name" and (Text.startsWith(rec.field_id, #text "club_display_name:") or AppAdminNames.invalidatedByOriginal(rec.field_id)))))
        });

        let now = now_ns();
        log_audit(caller, pii_id, field_id, "delete", true, "Cryptographic erasure");

        #Ok({
          shredded_at = now;
          key_destroyed = true;
        })
      };
      case null {
        #Err("PII record not found")
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared query ({ caller }) func audit_access(filter : AuditFilter) : async [AuditRecord] {
    denyLegacyAccountQuery();
    auth(caller);
    if (not isGovernor(caller)) Runtime.trap("Governor only");

    Array.filter<AuditRecord>(audit_log, func(record) {
      let principal_match = switch (filter.opt_principal) {
        case (?p) { record.requesting_principal.equal(p) };
        case null { true };
      };
      let field_match = switch (filter.opt_field_id) {
        case (?f) { record.field_id == f };
        case null { true };
      };
      let pii_match = switch (filter.opt_pii_id) {
        case (?pii) { record.pii_id == pii };
        case null { true };
      };
      let time_from_match = switch (filter.opt_from_ts) {
        case (?ts) { record.timestamp >= ts };
        case null { true };
      };
      let time_to_match = switch (filter.opt_to_ts) {
        case (?ts) { record.timestamp <= ts };
        case null { true };
      };
      principal_match and field_match and pii_match and time_from_match and time_to_match
    })
  };

  public shared ({ caller }) func emergency_shutdown() : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) { return #Err("Governor only") };

    // Zeroize state. There are no canister-held keys to destroy — vetKeys
    // live with the subnet — so wiping the records and grants is the
    // complete erasure.
    mediaAuthEpoch += 1;
    pii_records := [];
    versioned_club_names := Map.empty<Principal, [VersionedClubName]>();
    dev_pii_recovery_wraps := Map.empty<Principal, [PiiRecoveryWraps.Entry]>();
    dev_thread_recovery_wraps := Map.empty<Principal, [(Text, Blob)]>();
    audit_log := [];
    mediaAuthEpoch += 1;
    guardian_relationships := [];
    mediaAuthEpoch += 1;
    club_read_grants := [];
    mediaAuthEpoch += 1;
    competition_read_grants := [];

    log_audit(caller, "system", "emergency", "shutdown", true, "Emergency shutdown executed");
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Governor-only: moves every stored reference of one user's sign-in ID (old) to a new one.
  // Any NEW stored principal / principal-text field added to this canister must be added here.
  //
  // Covered: PiiRecord.domain_owner, PiiRecord.readers (array, dedupe on
  // collision), GuardianRelationship.guardian (merges `children` into the
  // NEW row if both old and new already have one), AuditRecord.requesting_principal.
  // Not touched: governor (governor variable itself), club_domain_canister
  // (canister wiring), ClubReadGrant.club_id / PiiRecord.pii_id / field_id /
  // GuardianRelationship.children (content/club ids, not user identities).
  public shared ({ caller }) func rekey_principal(old : Principal, new_principal : Principal, dry_run : Bool) : async { #ok : Nat; #err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    rekeyImpl(caller, old, new_principal, dry_run, false)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  /// DEV only: a sign-in ID reopened as its own new account (identity_access
  /// dev_reopen_moved_principal) cannot save its own name while records keyed by
  /// that ID still belong to the account it was moved to. Remove only those
  /// records (pii_id == subject, owner != subject). Returns the count removed.
  public shared ({ caller }) func dev_release_reopened_sign_in_records(subject : Principal, dry_run : Bool) : async { #ok : Nat; #err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {
      auth(caller);
      if (not isGovernor(caller)) return #err("Forbidden");
      if (Principal.fromActor(this).toText() != "iui5p-aaaaa-aaaal-qxllq-cai") return #err("DEV only");
      if (subject.isAnonymous() or isGovernor(subject)) return #err("Invalid principal");
      let key = subject.toText();
      let stale = pii_records.filter(func(r : PiiRecord) : Bool = r.pii_id == key and not r.domain_owner.equal(subject));
      if (dry_run or stale.size() == 0) return #ok(stale.size());
      pii_records := pii_records.filter(func(r : PiiRecord) : Bool = not (r.pii_id == key and not r.domain_owner.equal(subject)));
      mediaAuthEpoch += 1;
      log_audit(caller, key, "*", "dev_release_reopened_sign_in", true, "DEV reopened sign-in ID");
      #ok(stale.size())
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Same as rekey_principal, but allowed when the new sign-in ID already has data:
  // both IDs' records end up under the new one (keyed duplicates keep the new row).
  public shared ({ caller }) func merge_principal(old : Principal, new_principal : Principal, dry_run : Bool) : async { #ok : Nat; #err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    rekeyImpl(caller, old, new_principal, dry_run, true)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func rekeyImpl(caller : Principal, old : Principal, new : Principal, dry_run : Bool, allowMerge : Bool) : { #ok : Nat; #err : Text } {
    auth(caller);
    if (not isGovernor(caller)) return #err("Forbidden");
    if (private_name_cleanup_receipts.values().any(func saved = saved.receipt.subject == old or saved.receipt.subject == new)) return #err("Name cleanup receipts bind exact identifiers; rekey requires separately verified recovery");
    if (old.equal(Principal.anonymous()) or new.equal(Principal.anonymous())) return #err("Invalid principal");
    if (removalReceiver.denied(old) or removalReceiver.denied(new)) return #err("Removed identity cannot be rekeyed or merged");
    if (old.equal(new)) return #err("old and new principal must differ");
    if (isGovernor(old)) return #err("Cannot rekey the governor");

    // Conflict guard: non-ephemeral records already referencing `new`.
    // (GuardianRelationship is excluded here: both-exist is a merge, not a
    // conflict, per spec.)
    var conflicts = 0;
    conflicts += pii_records.filter(func(r : PiiRecord) : Bool = r.domain_owner.equal(new) or r.readers.any(func(p : Principal) : Bool = p.equal(new))).size();
    conflicts += audit_log.filter(func(a : AuditRecord) : Bool = a.requesting_principal.equal(new)).size();
    if (conflicts > 0 and not allowMerge) return #err("New sign-in ID already has " # Nat.toText(conflicts) # " record(s) in pii_access_control");

    var changed = 0;

    let newPiiRecords = pii_records.map(func(r : PiiRecord) : PiiRecord {
      var out = r;
      var touched = false;
      if (out.domain_owner.equal(old)) { out := { out with domain_owner = new }; touched := true };
      if (out.readers.any(func(p : Principal) : Bool = p.equal(old))) {
        let hasNew = out.readers.any(func(p : Principal) : Bool = p.equal(new));
        var newReaders : [Principal] = [];
        for (p in out.readers.values()) {
          if (p.equal(old)) {
            if (not hasNew and not newReaders.any(func(q : Principal) : Bool = q.equal(new))) { newReaders := newReaders.concat([new]) };
          } else if (not newReaders.any(func(q : Principal) : Bool = q.equal(p))) {
            newReaders := newReaders.concat([p]);
          };
        };
        out := { out with readers = newReaders };
        touched := true;
      };
      if (touched) { changed += 1 };
      out
    });

    let newAuditLog = audit_log.map(func(a : AuditRecord) : AuditRecord {
      if (a.requesting_principal.equal(old)) { changed += 1; { a with requesting_principal = new } } else { a }
    });

    // Guardian relationships: merge `children` into the NEW row if both old
    // and new already exist; otherwise just rename old's guardian to new.
    let oldGuardian = guardian_relationships.find(func(g : GuardianRelationship) : Bool = g.guardian.equal(old));
    let newGuardian = guardian_relationships.find(func(g : GuardianRelationship) : Bool = g.guardian.equal(new));
    let newGuardianRelationships = switch (oldGuardian) {
      case (?og) {
        changed += 1;
        switch (newGuardian) {
          case (?ng) {
            var mergedChildren = ng.children;
            for (c in og.children.values()) {
              if (not mergedChildren.any(func(x : Text) : Bool = x == c)) { mergedChildren := mergedChildren.concat([c]) };
            };
            guardian_relationships
              .filter(func(g : GuardianRelationship) : Bool = not g.guardian.equal(old))
              .map(func(g : GuardianRelationship) : GuardianRelationship = if (g.guardian.equal(new)) { { g with children = mergedChildren } } else { g });
          };
          case null {
            guardian_relationships.map(func(g : GuardianRelationship) : GuardianRelationship = if (g.guardian.equal(old)) { { g with guardian = new } } else { g });
          };
        };
      };
      case null { guardian_relationships };
    };

    // Display-only guardian labels follow the rekey; an existing label on the
    // new principal stays authoritative.
    let newGuardianLabels = switch (guardianLabels.find(func(l : GuardianLabel) : Bool = l.guardian.equal(old))) {
      case (?ol) {
        changed += 1;
        if (guardianLabels.any(func(l : GuardianLabel) : Bool = l.guardian.equal(new))) {
          guardianLabels.filter(func(l : GuardianLabel) : Bool = not l.guardian.equal(old))
        } else {
          guardianLabels.map(func(l : GuardianLabel) : GuardianLabel = if (l.guardian.equal(old)) { { l with guardian = new } } else l)
        };
      };
      case null { guardianLabels };
    };

    if (not dry_run) {
      mediaAuthEpoch += 1;
      pii_records := newPiiRecords;
      versioned_club_names.remove(old);
      dev_pii_recovery_wraps.remove(old);
      dev_thread_recovery_wraps.remove(old);
      audit_log := newAuditLog;
      mediaAuthEpoch += 1;
      guardian_relationships := newGuardianRelationships;
      guardianLabels := newGuardianLabels;
    };

    #ok(changed)
  };

  // Protected consensus reads for the opt-in local account-removal rehearsal.
  public shared ({ caller }) func read_account_my_guardian_children() : async [Text] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    let id = switch (club_domain_canister) { case null return []; case (?id) id };
    let service : actor { read_has_child_guardian : shared (Principal, Text) -> async Bool } = actor(id.toText());
    let candidates = switch (guardian_relationships.find(func(g) = g.guardian.equal(caller))) { case (?g) g.children; case null [] };
    var out : [Text] = [];
    for (child in candidates.values()) {
      let allowed = try { await service.read_has_child_guardian(caller, child) } catch (_) { false };
      if (allowed and club_domain_canister == ?id) out := out.concat([child]);
    };
    out
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_audit_access(filter : AuditFilter) : async [AuditRecord] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) Runtime.trap("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller)) Runtime.trap("Governor only");

    Array.filter<AuditRecord>(audit_log, func(record) {
      let principal_match = switch (filter.opt_principal) {
        case (?p) { record.requesting_principal.equal(p) };
        case null { true };
      };
      let field_match = switch (filter.opt_field_id) {
        case (?f) { record.field_id == f };
        case null { true };
      };
      let pii_match = switch (filter.opt_pii_id) {
        case (?pii) { record.pii_id == pii };
        case null { true };
      };
      let time_from_match = switch (filter.opt_from_ts) {
        case (?ts) { record.timestamp >= ts };
        case null { true };
      };
      let time_to_match = switch (filter.opt_to_ts) {
        case (?ts) { record.timestamp <= ts };
        case null { true };
      };
      principal_match and field_match and pii_match and time_from_match and time_to_match
    })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  
  public shared ({ caller }) func prepare_account_removal(request : RemovalReceiver.Request) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    let fresh = removal_intents.get(request.account_id) == null;
    switch (removalReceiver.prepare(caller, request)) {
      case (#Err(message)) #Err(message);
      case (#Ok) {
        if (fresh) {
          mediaAuthEpoch += 1;
          for (subject in request.subjects.values()) {
            dev_pii_recovery_wraps.remove(subject);
            dev_thread_recovery_wraps.remove(subject);
            versioned_club_names.remove(subject);
          };
        };
        #Ok
      }
    }
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  public shared ({ caller }) func read_account_removal_drain(request : RemovalReceiver.Request) : async { #Ok : RemovalReceiver.Receipt; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    removalReceiver.receipt(caller, request, Principal.fromActor(this), 0)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func seal_account_removal(request : RemovalReceiver.Request) : async { #Ok : RemovalReceiver.Receipt; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    removalReceiver.seal(caller, request, Principal.fromActor(this), 0)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
};
