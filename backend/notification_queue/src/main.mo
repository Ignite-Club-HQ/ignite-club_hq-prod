import ProdRewardAuthorities "../../shared/ProdRewardAuthorities";
import PitchSubPush "../../shared/PitchSubPush";
import RewardEvents "../../shared/RewardEvents";
import AccountAdmission "../../shared/AccountAdmission";
import AccountProtection "../../shared/AccountProtection";
import AccountProtectionEndpoints "../../shared/AccountProtectionEndpoints";
import BroadcastErasure "../../shared/BroadcastErasure";
import OpeningConfiguration "../../shared/OpeningConfiguration";
import OpenCloudDmAuthorities "../../shared/OpenCloudDmAuthorities";
import RemovalReceiver "../../shared/RemovalReceiver";
import Map "mo:core/Map";
import ThreadVetKeys "../../shared/ThreadVetKeys";
import List "mo:core/List";
import Error "mo:core/Error";
import Iter "mo:core/Iter";
import PrimMem "mo:⛔";
import Cycles "mo:core/Cycles";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Nat "mo:core/Nat";
import Nat16 "mo:core/Nat16";
import Nat32 "mo:core/Nat32";
import Nat64 "mo:core/Nat64";
import Queue "mo:core/Queue";
import Principal "mo:core/Principal";
import Runtime "mo:core/Runtime";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Timer "mo:core/Timer";
import Types "types";
import ScheduleAccess "scheduleAccess";
import ScheduleCalendar "scheduleCalendar";
import SchedulePatch "schedulePatch";
import UpdateReminderAccess "updateReminderAccess";
import AppAdminAccess "appAdminAccess";
import BrowserPushTest "browserPushTest";
import NativePush "nativePush";
import NativeRolloutPolicy "nativeRolloutPolicy";
import NativeWakePolicy "nativeWakePolicy";
import ChatName "chatName";
import NativeChatPreview "../../shared/NativeChatPreview";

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
  transient let accountAdmission = AccountAdmission.Gate(AccountProtection.admissionRequired(accountProtectionMode), accountAdmissionAuthority);
  include AccountProtectionEndpoints(accountProtectionMode, accountAdmissionAuthority, Principal.fromActor(this));
  var removal_intents : Map.Map<Text, RemovalReceiver.Request>;
  var removal_subjects : Map.Map<Principal, Text>;
  var removal_active : Map.Map<Principal, Nat>;
  transient let removalReceiver = RemovalReceiver.Gate(AccountProtection.removalEnabled(accountProtectionMode), accountAdmissionAuthority, removal_intents, removal_subjects, removal_active);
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
    governorOnly(caller);
    if (workers.size() > 64) Runtime.trap("Opening worker set exceeds bounded owner scope");
    [("club_domain", OpeningConfiguration.optional(clubDomainCanister)),
     ("messaging_domain", OpeningConfiguration.optional(messagingDomainCanister)),
     ("identity_access", OpeningConfiguration.optional(identityAccessCanister))]
      .concat(workers.map(func p = ("worker", p.toText())))
  };
  // Live memory reading for the admin health page (public, like cycles_balance).
  public query func memory_stats() : async { heap_bytes : Nat; memory_bytes : Nat; stable_bytes : Nat } {
    {
      heap_bytes = PrimMem.rts_heap_size();
      memory_bytes = PrimMem.rts_memory_size();
      stable_bytes = PrimMem.nat64ToNat(PrimMem.stableMemorySize()) * 65536;
    }
  };

  var items : [Types.Notification];
  var competitionBroadcastReceipts : Map.Map<Text, { club : Text; related : Text; body : Text; count : Nat16 }>;
  var competitionBroadcastAudiences : Map.Map<Text, [Text]>;
  var broadcastErasureSubjects : Map.Map<Principal, [Principal]>;
  var erasedCompetitionBroadcasts : Map.Map<Text, Bool>;
  var leases : [Types.Lease];
  var governor : ?Principal;

  if (governor == null and not governorInit.equal(Principal.anonymous())) {
    governor := ?governorInit;
  };
  var workers : [Principal];
  var scheduled : [Types.ScheduledMessage];
  var digests : [Types.DigestItem];
  var preferences : [Types.Preferences];
  var push_settings : ?Types.PushAlertSettings;
  var chat_notified_messages : [Text];
  // Governor-set messaging_domain canister id. Calls to
  // record_chat_notify_batch from this principal are trusted (recipients and
  // mute list accepted as-is); any other caller may only fan out their own
  // messages. Fail-closed while unset. See docs/icp-chat-notify-fanout-spec.md.
  var messagingDomainCanister : ?Principal;
  transient let threadEncryptionRelease = Runtime.envVar<system>("IGNITE_CHAT_VETKEYS_DEV") == ?"1";
  transient let prodThreadMessaging = OpenCloudDmAuthorities.prodThreadMessaging(Principal.fromActor(this));
  transient let prodSealedSchedules = prodThreadMessaging != null and Runtime.envVar<system>("IGNITE_CHAT_VETKEYS_PROD") == ?"1";

  func sealedSchedules() : Bool {
    if (prodSealedSchedules) return true;
    if (not threadEncryptionRelease) return false;
    let ?authority = messagingDomainCanister else return false;
    switch (Principal.fromActor(this).toText()) {
      case ("gxejc-2iaaa-aaac5-aadxq-cai") authority.toText() == "gzgek-byaaa-aaac5-aadwq-cai";
      case ("fouiy-qaaaa-aaac5-aad6a-cai") authority.toText() == "f4s7b-4qaaa-aaac5-aad5a-cai";
      case (_) false;
    }
  };
  // Governor-set club_domain canister id, used to verify app_admin grants
  // for admin-only endpoints (push health, stale token cleanup).
  var clubDomainCanister : ?Principal;
  // Governor-set identity_access canister id, used to bind the caller's
  // principal to their app account id so inbox reads/mutations can verify
  // ownership instead of trusting the browser-supplied `user` argument.
  // Fail-closed while unset.
  var identityAccessCanister : ?Principal;
  // Device push tokens owned by principal text (see Types.DeviceToken).
  // Caller-scoped writes; the delivery worker reads/prunes via worker-gated
  // methods below.
  var device_tokens : [Types.DeviceToken];
  // Self-test only: separate from items, leases and legacy recover(). No recurring worker.
  var browserPushTests : [BrowserPushTest.Row];
  var nativePushWorker : ?Principal;
  var nativePushSequence : Nat;
  var nativePushAttempts : [NativePush.Attempt];
  var nativePushRollout : ?NativeRolloutPolicy.State;
  var deviceVersions : [{ user : Text; platform : Text; app_version : ?Text; build_number : ?Text }];
  var transferFences : [Text];
  // Local-only bounded polling experiment; resets on upgrade, never authority.
  transient var rehearsalClaimCursor : Nat = 0;
  // The rotating scan still handles other alerts and survives missed wakes.
  // Keep a bounded hint for newly due substitutions so a full inbox cannot
  // delay their first reservation or expiry of the encrypted name preview.
  transient let nativePitchPushHints = Queue.empty<{ index : Nat; id : Text }>();

  public shared ({ caller }) func set_messaging_domain_canister(id : Principal) : async { #Ok; #Err : Text } {
    governorOnly(caller);
    if (id.equal(Principal.anonymous())) { return #Err("Invalid canister id") };
    messagingDomainCanister := ?id;
    #Ok
  };

  public shared ({ caller }) func set_club_domain_canister(id : Principal) : async { #Ok; #Err : Text } {
    governorOnly(caller);
    if (id.equal(Principal.anonymous())) { return #Err("Invalid canister id") };
    clubDomainCanister := ?id;
    #Ok
  };

  public shared ({ caller }) func set_identity_access_canister(id : Principal) : async { #Ok; #Err : Text } {
    governorOnly(caller);
    if (id.equal(Principal.anonymous())) { return #Err("Invalid canister id") };
    identityAccessCanister := ?id;
    #Ok
  };

  // Resolve the caller's app account id via identity_access.whoami().
  // Returns null while unconfigured or on any error — callers treat null as
  // "ownership unproven" and refuse, so inbox data fails closed.

  // ---- Club transfer fence + snapshot (governor-only operator tooling) ----
  // Inspect is advisory only; the runner re-digests the source before cutover.
  func fenceGov(caller : Principal) : Bool = not caller.equal(Principal.anonymous()) and (switch (governor) { case (?g) g.equal(caller); case null false });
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
    if (not fenceGov(caller)) return #Err("Governor required");
    transferFences := transferFences.filter(func(c) = c != club);
    if (fenced) transferFences := transferFences.concat([club]);
    #Ok
  };
  func scheduledFenced(id : Text) : Bool = transferFences.size() > 0 and scheduled.any(func(x) = x.id == id and (switch (x.club_id) { case (?c) isFenced(c); case null false }));
  type BroadcastReceipt = { club : Text; related : Text; body : Text; count : Nat16 };
  type FenceSnapshot = { broadcast_proofs : ?[(Text, BroadcastReceipt, [Text])]; items : [Types.Notification]; scheduled : [Types.ScheduledMessage] };
  func fenceSnapshot(c : Text) : FenceSnapshot {

    { broadcast_proofs = ?Map.entries(competitionBroadcastReceipts).filter(func pair = pair.1.club == c).map(func pair = (pair.0, pair.1, Map.get(competitionBroadcastAudiences, Text.compare, pair.0) ?? [])).toArray(); items = items.filter(func(x) = x.club == c);
      scheduled = scheduled.filter(func(x) = x.club_id == ?c) }
  };
  func fenceDrop(c : Text) {
    if (items.any(func(x) = x.club == c and x.status == #Processing)) Runtime.trap("Unsettled delivery must be retained");
    for ((key, r) in Map.entries(competitionBroadcastReceipts).toArray().values()) if (r.club == c) { Map.remove(competitionBroadcastReceipts, Text.compare, key); Map.remove(competitionBroadcastAudiences, Text.compare, key) };
    items := items.filter(func(x) = not (x.club == c));
    scheduled := scheduled.filter(func(x) = not (x.club_id == ?c));
    for ((id, preview) in nativeChatPreviews.entries().toArray().values()) {
      if (preview.scope == c) ignore nativeChatPreviews.remove(id);
    };
    for ((id, notice) in scheduledChatNotices.entries().toArray().values()) {
      if (notice.club == ?c) ignore scheduledChatNotices.remove(id);
    };
    for ((key, preview) in pitchSubPreviews.entries().toArray().values()) {
      if (preview.scope.club == c) ignore pitchSubPreviews.remove(key);
    };
  };
  public query ({ caller }) func export_club_snapshot(club : Text) : async { #Ok : Blob; #Err : Text } {
    if (not fenceGov(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before export");
    if (items.any(func(x) = x.club == club and x.status == #Processing)) return #Err("Club has notifications being delivered; retry after the worker finishes");
    #Ok(to_candid (fenceSnapshot(club)))
  };
  public shared ({ caller }) func import_club_snapshot(club : Text, snapshot : Blob) : async { #Ok : Nat; #Err : Text } {
    if (not fenceGov(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before import");
    let decoded : ?FenceSnapshot = from_candid (snapshot);
    let s = switch (decoded) { case (?x) x; case null return #Err("Invalid snapshot") };
    let c = club;
    let proofs = s.broadcast_proofs ?? [];
    if (proofs.any(func pair = erasedCompetitionBroadcasts.get(pair.0) != null)) return #Err("Snapshot restores terminal broadcast proof");
    if (proofs.any(func pair = switch (Map.get(competitionBroadcastReceipts, Text.compare, pair.0)) { case (?old) old != pair.1 or Map.get(competitionBroadcastAudiences, Text.compare, pair.0) != ?pair.2; case null false })) return #Err("Snapshot must not replace original broadcast proof");
    if (s.broadcast_proofs == null and Map.entries(competitionBroadcastReceipts).any(func pair = pair.1.club == club)) return #Err("Legacy snapshot omits broadcast proof");
    if (proofs.any(func pair = pair.1.club != club or pair.2.any(recipientFenced))) return #Err("Foreign or fenced broadcast proof");
    if (proofs.any(func pair = switch (Map.get(competitionBroadcastReceipts, Text.compare, pair.0)) { case (?r) r.club != club; case null false })) return #Err("Broadcast proof key collision");

    if (s.items.any(func(x) = not (x.club == c))
        or s.scheduled.any(func(x) = not (x.club_id == ?c))) return #Err("Snapshot contains foreign records");
    if (s.items.any(func(x) = recipientFenced(x.user) or x.status == #Processing)
        or s.scheduled.any(func(x) = recipientFenced(x.author))) return #Err("Snapshot restores fenced or unsettled delivery");
    if (false) return #Err("Snapshot id collides with another club");
    fenceDrop(club); // idempotent replace
    items := items.concat(s.items);
    scheduled := scheduled.concat(s.scheduled);
    for ((key, r, audience) in proofs.values()) { Map.add(competitionBroadcastReceipts, Text.compare, key, r); Map.add(competitionBroadcastAudiences, Text.compare, key, audience) };
    #Ok(s.items.size())
  };
  public shared ({ caller }) func purge_club_snapshot(club : Text) : async { #Ok : Nat; #Err : Text } {
    if (not fenceGov(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before purge");
    if (items.any(func(x) = x.club == club and x.status == #Processing)) return #Err("Club has notifications being delivered; retry after the worker finishes");
    let n = fenceSnapshot(club).items.size(); fenceDrop(club); #Ok(n)
  };


  func eligibleUsers(users : [Text]) : async [Text] {
    if (not accountAdmissionEnabled) return users;
    if (users.size() > 200) Runtime.trap("Admission batch exceeds 200");
    var allowed : [Text] = [];
    for (user in users.values()) {
      // Isolate parsing in an async message so one malformed ID cannot abort a batch.
      let subject = try { await async { ?Principal.fromText(user) } } catch (_) { null };
      switch (subject) {
        case null {};
        case (?principal) {
          if (not removalReceiver.enter(principal)) continue;
          try {
            let eligible = await accountAdmission.eligible(principal);
            if (eligible and not removalReceiver.denied(principal)) allowed := allowed.concat([user]);
          } finally { removalReceiver.leave(principal) };
        }
      };
    };
    allowed
  };

  func callerAccountId(caller : Principal) : async ?Text {
    // Resolve the supplied human, never remote whoami() (which sees this queue).
    let configured = identityAccessCanister;
    let gate = AccountAdmission.Gate(true, configured);
    switch (await gate.account(caller)) {
      case (?account) { if (configured == identityAccessCanister) ?account.id else null };
      case null null
    }
  };
  // Mentions win over replies; ids outside the chat's recipients never reach here.
  func chatKind(recipient : Text, replyAuthor : Text, mentioned : [Text]) : Text {
    if (mentioned.any(func(m : Text) : Bool = m == recipient or ("principal:" # recipient) == m)) "message_mention"
    else if (replyAuthor != "" and replyAuthor == recipient) "message_reply"
    else "message_chat"
  };
  func isChatKind(kind : Text) : Bool { kind == "message_chat" or kind == "message_mention" or kind == "message_reply" or kind == "message_reaction" };

  func chatSenderName(sender : Text) : async Text {
    let configured = identityAccessCanister ?? return "";
    try {
      let p = Principal.fromText(sender);
      let accountId = (await callerAccountId(p)) ?? return "";
      let ia : actor { get_profiles_by_ids : shared query [Text] -> async [{ display_name : Text }] } = actor (Principal.toText(configured));
      let profiles = await ia.get_profiles_by_ids([accountId]);
      if (profiles.size() == 0) "" else ChatName.stored(profiles[0].display_name)
    } catch (_) { "" }
  };
  func ownsInbox(caller : Principal, user : Text) : async Bool {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    // Current ICP rows use principal text; historical account-id rows require
    // authoritative subject-bound resolution. No browser account assertion.
    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (user == caller.toText()) return true;
    switch (do { let removalReply = await callerAccountId(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }) { case (?id) id == user; case null false }
  
    } finally { removalReceiver.leave(caller) };
  };

  // Governor or club_domain app_admin grant. Fail-closed while
  // clubDomainCanister is unset (mirrors messaging_domain/events_domain).
  func appAdminOnly(caller : Principal) : async { #Ok; #Err : Text } {
    authenticated(caller);
    switch (governor) {
      case (?owner) { if (owner.equal(caller)) { return #Ok } };
      case null {};
    };
    switch (clubDomainCanister) {
      case null { #Err("club_domain canister not configured") };
      case (?cd) {
        let clubDomain = actor (Principal.toText(cd)) : actor {
          is_app_admin : shared query (Principal) -> async Bool;
          read_account_is_app_admin : shared (Principal) -> async Bool;
        };
        await AppAdminAccess.authorize(caller,
          accountAdmissionEnabled or removalReceiver.protectedReadsRequired(),
          func(p : Principal) : async Bool { await (with timeout = 20) clubDomain.is_app_admin(p) },
          func(p : Principal) : async Bool { await (with timeout = 20) clubDomain.read_account_is_app_admin(p) });
      };
    };
  };

  func authenticated(caller : Principal) {
    if (caller.equal(Principal.anonymous())) { Runtime.trap("Forbidden") };
  };

  func authorizeUpdateReminder(caller : Principal, users : [Text], club : Text) : async { #Ok; #Err : Text } {
    let cd = switch (clubDomainCanister) {
      case null { return #Err("club_domain canister not configured") };
      case (?id) { id };
    };
    let clubs = actor (Principal.toText(cd)) : actor {
      read_has_club_membership : shared (Principal, Text) -> async Bool;
    };
    func adminCheck(p : Principal) : async Bool {
      switch (await appAdminOnly(p)) { case (#Ok) { true }; case (#Err(_)) { false } }
    };
    func memberCheck(p : Principal, clubId : Text) : async Bool {
      await (with timeout = 10) clubs.read_has_club_membership(p, clubId)
    };
    let result = await UpdateReminderAccess.authorize(caller, users, club, adminCheck, memberCheck);
    if (clubDomainCanister != ?cd or isFenced(club) or removalReceiver.denied(caller)) return #Err("Reminder authority changed");
    result
  };

  func worker(caller : Principal) {
    authenticated(caller);
    let allowed = switch (governor) {
      case (?owner) { owner.equal(caller) or workers.any(func(principal) = principal.equal(caller)) };
      case null { false };
    };
    if (not allowed) { Runtime.trap("Worker capability required") };
  };

  func governorOnly(caller : Principal) {
    authenticated(caller);
    switch (governor) {
      case (?owner) { if (not owner.equal(caller)) { Runtime.trap("Governor required") } };
      case null { Runtime.trap("Governor required") };
    };
  };

  // Event invitations have one trusted route:
  // events_domain -> club_domain.relay_event_notice -> queue.fan_out.
  // Also reserve the canonical event_invite-* notification id/key namespace.
  // Otherwise an ordinary caller could pre-seed that ID under another kind
  // and cause fan_out's idempotency lookup to suppress the genuine invitation.
  // Check both before admission and after all awaits, immediately pre-write.
  func eventInviteWriteAllowed(kind : Text, id : Text, key : Text, caller : Principal) : Bool {
    let reserved = kind == "event_invite" or
      Text.startsWith(id, #text "event_invite-") or
      Text.startsWith(key, #text "event_invite-");
    not reserved or clubDomainCanister == ?caller
  };

  // The event canister owns the boundary and routes it through its club.
  // Reserve its idempotency namespace so arbitrary browser rows cannot
  // impersonate a milestone or consume a real notice's key.
  func pitchBoundaryWriteAllowed(kind : Text, id : Text, key : Text, caller : Principal) : Bool {
    let reserved = kind == "pitch_board_half_time" or kind == "pitch_board_full_time" or
      Text.startsWith(id, #text "pitch_board_half_time-") or Text.startsWith(id, #text "pitch_board_full_time-") or
      Text.startsWith(key, #text "pitch_board_half_time-") or Text.startsWith(key, #text "pitch_board_full_time-");
    not reserved or clubDomainCanister == ?caller
  };

  func valid(value : Text) : Bool { value != "" };

  func findIndex(id : Text) : ?Nat {
    var index = 0;
    for (item in items.values()) {
      if (item.id == id) { return ?index };
      index += 1;
    };
    null
  };

  func get(id : Text) : ?Types.Notification {
    switch (findIndex(id)) {
      case (?index) { ?items[index] };
      case null { null };
    }
  };

  func findLeaseIndex(id : Text) : ?Nat {
    var index = 0;
    for (lease in leases.values()) {
      if (lease.id == id) { return ?index };
      index += 1;
    };
    null
  };

  func leaseOwner(id : Text) : ?Principal {
    switch (findLeaseIndex(id)) {
      case (?index) { ?leases[index].owner };
      case null { null };
    }
  };

  func setLease(id : Text, owner : Principal) {
    let lease : Types.Lease = { id; owner };
    switch (findLeaseIndex(id)) {
      case (?index) {
        leases := Array.tabulate<Types.Lease>(leases.size(), func(position) {
          if (position == index) { lease } else { leases[position] }
        });
      };
      case null { leases := leases.concat([lease]) };
    };
  };

  func clearLease(id : Text) {
    switch (findLeaseIndex(id)) {
      case (?index) {
        leases := Array.tabulate<Types.Lease>(leases.size() - 1, func(position) {
          if (position < index) { leases[position] } else { leases[position + 1] }
        });
      };
      case null {};
    };
  };

  func ownsLease(id : Text, caller : Principal) : Bool {
    switch (leaseOwner(id)) {
      case (?owner) { owner.equal(caller) };
      case null { false };
    }
  };

  func replace(index : Nat, item : Types.Notification) {
    items := Array.tabulate<Types.Notification>(items.size(), func(position) {
      if (position == index) { item } else { items[position] }
    });
  };

  // ---- Notification preferences: category filter for fan_out ----
  // `kind` on Notification/fan_out is a free-text category tag (e.g.
  // "event_reminder", "message_new"). We map it to the matching preference
  // column by prefix so fan_out can skip recipients who disabled that
  // category. Unmapped kinds default to allowed (fail-open) so existing
  // callers are unaffected until they adopt a recognised prefix.
  func findPreferenceIndex(user : Text) : ?Nat {
    var index = 0;
    for (pref in preferences.values()) {
      if (pref.user == user) { return ?index };
      index += 1;
    };
    null
  };

  func findPreference(user : Text) : ?Types.Preferences {
    switch (findPreferenceIndex(user)) {
      case (?index) { ?preferences[index] };
      case null { null };
    }
  };

  func defaultPreferences(user : Text) : Types.Preferences {
    {
      user;
      messages_enabled = true;
      events_enabled = true;
      media_enabled = true;
      membership_enabled = true;
      pitch_board_enabled = true;
      admin_enabled = true;
      rewards_enabled = true;
      pom_enabled = true;
      email_messages_enabled = false;
      email_events_enabled = true;
      email_media_enabled = false;
      email_membership_enabled = true;
      email_admin_enabled = false;
      email_pitch_board_enabled = false;
      email_rewards_enabled = false;
      email_pom_enabled = false;
      show_message_preview = true;
      created_at_ms = 0;
      updated_at_ms = 0;
    }
  };

  func categoryAllowed(prefs : Types.Preferences, kind : Text) : Bool {
    if (RewardEvents.rewardKind(kind)) { prefs.rewards_enabled }
    else if (Text.startsWith(kind, #text "message") or kind == "competition_broadcast") { prefs.messages_enabled }
    else if (Text.startsWith(kind, #text "event") or Text.startsWith(kind, #text "duty_") or kind == "rsvp" or Text.startsWith(kind, #text "rsvp_") or Text.startsWith(kind, #text "season_")) { prefs.events_enabled }
    else if (Text.startsWith(kind, #text "media") or Text.startsWith(kind, #text "photo_") or Text.startsWith(kind, #text "comment_")) { prefs.media_enabled }
    else if (Text.startsWith(kind, #text "membership") or Text.startsWith(kind, #text "role_") or
      Text.startsWith(kind, #text "join_request") or kind == "club_invite" or kind == "team_invite" or
      kind == "club_join" or kind == "team_join" or kind == "invite_accepted" or kind == "team_approved" or kind == "team_rejected" or kind == "guardian_added") { prefs.membership_enabled }
    else if (Text.startsWith(kind, #text "pitch_board")) { prefs.pitch_board_enabled }
    else if (Text.startsWith(kind, #text "admin") or UpdateReminderAccess.protectedKind(kind)) { prefs.admin_enabled }
    else if (Text.startsWith(kind, #text "pom")) { prefs.pom_enabled }
    else if (Text.startsWith(kind, #text "player_of_match")) { prefs.pom_enabled }
    else { true }
  };

  func recipientAllowed(user : Text, kind : Text) : Bool {
    if (recipientFenced(user)) return false;
    if (kind == "native_chat_preview") {
      let prefs = findPreference(user) ?? defaultPreferences(user);
      return prefs.messages_enabled and prefs.show_message_preview;
    };
    switch (findPreference(user)) {
      case (?prefs) { categoryAllowed(prefs, kind) };
      case null { true };
    }
  };

  // PROD personal settings are stored on G1. Only its paired queue can read
  // decisions, and the response exposes category booleans rather than settings.
  public shared ({ caller }) func read_peer_preference_decisions(users : [Text], kind : Text) : async [Text] {
    if (not openCloudProdNativeQueue or Principal.fromActor(this).toText() != "eslcn-laaaa-aaac5-aaehq-cai" or
      caller.toText() != "hl3dx-biaaa-aaac5-aaeoa-cai" or users.size() > 500) throw Error.reject("Invalid notification peer");
    users.filter(func user = recipientAllowed(user, kind))
  };

  func usersWithPreferences(users : [Text], kind : Text) : async [Text] {
    let local = users.filter(func user = recipientAllowed(user, kind));
    if (local.size() == 0 or not openCloudProdNativeQueue or Principal.fromActor(this).toText() != "hl3dx-biaaa-aaac5-aaeoa-cai") return local;
    let personal : actor { read_peer_preference_decisions : shared ([Text], Text) -> async [Text] } = actor("eslcn-laaaa-aaac5-aaehq-cai");
    await (with timeout = 10) personal.read_peer_preference_decisions(local, kind)
  };

  public shared ({ caller }) func transfer_governorship(new_governor : Principal) : async { #Ok; #Err : Text } {
    governorOnly(caller);
    if (new_governor.equal(Principal.anonymous())) { return #Err("New governor cannot be anonymous") };
    governor := ?new_governor;
    #Ok
  };

  public shared ({ caller }) func grant_worker(principal : Principal) : async { #Ok; #Err : Text } {
    authenticated(caller);
    switch (governor) {
      case (?owner) {
        if (not owner.equal(caller)) { return #Err("Governor required") };
        if (principal.equal(Principal.anonymous())) { return #Err("Invalid worker") };
        if (not workers.any(func(candidate) = candidate.equal(principal))) { workers := workers.concat([principal]) };
        #Ok
      };
      case null { #Err("Governor required") };
    };
  };

  var settledRewardNotices : Map.Map<Text, Bool>;
  transient let rewardsAuthority = switch (ProdRewardAuthorities.pointsFor(Principal.fromActor(this).toText(), #Queue)) { case (?id) ?id; case null Runtime.envVar<system>("IGNITE_REWARDS_POINTS_CANISTER") };

  // The caller supplies only an opaque ID. The paired points service returns
  // the immutable receipt written with the ledger or redemption transition.
  public shared ({ caller }) func record_reward_notice(id : Text) : async { #Ok; #Err : Text } {
    if (rewardsAuthority != ?caller.toText() or id == "" or id.size() > 180)
      return #Err("Trusted reward receipt required");
    if (Map.get(settledRewardNotices, Text.compare, id) == ?true) return #Ok;
    let points : actor { read_reward_notice : shared Text -> async ?RewardEvents.Notice } = actor(caller.toText());
    let receipt = (try { await (with timeout = 10) points.read_reward_notice(id) } catch (_) { null })
      ?? return #Err("Reward receipt unavailable");
    if (receipt.id != id or not RewardEvents.receiptKind(receipt.kind) or Principal.isAnonymous(receipt.recipient)
      or not valid(receipt.club) or isFenced(receipt.club)) return #Err("Invalid reward receipt");
    let authority = clubDomainCanister ?? return #Err("Membership authority unavailable");
    let clubs : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(authority.toText());
    let member = try { await (with timeout = 10) clubs.read_has_club_membership(receipt.recipient, receipt.club) }
      catch (_) { return #Err("Could not verify reward recipient") };
    if (clubDomainCanister != ?authority or isFenced(receipt.club)) return #Err("Reward scope changed");
    let user = receipt.recipient.toText();
    if (Map.get(settledRewardNotices, Text.compare, id) == ?true) return #Ok;
    let permitted = if (openCloudProdNativeQueue and member) {
      try { (await usersWithPreferences([user], receipt.kind)).size() != 0 }
      catch (_) { return #Err("Notification preferences unavailable") }
    } else recipientAllowed(user, receipt.kind);
    if (clubDomainCanister != ?authority or isFenced(receipt.club)) return #Err("Reward scope changed");
    if (Map.get(settledRewardNotices, Text.compare, id) == ?true) return #Ok;
    if (not member or not permitted or recipientFenced(user)) {
      Map.add(settledRewardNotices, Text.compare, id, true);
      return #Ok;
    };
    let noticeId = "reward:" # id;
    switch (get(noticeId)) {
      case (?n) {
        if (n.user != user or n.club != receipt.club or n.kind != receipt.kind or n.body != receipt.body)
          return #Err("Reward receipt conflict");
        return #Ok;
      };
      case null {};
    };
    let notification : Types.Notification = {
      id = noticeId; user; club = receipt.club; kind = receipt.kind; body = receipt.body;
      idempotency_key = noticeId; status = #Pending; attempts = 0; next_attempt_ms = 0;
      read = false; related_id = null; created_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000);
    };
    items := items.concat([notification]);
    Map.add(settledRewardNotices, Text.compare, id, true);
    if (not openCloudDevNativeQueue) wakeNativeSender<system>();
    #Ok
  };

  public shared ({ caller }) func enqueue(
    id : Text,
    user : Text,
    club : Text,
    kind : Text,
    body : Text,
    key : Text,
  ) : async Types.Result {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    if (RewardEvents.privilegedKind(kind) or Text.startsWith(id, #text "reward:") or Text.startsWith(key, #text "reward:"))
      return #Err("Trusted reward receipt required");
    if (kind == PitchSubPush.kind and PitchSubPush.isPersonal(key)) return #Err("Use the trusted Pitch Board relay");
    let trustedService = clubDomainCanister == ?caller or messagingDomainCanister == ?caller;
    if (openCloudDevNativeQueue and restrictedDevPushFields(id, key, kind)) return #Err("Use the dedicated native alert relay");
    if (trustedClubNoticeKind(kind) or Text.startsWith(key, #text "trusted-membership:") or Text.startsWith(id, #text "trusted-membership:")) return #Err("Use the trusted club notice relay");
    if (openCloudProdNativeQueue and prodNativeKind(kind) and not trustedService and not UpdateReminderAccess.protectedKind(kind)) return #Err("Trusted notification authority required");
    if (kind == "nz_privacy_notice" and clubDomainCanister != ?caller) return #Err("Trusted club privacy notice required");
    if (not eventInviteWriteAllowed(kind, id, key, caller)) return #Err("Trusted club event-invitation relay required");
    if (not pitchBoundaryWriteAllowed(kind, id, key, caller)) return #Err("Trusted Pitch Board boundary required");
    if (kind == "competition_broadcast") return #Err("Use trusted competition broadcast relay");
    if ((kind == "photo_uploaded" or kind == "photo_comment" or kind == "photo_reaction" or kind == "comment_reply" or kind == "comment_reaction") and clubDomainCanister != ?caller) return #Err("Trusted gallery relay required");
    if (not trustedService) do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club)) return #Err("Club is temporarily locked for a transfer");
    authenticated(caller);
    if (not valid(id) or not valid(user) or not valid(club) or not valid(kind) or not valid(key)) {
      return #Err("Invalid notification fields");
    };
    if (UpdateReminderAccess.protectedKind(kind)) {
      switch (do { let removalReply = await authorizeUpdateReminder(caller, [user], club); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }) {
        case (#Err(e)) { return #Err(e) };
        case (#Ok) {};
      };
    };
    if (not trustedService) do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club)) return #Err("Notification scope changed");
    if (kind == "nz_privacy_notice" and clubDomainCanister != ?caller) return #Err("Trusted club privacy notice required");
    if (not eventInviteWriteAllowed(kind, id, key, caller)) return #Err("Event invitation authority changed");
    if (not pitchBoundaryWriteAllowed(kind, id, key, caller)) return #Err("Trusted Pitch Board boundary required");
    let allowed = if (openCloudProdNativeQueue and prodNativeKind(kind)) {
      try { (await usersWithPreferences([user], kind)).size() != 0 } catch (_) { return #Err("Notification preferences unavailable") }
    } else true;
    if (not allowed or removalReceiver.denied(caller) or isFenced(club) or (trustedService and clubDomainCanister != ?caller and messagingDomainCanister != ?caller)) return #Err("Notification recipient or authority unavailable");
    switch (get(id)) {
      case (?existing) {
        if (existing.idempotency_key != key) return #Err("Notification id already exists with a different idempotency key");
        #Ok(existing)
      };
      case null {
        let notification : Types.Notification = {
          id;
          user;
          club;
          kind;
          body;
          idempotency_key = key;
          status = #Pending;
          attempts = 0;
          next_attempt_ms = 0;
          read = false;
          related_id = null;
          created_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000);
        };
        items := items.concat([notification]);
        if (not openCloudDevNativeQueue) wakeNativeSender<system>();
        #Ok(notification)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  // Browser fan-out: one update call enqueues the same notification for many
  // recipients (bulk reminders, duty-completion notices, invites). Ids are
  // derived as key_prefix # "-" # user so a retried fan-out is idempotent
  // per recipient. NOTE: recipients are browser-supplied account ids —
  // provisional until account ids are bound to principals (identity_access).
  //
  // Preference filtering: if a recipient has a stored Preferences row and
  // `kind` maps to a disabled category (see categoryAllowed), that recipient
  // is silently skipped (not counted as created, no error raised) instead of
  // enqueuing a notification they opted out of. Recipients without a stored
  // preference row are fail-open (treated as allowed), matching the safe
  // defaults returned by get_preferences.
  public shared ({ caller }) func fan_out(inputUsers : [Text], club : Text, kind : Text, body : Text, key_prefix : Text, related_id : ?Text) : async Types.ResultNat16 {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    if (RewardEvents.privilegedKind(kind) or Text.startsWith(key_prefix, #text "reward:")) return #Err("Trusted reward receipt required");
    if (kind == PitchSubPush.kind and PitchSubPush.isPersonal(key_prefix)) return #Err("Use the trusted Pitch Board relay");
    let trustedService = clubDomainCanister == ?caller or messagingDomainCanister == ?caller;
    if (openCloudDevNativeQueue and restrictedDevPushFields(key_prefix, key_prefix, kind)) return #Err("Use the dedicated native alert relay");
    if ((trustedClubNoticeKind(kind) or Text.startsWith(key_prefix, #text "trusted-membership:")) and clubDomainCanister != ?caller) return #Err("Trusted club notice relay required");
    if (openCloudProdNativeQueue and prodNativeKind(kind) and not trustedService and not Text.startsWith(kind, #text "pitch_board_") and not UpdateReminderAccess.protectedKind(kind)) return #Err("Trusted notification authority required");
    if (kind == "nz_privacy_notice" and clubDomainCanister != ?caller) return #Err("Trusted club privacy notice required");
    if (not eventInviteWriteAllowed(kind, "", key_prefix, caller)) return #Err("Trusted club event-invitation relay required");
    if (not pitchBoundaryWriteAllowed(kind, "", key_prefix, caller)) return #Err("Trusted Pitch Board boundary required");
    if (kind == "competition_broadcast") return #Err("Use trusted competition broadcast relay");
    if ((kind == "photo_uploaded" or kind == "photo_comment" or kind == "photo_reaction" or kind == "comment_reply" or kind == "comment_reaction") and clubDomainCanister != ?caller) return #Err("Trusted gallery relay required");
    if (not trustedService) do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club)) return #Err("Club is temporarily locked for a transfer");
    authenticated(caller);
    if (inputUsers.size() == 0 or inputUsers.size() > 500) { return #Err("Invalid recipient count") };
    if (not valid(club) or not valid(kind) or not valid(key_prefix)) { return #Err("Invalid fan-out fields") };
    var users : [Text] = [];
    for (raw in inputUsers.values()) {
      let trimmed = Text.trim(raw, #predicate(func(c) = c == ' ' or c == '\n' or c == '\r' or c == '\t'));
      let text = switch (Text.stripStart(trimmed, #text "principal:")) { case (?bare) bare; case null trimmed };
      let parsed = try { await async { ?Principal.fromText(text) } } catch (_) { null };
      let ?principal = parsed else return #Err("Invalid recipient");
      if (Principal.isAnonymous(principal)) return #Err("Invalid recipient");
      let user = principal.toText();
      if (not users.any(func(u) = u == user)) users := users.concat([user]);
    };
    if (UpdateReminderAccess.protectedKind(kind)) {
      switch (do { let removalReply = await authorizeUpdateReminder(caller, users, club); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }) {
        case (#Err(e)) { return #Err(e) };
        case (#Ok) {};
      };
    };
    // Schedule refresh is a staff command, not a browser-authorized action.
    if (kind == "schedule_refresh") {
      let cd = switch (clubDomainCanister) {
        case null { return #Err("club_domain canister not configured") };
        case (?id) { id };
      };
      let clubs = actor (Principal.toText(cd)) : actor {
        list_user_club_roles : shared query (Principal, Text) -> async [(Text, ?Text)];
        is_app_admin : shared query (Principal) -> async Bool;
      };
      let permitted = try {
        let roles = do { let removalReply = await (with timeout = 10) clubs.list_user_club_roles(caller, club); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
        if (ScheduleAccess.canBroadcast(roles, related_id)) { true }
        else { do { let removalReply = await (with timeout = 10) clubs.is_app_admin(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply } }
      } catch (_) { false };
      if (not permitted) { return #Err("Schedule manager required") };
      // Validate the full batch before writing any notification. Never trust
      // a manager's browser to choose recipients from another club/team.
      for (user in users.values()) {
        let principal = Principal.fromText(user);
        if (Principal.isAnonymous(principal)) { return #Err("Invalid recipient") };
        let roles = try { do { let removalReply = await (with timeout = 10) clubs.list_user_club_roles(principal, club); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply } }
          catch (_) { return #Err("Could not verify schedule recipient") };
        if (not ScheduleAccess.recipient(roles, related_id)) {
          return #Err("Recipient is not in the schedule scope")
        };
      };
    };
    if (not trustedService) do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club)) return #Err("Notification scope changed");
    if (kind == "nz_privacy_notice" and clubDomainCanister != ?caller) return #Err("Trusted club privacy notice required");
    if (not eventInviteWriteAllowed(kind, "", key_prefix, caller)) return #Err("Event invitation authority changed");
    if (not pitchBoundaryWriteAllowed(kind, "", key_prefix, caller)) return #Err("Trusted Pitch Board boundary required");
    if (openCloudProdNativeQueue and Text.startsWith(kind, #text "pitch_board_") and not trustedService) {
      if (kind != "pitch_board_substitution" and kind != "pitch_board_formation" and kind != "pitch_board_team_size") return #Err("Trusted Pitch Board event required");
      let destination = related_id ?? return #Err("Board is required");
      let parts = Text.split(destination, #char '\u{1f}');
      let board = parts.next() ?? return #Err("Board is required");
      let event = parts.next();
      if (board == "" or parts.next() != null) return #Err("Invalid Pitch Board destination");
      switch (await prodPitchAudience(caller, club, board, event, users)) {
        case (#Err(reason)) return #Err(reason);
        case (#Ok(audience)) { users := audience };
      };
    };
    let permitted = if (openCloudProdNativeQueue) {
      try { await usersWithPreferences(users, kind) } catch (_) { return #Err("Notification preferences unavailable") }
    } else users;
    if (removalReceiver.denied(caller) or isFenced(club) or (trustedService and clubDomainCanister != ?caller and messagingDomainCanister != ?caller)) return #Err("Notification authority changed");
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    var created : Nat16 = 0;
    for (user in permitted.values()) {
      if (recipientAllowed(user, kind)) {
        let id = key_prefix # "-" # user;
        switch (get(id)) {
          case (?_) {};
          case null {
            let notification : Types.Notification = {
              id; user; club; kind;
              body = if (openCloudProdNativeQueue and Text.startsWith(kind, #text "pitch_board_") and not trustedService) {
                if (kind == "pitch_board_substitution") "A planned substitution is due"
                else {
                  let prefix = if (kind == "pitch_board_formation") "Formation changed to " else "Team size changed to ";
                  let detail = Text.stripStart(body, #text prefix) ?? "";
                  let value = if (kind == "pitch_board_team_size") Text.stripEnd(detail, #text " players") ?? "" else detail;
                  if (value != "" and value.size() <= 16 and value.chars().all(func(c) = (c >= '0' and c <= '9') or c == '-')) body
                  else "The Pitch Board has been updated"
                }
              } else body;
              idempotency_key = key_prefix;
              status = #Pending;
              attempts = 0;
              next_attempt_ms = 0;
              read = false;
              related_id;
              created_at_ms = stamp;
            };
            items := items.concat([notification]);
            created += 1;
            if (not openCloudDevNativeQueue) wakeNativeSender<system>();
          };
        };
      };
    };
    #Ok(created)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func enqueue_competition_broadcast(users : [Text], club : Text, related : Text, body : Text, key : Text) : async { #Ok : Nat16; #Err : Text } {
    if (clubDomainCanister != ?caller or isFenced(club)) return #Err("Trusted club relay required");
    if (users.size() > 500 or body.size() > 4000 or not valid(club) or not valid(related) or key.size() > 512) return #Err("Invalid broadcast scope");
    let receiptKey = club # "\u{1f}" # key;
    if (erasedCompetitionBroadcasts.get(receiptKey) != null) return #Err("Broadcast proof terminally erased; no replay");
    if (users.any(recipientFenced)) return #Err("Broadcast recipient cleanup pending");
    let audience = users.sort(Text.compare);
    if (audience.any(func user = not valid(user))) return #Err("Invalid broadcast recipient");
    let permitted = if (openCloudProdNativeQueue and not competitionBroadcastReceipts.containsKey(receiptKey)) {
      try { await usersWithPreferences(users, "competition_broadcast") } catch (_) { return #Err("Notification preferences unavailable") }
    } else users;
    if (clubDomainCanister != ?caller or isFenced(club) or erasedCompetitionBroadcasts.get(receiptKey) != null or users.any(recipientFenced)) {
      return #Err("Broadcast scope changed");
    };
    switch (Map.get(competitionBroadcastReceipts, Text.compare, receiptKey)) {
      case (?r) {
        if (r.club != club or r.related != related or r.body != body) return #Err("Broadcast receipt conflict");
        if (Map.get(competitionBroadcastAudiences, Text.compare, receiptKey) != ?audience) return #Err("Broadcast audience receipt conflict");
        return #Ok(r.count)
      };
      case null {}
    };
    if (users.any(func user = not valid(user))) return #Err("Invalid broadcast recipient");
    var count : Nat16 = 0;
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    // No await between the dedup check, queue writes and permanent receipt.
    for (user in permitted.values()) {
      let id = receiptKey # "-" # user;
      if (recipientAllowed(user, "competition_broadcast") and get(id) == null) {
        let item : Types.Notification = { id; user; club; kind = "competition_broadcast"; body; idempotency_key = key; status = #Pending; attempts = 0; next_attempt_ms = 0; read = false; related_id = ?related; created_at_ms = stamp };
        items := items.concat([item]);
        count += 1;
        wakeNativeSender<system>()
      }
    };
    Map.add(competitionBroadcastReceipts, Text.compare, receiptKey, { club; related; body; count });
    Map.add(competitionBroadcastAudiences, Text.compare, receiptKey, audience);
    #Ok(count)
  };
  public shared ({caller}) func read_competition_broadcast_receipt(club:Text,key:Text) : async {#Ok:?{club:Text;related:Text;body:Text;count:Nat16;audience:[Text]};#Err:Text} {
    if(clubDomainCanister!=?caller)return #Err("Trusted club authority required");
    let receiptKey=club # "\u{1f}" # key;
    if (erasedCompetitionBroadcasts.get(receiptKey) != null) return #Err("Broadcast proof terminally erased");
    let r=Map.get(competitionBroadcastReceipts,Text.compare,receiptKey)??return #Ok(null);
    let audience=Map.get(competitionBroadcastAudiences,Text.compare,receiptKey)??return #Err("Broadcast audience evidence missing");
    #Ok(?{club=r.club;related=r.related;body=r.body;count=r.count;audience})
  };

  // Only the original club relay can retire exact settled proof. Unknown worker
  // claims remain untouched; a terminal marker prevents enqueue/reconciliation replay.
  public shared ({ caller }) func retire_competition_broadcast(club : Text, key : Text, audience : [Text], count : Nat16) : async { #Ok; #Err : Text } {
    if (clubDomainCanister != ?caller) return #Err("Trusted club authority required");
    let receiptKey = club # "\u{1f}" # key;
    if (erasedCompetitionBroadcasts.get(receiptKey) != null) return #Ok;
    let r = competitionBroadcastReceipts.get(receiptKey) ?? return #Err("Original queue proof missing");
    if (r.count != count or competitionBroadcastAudiences.get(receiptKey) != ?audience) return #Err("Original queue proof differs");
    if (items.any(func n = n.club == club and n.idempotency_key == key and n.status == #Processing)) return #Err("Worker delivery must settle before erasure");
    erasedCompetitionBroadcasts.add(receiptKey, true);
    competitionBroadcastAudiences.remove(receiptKey);
    #Ok
  };
  public shared ({ caller }) func prepare_my_broadcast_erasure() : async { #Ok; #Err : Text } {
    authenticated(caller);
    if (fenceGov(caller)) return #Err("Governor erasure forbidden");
    if (broadcastErasureSubjects.get(caller) != null) return #Ok;
    let configured = identityAccessCanister;
    let account = await AccountAdmission.Gate(true, configured).account(caller);
    if (configured != identityAccessCanister) return #Err("Identity authority changed");
    let a = account ?? return #Err("Authoritative account aliases unavailable");
    if (a.principals.size() == 0 or a.principals.size() > 8 or a.principals.any(fenceGov)) return #Err("Invalid erasure account");
    for (p in a.principals.values()) broadcastErasureSubjects.add(p, a.principals);
    #Ok
  };
  public shared ({ caller }) func purge_my_data() : async { #Ok : Nat; #Err : Text } {
    authenticated(caller);
    let subjects = broadcastErasureSubjects.get(caller) ?? return #Err("Prepare broadcast cleanup first");
    if (items.any(func n = BroadcastErasure.matches(subjects, n.user) and n.status == #Processing)) return #Err("Worker delivery must settle before erasure");
    if (competitionBroadcastAudiences.entries().any(func pair = pair.1.any(func u = BroadcastErasure.matches(subjects, u)))) return #Err("Original club relay cleanup required before queue erasure");
    let removed = items.filter(func n = BroadcastErasure.matches(subjects, n.user));
    for (n in removed.values()) clearLease(n.id);
    items := items.filter(func n = not BroadcastErasure.matches(subjects, n.user));
    scheduled := scheduled.filter(func n = not BroadcastErasure.matches(subjects, n.author));
    preferences := preferences.filter(func n = not BroadcastErasure.matches(subjects, n.user));
    device_tokens := device_tokens.filter(func n = not BroadcastErasure.matches(subjects, n.user));
    deviceVersions := deviceVersions.filter(func n = not BroadcastErasure.matches(subjects, n.user));
    for ((k, e) in pitchSubAlerts.entries().toArray().values()) {
      if (BroadcastErasure.matches(subjects, e.owner)) ignore pitchSubAlerts.delete(k)
      else pitchSubAlerts.add(k, { e with users = e.users.filter(func u = not BroadcastErasure.matches(subjects, u)) });
    };
    removePitchSubPreviewsFor(func user = BroadcastErasure.matches(subjects, user));
    removeNativeChatPreviewsFor(func user = BroadcastErasure.matches(subjects, user));
    removeScheduledChatNoticeParticipants(func user = BroadcastErasure.matches(subjects, user));
    digests := digests.map(func n = { n with mentions = n.mentions.filter(func u = not BroadcastErasure.matches(subjects, u)) });
    #Ok(removed.size())
  };

  // ---- Browser inbox surface ----
  // Latest durable schedule signal per club/team for the actual caller.
  // Kept separate from inbox pagination so old notifications cannot mask it.
  public query ({ caller }) func get_schedule_refreshes(clubs : [Text]) : async [{ club : Text; team : ?Text; key : Text }] {
    denyLegacyAccountQuery();
    authenticated(caller);
    if (clubs.size() > 100) { return [] };
    let user = Principal.toText(caller);
    var signals : [{ club : Text; team : ?Text; key : Text }] = [];
    for (item in items.values()) {
      if (item.user == user and item.kind == "schedule_refresh" and clubs.any(func(id) = id == item.club)) {
        signals := signals.filter(func(s) = not (s.club == item.club and s.team == item.related_id));
        signals := signals.concat([{ club = item.club; team = item.related_id; key = item.idempotency_key }]);
      };
    };
    signals
  };
  // Inbox ownership is verified against the caller's account id resolved
  // from identity_access — the browser-supplied `user` argument is never
  // trusted on its own. These are update calls (not queries) because the
  // ownership check awaits an inter-canister lookup.

  public shared ({ caller }) func list_inbox(user : Text, club : ?Text, limit : Nat16) : async Types.Results {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (limit == 0 or limit > 500) { return #Err("Invalid page size") };
    if (not (do { let removalReply = await ownsInbox(caller, user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) return #Err("Not your inbox or account unavailable");
    let res = List.empty<Types.Notification>();
    var remaining = items.size();
    while (remaining > 0 and res.size() < Nat16.toNat(limit)) {
      remaining -= 1;
      let item = items[remaining];
      if (item.user == user and (club == null or club == ?item.club)) res.add(item);
    };
    #Ok(res.toArray())
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func mark_read(id : Text) : async Types.Result {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    authenticated(caller);
    let captured = switch (get(id)) { case null return #Err("Unknown notification"); case (?n) n };
    if (not (do { let removalReply = await ownsInbox(caller, captured.user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) return #Err("Not your notification");
    let index = switch (findIndex(id)) { case null return #Err("Unknown notification"); case (?i) i };
    if (items[index] != captured) return #Err("Notification changed");
    let updated : Types.Notification = { items[index] with read = true };
    replace(index, updated); #Ok(updated)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func mark_all_read(user : Text, club : ?Text) : async Types.ResultNat16 {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (not (do { let removalReply = await ownsInbox(caller, user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) return #Err("Not your inbox or account unavailable");
    var marked : Nat16 = 0;
    var index = 0;
    for (item in items.values()) {
      let clubOk = switch (club) { case (?c) { item.club == c }; case null { true } };
      if (item.user == user and clubOk and not item.read) {
        replace(index, { item with read = true });
        marked += 1;
      };
      index += 1;
    };
    #Ok(marked)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func delete_notification(id : Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    authenticated(caller);
    let captured = switch (get(id)) { case null return #Err("Unknown notification"); case (?n) n };
    if (not (do { let removalReply = await ownsInbox(caller, captured.user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) return #Err("Not your notification");
    let index = switch (findIndex(id)) { case null return #Err("Unknown notification"); case (?i) i };
    if (items[index] != captured) return #Err("Notification changed");
    if (captured.status == #Processing) return #Err("Notification delivery must settle before deletion");
    items := items.filter(func(item) = item.id != id);
    ignore nativeChatPreviews.remove(id);
    clearLease(id);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func clear_inbox(user : Text, club : ?Text) : async Types.ResultNat16 {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    if (not (do { let removalReply = await ownsInbox(caller, user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) return #Err("Not your inbox");
    authenticated(caller);
    var kept : [Types.Notification] = [];
    var removed : Nat16 = 0;
    if (items.any(func(item) = item.user == user and item.status == #Processing and (switch (club) { case (?c) item.club == c; case null true }))) return #Err("Notification delivery must settle before clearing");
    for (item in items.values()) {
      let clubOk = switch (club) { case (?c) { item.club == c }; case null { true } };
      if (item.user == user and clubOk) {
        if (removed == 65535) { return #Err("Inbox too large to clear in one call") };
        clearLease(item.id);
        removed += 1;
      } else {
        kept := kept.concat([item]);
      };
    };
    items := kept;
    for ((id, preview) in nativeChatPreviews.entries().toArray().values()) {
      if ((club == null or club == ?preview.scope) and preview.rows.any(func row = row.recipient == user)) {
        ignore nativeChatPreviews.remove(id);
      };
    };
    #Ok(removed)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func claim(now_ms : Nat64, limit : Nat16) : async Types.Results {
    worker(caller);
    if (nativePushWorker != null) return #Err("Native sender owns delivery; legacy claims are disabled");
    if (limit == 0 or limit > 100) return #Err("Invalid batch size");
    var candidates : [Types.Notification] = [];
    do {
      // Advance even if admission denies every candidate; otherwise a denied
      // prefix can permanently starve an eligible notification behind it.
      let count = items.size();
      var scanned = 0;
      while (scanned < Nat.min(count, 200) and candidates.size() < Nat16.toNat(limit)) {
        let index = (rehearsalClaimCursor + scanned) % count;
        let item = items[index];
        if (item.status == #Pending and item.kind != "schedule_refresh" and item.next_attempt_ms <= now_ms and not isFenced(item.club)) candidates := candidates.concat([item]);
        scanned += 1;
      };
      if (count > 0) rehearsalClaimCursor := (rehearsalClaimCursor + scanned) % count;
    };
    let allowed = await eligibleUsers(candidates.map(func(n) = n.user));
    worker(caller); // worker may have been revoked during admission
    var claimed : [Types.Notification] = [];
    for (candidate in candidates.values()) {
      switch (findIndex(candidate.id)) {
        case null {};
        case (?index) {
          let item = items[index];
          if (item == candidate and item.status == #Pending and not isFenced(item.club) and allowed.any(func(u) = u == item.user) and not recipientFenced(item.user)) {
            let processing : Types.Notification = { item with status = #Processing; attempts = item.attempts + 1 };
            replace(index, processing); setLease(item.id, caller); claimed := claimed.concat([processing]);
          }
        }
      }
    };
    #Ok(claimed)
  };

  public shared ({ caller }) func acknowledge(id : Text, key : Text) : async Types.Result {
    worker(caller);
    switch (findIndex(id)) {
      case null { #Err("Unknown notification") };
      case (?index) {
        let item = items[index];
        if (item.idempotency_key != key) { return #Err("Idempotency key mismatch") };
        if (item.status == #Delivered) { return #Ok(item) };
        if (item.status != #Processing) { return #Err("Notification is not processing") };
        if (not ownsLease(id, caller)) { return #Err("Notification lease owner required") };
        let delivered : Types.Notification = { item with status = #Delivered };
        replace(index, delivered);
        clearLease(id);
        #Ok(delivered)
      };
    }
  };

  // Fresh private-delivery permission, separate from claim and shared devices.
  // False is a definitive denial; Err is unavailable/changed evidence (retry).
  public shared ({ caller }) func authorize_delivery(id : Text, key : Text) : async { #Ok : Bool; #Err : Text } {
    worker(caller);
    let captured = switch (get(id)) { case null return #Err("Unknown notification"); case (?n) n };
    if (captured.status != #Processing or captured.idempotency_key != key or not ownsLease(id, caller)) return #Err("Notification lease required");
    if (isFenced(captured.club)) return #Err("Notification scope locked");
    let subject = try { await async { ?Principal.fromText(captured.user) } } catch (_) { null };
    let ?user = subject else return #Err("Recipient identity unresolved");
    if (Principal.isAnonymous(user)) return #Ok(false);
    if (not removalReceiver.enter(user)) return #Ok(false);
    try {
    do { let removalReply = await admitAccount(user); if (removalReceiver.denied(user)) throw Error.reject("Account removal fenced after callback"); removalReply };
    let cd = clubDomainCanister;
    let md = messagingDomainCanister;
    let allowed = try {
      if (isChatKind(captured.kind)) {
        let ?authority = md else return #Err("Messaging authority unavailable");
        let messaging : actor { read_account_can_read_digest : shared (Principal, Text) -> async Bool } = actor(authority.toText());
        do { let removalReply = await (with timeout = 10) messaging.read_account_can_read_digest(user, captured.club); if (removalReceiver.denied(user)) throw Error.reject("Account removal fenced after callback"); removalReply }
      } else if (captured.club == "" or captured.club == "global" or captured.club == "app" or captured.kind == "club_invite" or captured.kind == "team_invite" or captured.kind == "membership_removed" or captured.kind == "role_removed") {
        true // App/personal and access-change notices do not grant club access.
      } else {
        let ?authority = cd else return #Err("Club authority unavailable");
        let clubs : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(authority.toText());
        do { let removalReply = await (with timeout = 10) clubs.read_has_club_membership(user, captured.club); if (removalReceiver.denied(user)) throw Error.reject("Account removal fenced after callback"); removalReply }
      }
    } catch (_) { return #Err("Delivery authority unavailable") };
    worker(caller);
    if (cd != clubDomainCanister or md != messagingDomainCanister or isFenced(captured.club)) return #Err("Delivery authority changed");
    switch (get(id)) {
      case (?fresh) { if (fresh != captured or not ownsLease(id, caller)) return #Err("Notification changed") };
      case null return #Err("Notification removed")
    };
    if (removalReceiver.denied(user)) return #Ok(false);
    #Ok(allowed and recipientAllowed(captured.user, captured.kind))
    } finally { removalReceiver.leave(user) };
  };

  public shared ({ caller }) func fail(id : Text, error : Text, retry_at_ms : ?Nat64) : async Types.Result {
    worker(caller);
    switch (findIndex(id)) {
      case null { #Err("Unknown notification") };
      case (?index) {
        let item = items[index];
        if (item.status != #Processing) { return #Err("Notification is not processing") };
        if (not ownsLease(id, caller)) { return #Err("Notification lease owner required") };
        let failed : Types.Notification = {
          item with
          // Preserve the original notification on retry; errors are worker logs.
          status = switch (retry_at_ms) { case (?_) { #Pending }; case null { #Failed } };
          next_attempt_ms = switch (retry_at_ms) { case (?time) { time }; case null { item.next_attempt_ms } };
        };
        replace(index, failed);
        clearLease(id);
        #Ok(failed)
      };
    }
  };

  // Temporary, read-only DEV integration. This queue lives on mainnet G2, so
  // *both* the exact queue canister and Test2 event/recipient are pinned. The
  // trusted club-domain broker is the only caller; this never exposes a
  // general-purpose inbox, body, user list, token, or notification id.
  // "delivered" means worker/provider completion, not device display.
  public shared ({ caller }) func read_trusted_dev_test2_event_delivery(event_id : Text, recipient : Principal) : async {
    #Ok : ?{ status : Text; attempts : Nat32; created_at_ms : Nat64 };
    #Err : Text;
  } {
    let devQueue = "zu4gk-vqaaa-aaaal-qxp5a-cai";
    let devClub = "70eccd5e-28cd-54b5-9bbd-d0dc74eea9ca";
    let devEvent = "evt-70eccd5e-28cd-54b5-9bbd-d0dc74eea9ca-1";
    let devUser = "pfslb-rpozk-543m5-zll3a-a3ay4-rdg3b-elojg-ukmfs-e624l-6rjyp-jae";
    if (clubDomainCanister != ?caller or Principal.toText(Principal.fromActor(this)) != devQueue) {
      return #Err("Trusted DEV club authority required");
    };
    if (event_id != devEvent or recipient.toText() != devUser or isFenced(devClub) or recipientFenced(devUser)) {
      return #Err("DEV event readback scope forbidden");
    };
    // Match the exact notification ID and idempotency key emitted by
    // events_domain.sendEventNotice -> club_domain.relay_event_notice.
    // A generic event_invite with the same related_id is not proof of the
    // official event-invitation workflow.
    let expectedKey = "event_invite-" # devEvent # "-invite";
    let expectedId = expectedKey # "-" # devUser;
    let matches = items.filter(func(n) =
      n.id == expectedId and n.idempotency_key == expectedKey and
      n.user == devUser and n.club == devClub and n.kind == "event_invite" and n.related_id == ?devEvent
    );
    // Duplicate rows mean the provenance is ambiguous: fail closed.
    if (matches.size() > 1) return #Err("Ambiguous DEV event delivery records");
    if (matches.size() == 0) return #Ok(null);
    let item = matches[0];
    let status = switch (item.status) {
      case (#Pending) "pending";
      case (#Processing) "processing";
      case (#Delivered) "delivered";
      case (#Failed) "failed";
    };
    #Ok(?{ status; attempts = item.attempts; created_at_ms = item.created_at_ms })
  };

  public shared ({ caller }) func get_notification(id : Text) : async ?Types.Notification {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    if (Principal.isAnonymous(caller)) return null;
    let captured = switch (get(id)) { case null return null; case (?n) n };
    if (not (do { let removalReply = await ownsInbox(caller, captured.user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) return null;
    switch (get(id)) { case (?fresh) { if (fresh == captured) ?fresh else null }; case null null }
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func recover() : async Types.ResultNat16 {
    worker(caller);
    if (nativePushWorker != null) return #Err("Native delivery attempts must never be recovered by the legacy worker");
    var recovered : Nat16 = 0;
    var index = 0;
    for (item in items.values()) {
      if (item.status == #Processing and AccountProtection.canRecoverLease(accountProtectionMode, recipientFenced(item.user))) {
        replace(index, { item with status = #Pending });
        clearLease(item.id);
        recovered += 1;
      };
      index += 1;
    };
    #Ok(recovered)
  };

  // ======================================================================
  // Scheduled messages
  // NOTE: `author`, `team_id`, `club_id`, `group_id`, `conversation_id`,
  // `reply_to_id`, `sent_message_id`, `recurrence_parent_id` all carry the
  // app's Text ids (not principals), following the same caller-scoped-by-
  // account-id convention as the inbox surface above.
  // ======================================================================

  func findScheduledIndex(id : Text) : ?Nat {
    var index = 0;
    for (item in scheduled.values()) {
      if (item.id == id) { return ?index };
      index += 1;
    };
    null
  };

  func getScheduled(id : Text) : ?Types.ScheduledMessage {
    switch (findScheduledIndex(id)) {
      case (?index) { ?scheduled[index] };
      case null { null };
    }
  };

  func replaceScheduled(index : Nat, item : Types.ScheduledMessage) {
    switch (scheduledChatNotices.get(item.id)) {
      case (?notice) {
        if (item.status != #Pending) ignore scheduledChatNotices.remove(item.id)
        else if (item.scheduled_for_ms != notice.slot) {
          scheduledChatNotices.add(item.id, { notice with slot = item.scheduled_for_ms; sealed = [] });
        };
      };
      case null {};
    };
    scheduled := Array.tabulate<Types.ScheduledMessage>(scheduled.size(), func(position) {
      if (position == index) { item } else { scheduled[position] }
    });
  };

  type ScheduledChatNoticeInput = { mentions : [Principal]; sealed : [NativeChatPreview.Sealed] };
  type ScheduledChatNotice = { author : Text; club : ?Text; slot : Nat64; mentions : [Principal]; sealed : [NativeChatPreview.Sealed] };
  let scheduledChatNotices : Map.Map<Text, ScheduledChatNotice>;

  func storeScheduledChatNotice(item : Types.ScheduledMessage, notice : ScheduledChatNoticeInput) {
    if (scheduledChatNotices.size() >= 2048 and scheduledChatNotices.get(item.id) == null) return;
    let mentions = notice.mentions.values().take(20).toArray();
    let sealed = notice.sealed.values().take(NativeChatPreview.maxTargets).filter(NativeChatPreview.valid).toArray();
    if (mentions.size() == 0 and sealed.size() == 0) { ignore scheduledChatNotices.remove(item.id); return };
    scheduledChatNotices.add(item.id, { author = item.author; club = item.club_id; slot = item.scheduled_for_ms; mentions; sealed });
  };

  func removeScheduledChatNoticeParticipants(removed : Text -> Bool) {
    for ((id, notice) in scheduledChatNotices.entries().toArray().values()) {
      if (removed(notice.author)) ignore scheduledChatNotices.remove(id)
      else {
        let sealed = notice.sealed.filter(func row = not removed(row.recipient));
        let mentions = notice.mentions.filter(func p = not removed(p.toText()));
        if (sealed.size() != notice.sealed.size() or mentions.size() != notice.mentions.size()) {
          scheduledChatNotices.add(id, { notice with sealed; mentions });
        };
      };
    };
  };

  func scheduledTarget(item : Types.ScheduledMessage) : ?Text {
    switch (item.team_id) {
      case (?t) { ?t };
      case null {
        switch (item.club_id) {
          case (?c) { ?c };
          case null {
            switch (item.group_id) {
              case (?g) { ?g };
              case null { item.conversation_id };
            }
          };
        }
      };
    }
  };

  public shared ({ caller }) func schedule_message(
    id : Text,
    author : Text,
    chat_type : Types.ChatType,
    team_id : ?Text,
    club_id : ?Text,
    group_id : ?Text,
    conversation_id : ?Text,
    body : Text,
    image_url : ?Text,
    reply_to_id : ?Text,
    scheduled_for_ms : Nat64,
    recurrence : Types.Recurrence,
    recurrence_until_ms : ?Nat64,
    notice : ?ScheduledChatNoticeInput,
  ) : async Types.ScheduledResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (not ScheduleAccess.owns(caller, author)) { return #Err("Author mismatch") };
    if (sealedSchedules() and (chat_type == #Direct or ThreadVetKeys.epoch(body) == null)) {
      return #Err("Encrypted schedule required");
    };
    if (not valid(id) or not valid(author) or (not sealedSchedules() and not valid(body) and image_url == null)) {
      return #Err("Invalid scheduled message fields");
    };
    if (scheduled_for_ms == 0) { return #Err("scheduled_for_ms required") };
    switch (getScheduled(id)) {
      case (?_) { #Err("Scheduled message id already exists") };
      case null {
        let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
        let message : Types.ScheduledMessage = {
          id; author; chat_type; team_id; club_id; group_id; conversation_id;
          body; image_url; reply_to_id;
          scheduled_for_ms;
          status = #Pending;
          sent_message_id = null;
          error_message = null;
          attempted_at_ms = null;
          created_at_ms = stamp;
          updated_at_ms = stamp;
          recurrence;
          recurrence_until_ms;
          recurrence_parent_id = null;
        };
        scheduled := scheduled.concat([message]);
        if (ThreadVetKeys.epoch(body) != null) switch (notice) {
          case (?metadata) storeScheduledChatNotice(message, metadata);
          case null {};
        };
        #Ok(message)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  // Caller-scoped per target: returns the author's scheduled messages,
  // optionally narrowed to a single target id (team/club/group/conversation).
  public query ({ caller }) func list_scheduled(author : Text, target : ?Text) : async Types.ScheduledResults {
    denyLegacyAccountQuery();
    authenticated(caller);
    if (not ScheduleAccess.owns(caller, author)) { return #Err("Author mismatch") };
    if (not valid(author)) { return #Err("Invalid author") };
    var res : [Types.ScheduledMessage] = [];
    for (item in scheduled.values()) {
      let targetOk = switch (target) {
        case (?t) { switch (scheduledTarget(item)) { case (?owned) { owned == t }; case null { false } } };
        case null { true };
      };
      if (item.author == author and targetOk) { res := res.concat([item]) };
    };
    #Ok(res)
  };

  public shared ({ caller }) func update_scheduled_message(
    id : Text,
    author : Text,
    body : ?Text,
    image_url : ?Text,
    scheduled_for_ms : ?Nat64,
    recurrence : ?Types.Recurrence,
    recurrence_until_ms : ?Nat64,
    notice : ?ScheduledChatNoticeInput,
  ) : async Types.ScheduledResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (not ScheduleAccess.owns(caller, author)) { return #Err("Author mismatch") };
    switch (findScheduledIndex(id)) {
      case null { #Err("Unknown scheduled message") };
      case (?index) {
        let item = scheduled[index];
        if (item.author != author) { return #Err("Author mismatch") };
        if (item.status != #Pending) { return #Err("Only pending messages can be edited") };
        let newImage = SchedulePatch.image(item.image_url, image_url);
        let newBody = switch (body) { case (?b) { b }; case null { item.body } };
        if (sealedSchedules() and ThreadVetKeys.epoch(newBody) == null) { return #Err("Encrypted schedule required") };
        if (not sealedSchedules() and not valid(newBody) and newImage == null) { return #Err("Invalid body") };
        let newScheduledFor = switch (scheduled_for_ms) { case (?s) { if (s == 0) { return #Err("scheduled_for_ms required") }; s }; case null { item.scheduled_for_ms } };
        let newRecurrence = switch (recurrence) { case (?r) { r }; case null { item.recurrence } };
        let newRecurrenceUntil = SchedulePatch.endDate(item.recurrence_until_ms, recurrence_until_ms);
        let updated = {
          item with
          body = newBody;
          image_url = newImage;
          scheduled_for_ms = newScheduledFor;
          recurrence = newRecurrence;
          recurrence_until_ms = newRecurrenceUntil;
          updated_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000);
        };
        replaceScheduled(index, updated);
        if (ThreadVetKeys.epoch(newBody) != null) switch (notice) {
          case (?metadata) storeScheduledChatNotice(updated, metadata);
          case null {
            if (newBody != item.body or newImage != item.image_url) ignore scheduledChatNotices.remove(id);
          };
        };
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func cancel_scheduled(id : Text, author : Text) : async Types.ScheduledResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (not ScheduleAccess.owns(caller, author)) { return #Err("Author mismatch") };
    switch (findScheduledIndex(id)) {
      case null { #Err("Unknown scheduled message") };
      case (?index) {
        let item = scheduled[index];
        if (item.author != author) { return #Err("Author mismatch") };
        if (item.status != #Pending) { return #Err("Only pending messages can be cancelled") };
        let updated = { item with status = #Cancelled; updated_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000) };
        replaceScheduled(index, updated);
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  // Worker/governor guarded: the timer job marks a scheduled message sent
  // once it has posted the corresponding chat message.
  public shared ({ caller }) func mark_sent(id : Text, sent_message_id : Text) : async Types.ScheduledResult {
    worker(caller);
    switch (findScheduledIndex(id)) {
      case null { #Err("Unknown scheduled message") };
      case (?index) {
        let item = scheduled[index];
        if (item.status != #Pending) { return #Err("Scheduled message is not pending") };
        let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
        let updated = { item with status = #Sent; sent_message_id = ?sent_message_id; attempted_at_ms = ?stamp; updated_at_ms = stamp };
        replaceScheduled(index, updated);
        #Ok(updated)
      };
    }
  };

  public shared ({ caller }) func mark_failed(id : Text, error : Text) : async Types.ScheduledResult {
    worker(caller);
    switch (findScheduledIndex(id)) {
      case null { #Err("Unknown scheduled message") };
      case (?index) {
        let item = scheduled[index];
        if (item.status != #Pending) { return #Err("Scheduled message is not pending") };
        let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
        let updated = { item with status = #Failed; error_message = ?error; attempted_at_ms = ?stamp; updated_at_ms = stamp };
        replaceScheduled(index, updated);
        #Ok(updated)
      };
    }
  };

  // Worker/governor guarded query for the timer worker to poll due work.
  public shared ({ caller }) func due_scheduled(now_ms : Nat64, limit : Nat16) : async Types.ScheduledResults {
    worker(caller);
    if (limit == 0 or limit > 200) { return #Err("Invalid batch size") };
    var res : [Types.ScheduledMessage] = [];
    for (item in scheduled.values()) {
      if (res.size() < Nat16.toNat(limit) and item.status == #Pending and item.scheduled_for_ms <= now_ms) {
        res := res.concat([item]);
      };
    };
    let allowed = await eligibleUsers(res.map(func(n) = n.author));
    worker(caller);
    #Ok(res.filter(func(n) = allowed.any(func(u) = u == n.author) and getScheduled(n.id) == ?n and not scheduledFenced(n.id)))
  };


  // ======================================================================
  // Scheduled-message delivery. A transient 5-minute timer posts every due
  // Pending scheduled message to messaging_domain as its author (via
  // deliver_scheduled_message, which trusts only this canister and re-runs
  // all send checks). Recurring messages roll forward to their next slot.
  // Idempotency key "sched:<id>:<slot>" makes a repeated tick a no-op.
  // ======================================================================

  transient var deliveringScheduled = false;
  transient let SCHEDULED_BATCH = 20;

  func scheduledConversation(item : Types.ScheduledMessage) : ?Text {
    switch (item.chat_type) {
      case (#Broadcast) { ?"broadcast" };
      case (#Direct or #ClubAdmin) { item.conversation_id };
      case _ { scheduledTarget(item) };
    }
  };

  func looksLikePrincipal(t : Text) : Bool {
    t.size() >= 5 and t.size() <= 63 and t.contains(#char '-')
  };

  func nextSlot(item : Types.ScheduledMessage) : ?Nat64 {
    let now = Nat64.fromIntWrap(Time.now() / 1_000_000);
    ScheduleCalendar.next(item.scheduled_for_ms, item.recurrence, now, item.recurrence_until_ms)
  };

  func settleScheduled(id : Text, slot : Nat64, outcome : { #Sent : Text; #Failed : Text }) {
    switch (findScheduledIndex(id)) {
      case null {};
      case (?index) {
        let item = scheduled[index];
        // Edited/cancelled while in flight: leave the newer state alone.
        if (item.status != #Pending or item.scheduled_for_ms != slot) { return };
        let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
        let updated = switch (outcome) {
          case (#Sent(msgId)) {
            switch (nextSlot(item)) {
              case (?next) { { item with scheduled_for_ms = next; sent_message_id = ?msgId; attempted_at_ms = ?stamp; updated_at_ms = stamp } };
              case null { { item with status = #Sent; sent_message_id = ?msgId; attempted_at_ms = ?stamp; updated_at_ms = stamp } };
            }
          };
          case (#Failed(err)) { { item with status = #Failed; error_message = ?err; attempted_at_ms = ?stamp; updated_at_ms = stamp } };
        };
        replaceScheduled(index, updated);
      };
    }
  };

  func deliverDueScheduled() : async () {
    if (deliveringScheduled) { return };
    if (prodSealedSchedules and messagingDomainCanister != prodThreadMessaging) { return };
    let messaging = switch (messagingDomainCanister) { case (?m) { m }; case null { return } };
    let now = Nat64.fromIntWrap(Time.now() / 1_000_000);
    var due : [Types.ScheduledMessage] = [];
    for (item in scheduled.values()) {
      if (due.size() < SCHEDULED_BATCH and item.status == #Pending and item.scheduled_for_ms <= now) {
        due := due.concat([item]);
      };
    };
    if (due.size() == 0) { return };
    deliveringScheduled := true;
    let chat : actor {
      deliver_scheduled_message : shared (Principal, Text, Text, Text, ?{ kind : Text; ref_id : Text; url : ?Text }, ?Text, ?ScheduledChatNoticeInput) -> async { #Ok : { id : Text }; #Err : Text };
    } = actor (Principal.toText(messaging));
    for (item in due.values()) {
      if (not looksLikePrincipal(item.author)) continue;
      let subject = try { await async { ?Principal.fromText(item.author) } } catch (_) { null };
      let ?author = subject else continue;
      if (not removalReceiver.enter(author)) continue;
      try {
      if (accountAdmissionEnabled) {
        let allowed = await eligibleUsers([item.author]);
        if (allowed.size() == 0 or getScheduled(item.id) != ?item or scheduledFenced(item.id) or messagingDomainCanister != ?messaging) continue;
      };
      let slot = item.scheduled_for_ms;
      if (prodSealedSchedules and (item.chat_type == #Direct or ThreadVetKeys.epoch(item.body) == null)) {
        settleScheduled(item.id, slot, #Failed("Please reschedule this message using encrypted chat"));
        continue;
      };
      switch (scheduledConversation(item)) {
        case null { settleScheduled(item.id, slot, #Failed("No chat to post to")) };
        case (?conversation) {
          if (not looksLikePrincipal(item.author)) {
            settleScheduled(item.id, slot, #Failed("Author is not a blockchain account"));
          } else {
            let attachment = switch (item.image_url) {
              case (?url) { ?{ kind = "image"; ref_id = "sched-" # item.id; url = ?url } };
              case null { null };
            };
            let body = if (item.body == "" and attachment != null) { " " } else { item.body };
            let notice = do ? {
              let metadata = scheduledChatNotices.get(item.id)!;
              if (metadata.slot != slot or metadata.author != item.author) null!;
              { mentions = metadata.mentions; sealed = if (now < slot + 300_000) metadata.sealed else [] }
            };
            try {
              switch (await chat.deliver_scheduled_message(Principal.fromText(item.author), conversation, body, "sched:" # item.id # ":" # Nat64.toText(slot), attachment, item.reply_to_id, notice)) {
                case (#Ok(msg)) { if (not removalReceiver.denied(author) and messagingDomainCanister == ?messaging) settleScheduled(item.id, slot, #Sent(msg.id)) };
                case (#Err(e)) { if (not removalReceiver.denied(author) and messagingDomainCanister == ?messaging) settleScheduled(item.id, slot, #Failed(e)) };
              };
            } catch (_) {
              // Transient call failure: stay Pending, retried next tick.
            };
          };
        };
      };
      } finally { removalReceiver.leave(author) };
    };
    deliveringScheduled := false;
  };

  // ---- Planned pitch-board sub alerts (server timer) ----
  // The board runner registers upcoming sub due times for the current half so
  // the alert still arrives while the phone is locked or the app is closed.
  // Every save replaces the board's whole list; an empty list cancels. The
  // alert carries no child names. Ids match the open-board fan-out
  // (key # "-" # user) so whichever fires first wins and the other is a no-op.
  type ScheduledPitchAlert = { key : Text; due_ms : Nat64; players : ?[PitchSubPush.Players] };
  type PitchSubAlertBoard = { owner : Text; club : Text; users : [Text]; related : Text; alerts : [ScheduledPitchAlert] };
  let pitchSubAlerts : Map.Map<Text, PitchSubAlertBoard>;

  func samePitchWindow(left : ScheduledPitchAlert, right : ScheduledPitchAlert) : Bool {
    if (left.key != right.key or left.players != right.players) return false;
    if (left.due_ms == right.due_ms) return true;
    // A clock acknowledgement can shift the same named window while its
    // device keys are being fetched. Material changes still invalidate it.
    let drift = if (left.due_ms > right.due_ms) left.due_ms - right.due_ms else right.due_ms - left.due_ms;
    left.players != null and drift <= 5_000
  };

  func prodPitchAudience(subject : Principal, club : Text, board : Text, event_id : ?Text, users : [Text]) : async { #Ok : [Text]; #Err : Text } {
    let authority = clubDomainCanister ?? return #Err("Club authority unavailable");
    let service : actor { read_pitch_notice_audience : shared (Principal, Text, Text, ?Text, [Text]) -> async { #Ok : [Text]; #Err : Text } } = actor(authority.toText());
    let result = try { await (with timeout = 12) service.read_pitch_notice_audience(subject, club, board, event_id, users) }
      catch (_) { return #Err("Could not verify the Pitch Board audience") };
    if (clubDomainCanister != ?authority or isFenced(club) or removalReceiver.denied(subject)) return #Err("Pitch authority changed");
    result
  };


  // Keep the short-lived, device-encrypted attachment across upgrades with
  // its schedule. The durable inbox uses opaque player IDs, never names.
  type PitchDevicePreview = {
    owner : Principal; scope : PitchSubPush.Scope; expires : Nat64; rows : [NativeChatPreview.Sealed]
  };
  let pitchSubPreviews : Map.Map<Text, PitchDevicePreview>;

  func removePitchSubPreviewsFor(removed : Text -> Bool) {
    for ((key, preview) in pitchSubPreviews.entries().toArray().values()) {
      let rows = preview.rows.filter(func row = not removed(row.recipient));
      if (removed(preview.owner.toText()) or rows.size() == 0) {
        ignore pitchSubPreviews.remove(key);
      } else if (rows.size() != preview.rows.size()) {
        pitchSubPreviews.add(key, { preview with rows });
      };
    };
  };

  public shared ({ caller }) func relay_pitch_sub_push(
    owner : Principal, scope : PitchSubPush.Scope, audience : [Text], request : PitchSubPush.Request,
  ) : async PitchSubPush.Result {
    if (clubDomainCanister != ?caller or Principal.isAnonymous(owner) or
      removalReceiver.denied(owner) or isFenced(scope.club)) return #Err("Club authority required");
    let related = PitchSubPush.related(scope);
    if (not valid(scope.club) or not valid(scope.board) or related.size() > 200 or audience.size() > 50)
      return #Err("Invalid pitch alert scope");
    let users = try { await usersWithPreferences(audience, PitchSubPush.kind) }
      catch (_) { return #Err("Notification preferences unavailable") };
    if (clubDomainCanister != ?caller or removalReceiver.denied(owner) or isFenced(scope.club)) {
      return #Err("Pitch authority changed");
    };
    switch (request) {
      case (#Targets) {
        let targets = List.empty<NativeChatPreview.Target>();
        for (device in device_tokens.values()) {
          if (targets.size() >= NativeChatPreview.maxTargets) break;
          if (users.any(func user = user == device.user) and
            not device_tokens.any(func other = other.token == device.token and other.user != device.user)) {
            switch (NativeChatPreview.pitchTarget(device.user, device.platform, device.p256dh, device.auth)) {
              case (?target) { targets.add(target) };
              case null {};
            };
          };
        };
        return #Ok(#Targets(targets.toArray()));
      };
      case _ {};
    };
    let now = Nat64.fromIntWrap(Time.now() / 1_000_000);
    let mapKey = owner.toText() # "|" # scope.board;
    let (requested, queuedNow, previewOnly) = switch (request) {
      case (#Schedule(rows)) (rows, false, false);
      case (#Previews(rows)) (rows, false, true);
      case (#Queue(row)) ([row], true, false);
      case (#Targets) return #Err("Invalid pitch alert request");
    };
    if (requested.size() > 30) return #Err("Too many pitch alerts");
    for (alert in requested.values()) {
      if (alert.key.size() > 200 or not PitchSubPush.keyMatches(scope.board, alert.key) or
        alert.due_ms > now + 3 * 60 * 60 * 1000 or alert.sealed.size() > NativeChatPreview.maxTargets or
        not alert.sealed.values().all(NativeChatPreview.valid)) return #Err("Invalid pitch alert");
      switch (alert.players) {
        case (?players) { if (not PitchSubPush.validPlayers(alert.key, players)) return #Err("Invalid substitution player references") };
        case null {};
      };
    };
    let alerts = if (queuedNow or previewOnly) requested else requested.filter(func alert =
      allowPitchSchedule(alert.due_ms, now));
    if (requested.size() > 0 and alerts.size() == 0) return #Ok(#Scheduled(0));
    if (previewOnly) {
      let pending = pitchSubAlerts.get(mapKey) ?? return #Ok(#Scheduled(0));
      if (pending.club != scope.club or pending.related != related) return #Ok(#Scheduled(0));
      var attached = 0;
      for (alert in alerts.values()) {
        let window = pending.alerts.find(func row = samePitchWindow(row, alert)) ?? continue;
        if (window.due_ms > now and storePitchDevicePreview(owner, scope, users, alert, window.due_ms)) attached += 1;
      };
      return #Ok(#Scheduled(attached));
    };
    if (not queuedNow) {
      let previous = pitchSubAlerts.get(mapKey);
      switch (previous) {
        case (?prior) {
          // The browser drops the elapsed window from the next schedule
          // before the ten-second timer may have seen it. Queue fresh due
          // windows before replacing the schedule, within the same match.
          if ((prior.related == related or (scope.event == null and prior.related == related # "\u{1F}")) and
            (prior.club == scope.club or (alerts.size() == 0 and scope.club == "none"))) {
            let due = freshDuePitchAlerts(prior, now);
            if (due.size() > 0 and not (await* enqueueDuePitchAlerts<system>(mapKey, prior, due))) {
              // A pause still cancels future alerts if the recipient check for
              // one already-due change is temporarily unavailable.
              if (alerts.size() == 0 and pitchSubAlerts.get(mapKey) == previous and clubDomainCanister == ?caller and
                not removalReceiver.denied(owner) and not isFenced(prior.club)) {
                pitchSubAlerts.add(mapKey, { prior with alerts = due });
                for (alert in prior.alerts.values()) removeFuturePitchPreview(owner, prior.club, alert, now);
                return #Ok(#Scheduled(0));
              };
              return #Err("Could not settle the due Pitch Board windows; retry the schedule");
            };
          };
          if (pitchSubAlerts.get(mapKey) != previous or clubDomainCanister != ?caller or
            removalReceiver.denied(owner) or isFenced(scope.club)) return #Err("Pitch Board schedule changed");
          for (alert in prior.alerts.values()) {
            if (prior.related == related and prior.club == scope.club and alerts.any(func row = samePitchWindow(row, alert))) continue;
            removeFuturePitchPreview(owner, prior.club, alert, now);
          };
        };
        case null {
          var mine = 0;
          for ((k, _) in pitchSubAlerts.entries()) { if (Text.startsWith(k, #text (owner.toText() # "|"))) mine += 1 };
          if (alerts.size() > 0 and (mine >= 5 or pitchSubAlerts.size() >= 2000)) return #Err("Too many active boards");
        };
      };
    };
    for (alert in alerts.values()) {
      ignore storePitchDevicePreview(owner, scope, users, alert, if (queuedNow) now else alert.due_ms);
    };
    if (queuedNow) {
      let alert = alerts[0];
      let inboxRelated = switch (alert.players) {
        case (?players) PitchSubPush.inboxRelated(scope, players);
        case null related;
      };
      var created = 0;
      for (user in PitchSubPush.recipients(alert.key, owner.toText(), users).values()) {
        if (queuePitchSubAlert(alert.key, user, scope.club, inboxRelated, now)) created += 1;
      };
      if (created > 0) wakeNativeSender<system>();
      #Ok(#Queued(created))
    } else {
      if (alerts.size() == 0) ignore pitchSubAlerts.remove(mapKey)
      else pitchSubAlerts.add(mapKey, {
        owner = owner.toText(); club = scope.club; users; related;
        alerts = alerts.map(func alert = { key = alert.key; due_ms = alert.due_ms; players = alert.players })
      });
      #Ok(#Scheduled(alerts.size()))
    }
  };

  func removeFuturePitchPreview(owner : Principal, club : Text, alert : ScheduledPitchAlert, now : Nat64) {
    if (alert.due_ms <= now) return;
    let key = PitchSubPush.previewKey(alert.key, owner.toText());
    let preview = pitchSubPreviews.get(key) ?? return;
    if (preview.owner == owner and preview.scope.club == club) ignore pitchSubPreviews.remove(key);
  };

  func storePitchDevicePreview(owner : Principal, scope : PitchSubPush.Scope, users : [Text], alert : PitchSubPush.Alert, due : Nat64) : Bool {
    if (alert.sealed.size() == 0 or alert.key.size() > 128 or pitchSubPreviews.size() >= 512) return false;
    let recipients = PitchSubPush.recipients(alert.key, owner.toText(), users);
    let rows = alert.sealed.filter(func row = recipients.any(func user = user == row.recipient));
    let previewKey = PitchSubPush.previewKey(alert.key, owner.toText());
    if (rows.size() == 0 or pitchSubPreviews.get(previewKey) != null) return false;
    pitchSubPreviews.add(previewKey, { owner; scope; expires = due + 300_000; rows });
    true
  };

  func queuePitchSubAlert(key : Text, user : Text, club : Text, related : Text, now : Nat64) : Bool {
    let id = key # "-" # user;
    if (recipientFenced(user) or not recipientAllowed(user, PitchSubPush.kind) or get(id) != null) return false;
    hintNativePitchPush(items.size(), id);
    items := items.concat([{
      id; user; club; kind = PitchSubPush.kind; body = PitchSubPush.summary; idempotency_key = key;
      status = #Pending; attempts = 0; next_attempt_ms = 0; read = false;
      related_id = if (related == "") null else ?related; created_at_ms = now
    } : Types.Notification]);
    true
  };

  public shared ({ caller }) func schedule_pitch_sub_alerts(
    board : Text, club : Text, inputUsers : [Text], related : Text, alerts : [{ key : Text; due_ms : Nat64 }], event_id : ?Text,
  ) : async { #Ok : Nat; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      authenticated(caller);
      if (Principal.isAnonymous(caller)) return #Err("Sign in required");
      if (not valid(board) or board.size() > 200 or not valid(club) or related.size() > 200) return #Err("Invalid board");
      if (alerts.size() > 30 or inputUsers.size() > 50) return #Err("Too many alerts or recipients");
      let owner = caller.toText();
      let mapKey = owner # "|" # board;
      if (openCloudProdNativeQueue and (related != board or related.contains(#char '\u{1F}') or (event_id ?? "").contains(#char '\u{1F}'))) {
        return #Err("Invalid board reference");
      };
      let destination = if (openCloudProdNativeQueue) related # "\u{1F}" # (event_id ?? "") else related;
      if (alerts.size() == 0) {
        // Cancel future windows immediately; the timer still authorizes any
        // freshly due windows from the same match before enqueueing them.
        switch (pitchSubAlerts.get(mapKey)) {
          case (?entry) {
            if (entry.related == destination and (entry.club == club or club == "none")) {
              let due = freshDuePitchAlerts(entry, Nat64.fromIntWrap(Time.now() / 1_000_000));
              if (due.size() > 0) pitchSubAlerts.add(mapKey, { entry with alerts = due })
              else ignore pitchSubAlerts.delete(mapKey);
            } else ignore pitchSubAlerts.delete(mapKey);
          };
          case null {};
        };
        return #Ok(0);
      };
      do { let r = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); r };
      if (isFenced(club)) return #Err("Club is temporarily locked for a transfer");
      let now = Nat64.fromIntWrap(Time.now() / 1_000_000);
      let horizon = now + 3 * 60 * 60 * 1000;
      for (a in alerts.values()) {
        if (not valid(a.key) or PitchSubPush.isPersonal(a.key) or a.key.size() > 200 or a.due_ms > horizon) return #Err("Invalid alert");
      };
      let accepted = alerts.filter(func alert = allowPitchSchedule(alert.due_ms, now));
      if (accepted.size() == 0) return #Ok(0);
      var users : [Text] = [];
      for (raw in inputUsers.values()) {
        let text = switch (Text.stripStart(raw, #text "principal:")) { case (?bare) bare; case null raw };
        let parsed = try { await async { ?Principal.fromText(text) } } catch (_) { null };
        let ?principal = parsed else return #Err("Invalid recipient");
        if (Principal.isAnonymous(principal)) return #Err("Invalid recipient");
        let user = principal.toText();
        if (not users.any(func(u) = u == user)) users := users.concat([user]);
      };
      if (pitchSubAlerts.get(mapKey) == null) {
        var mine = 0;
        for ((k, _) in pitchSubAlerts.entries()) { if (Text.startsWith(k, #text (owner # "|"))) mine += 1 };
        if (mine >= 5 or pitchSubAlerts.size() >= 2000) return #Err("Too many active boards");
      };
      if (openCloudProdNativeQueue) {
        switch (await prodPitchAudience(caller, club, board, event_id, users)) {
          case (#Err(reason)) return #Err(reason);
          case (#Ok(audience)) { users := audience };
        };
      };
      let previous = pitchSubAlerts.get(mapKey);
      switch (previous) {
        case (?entry) {
          if (entry.club == club and entry.related == destination) {
            let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
            let due = freshDuePitchAlerts(entry, stamp);
            if (due.size() > 0 and not (await* enqueueDuePitchAlerts<system>(mapKey, entry, due))) {
              return #Err("Could not settle the due Pitch Board windows; retry the schedule");
            };
          };
        };
        case null {};
      };
      if (pitchSubAlerts.get(mapKey) != previous or isFenced(club) or removalReceiver.denied(caller)) {
        return #Err("Pitch Board schedule changed");
      };
      pitchSubAlerts.add(mapKey, { owner; club; users; related = destination;
        alerts = accepted.map(func alert = { alert with players = null }) });
      #Ok(accepted.size())
    } finally { removalReceiver.leave(caller) };
  };

  // Reject a stale schedule submitted by a client. Once registered, allow a
  // short outage in the production recipient lookup without losing the alert.
  transient let pitchSubAdmissionGraceMs : Nat64 = 60_000;
  transient let pitchSubDeliveryGraceMs : Nat64 = 180_000;

  func allowPitchSchedule(due : Nat64, now : Nat64) : Bool {
    due >= now or now - due <= pitchSubAdmissionGraceMs
  };

  func freshDuePitchAlerts(entry : PitchSubAlertBoard, now : Nat64) : [ScheduledPitchAlert] {
    entry.alerts.filter(func alert = alert.due_ms <= now and now - alert.due_ms <= pitchSubDeliveryGraceMs)
  };

  func enqueueDuePitchAlerts<system>(mapKey : Text, entry : PitchSubAlertBoard, due : [ScheduledPitchAlert]) : async* Bool {
    if (isFenced(entry.club) or recipientFenced(entry.owner)) return false;
    let destination = Text.split(entry.related, #char '\u{1F}');
    let board = destination.next() ?? "";
    let linked = switch (destination.next()) { case (?"") null; case other other };
    let authority = clubDomainCanister;
    let recipients = if (openCloudProdNativeQueue) {
      let audience = switch (await prodPitchAudience(Principal.fromText(entry.owner), entry.club, board, linked, entry.users)) {
        case (#Ok(users)) users;
        case (#Err(_)) return false;
      };
      try { await usersWithPreferences(audience, "pitch_board_substitution") } catch (_) { return false };
    } else entry.users;
    if (clubDomainCanister != authority or pitchSubAlerts.get(mapKey) != ?entry or isFenced(entry.club) or recipientFenced(entry.owner)) return false;
    let related = if (board == "") null
      else if (linked == null or Text.startsWith(board, #text "event-group-")) ?board
      else ?entry.related;
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    var created = false;
    for (alert in due.values()) {
      if (stamp > alert.due_ms + pitchSubDeliveryGraceMs) continue;
      let inboxRelated = switch (alert.players) {
        case (?players) PitchSubPush.inboxRelated({ board; club = entry.club; event = linked }, players);
        case null related ?? "";
      };
      for (user in PitchSubPush.recipients(alert.key, entry.owner, recipients).values()) {
        if (queuePitchSubAlert(alert.key, user, entry.club, inboxRelated, stamp)) created := true;
      };
    };
    if (created) wakeNativeSender<system>();
    true
  };

  transient var pitchSubDeliveryRunning = false;

  func deliverDuePitchSubAlerts<system>() : async () {
    if (pitchSubDeliveryRunning) return;
    pitchSubDeliveryRunning := true;
    try {
      let now = Nat64.fromIntWrap(Time.now() / 1_000_000);
      for ((key, preview) in pitchSubPreviews.entries().toArray().values()) {
        if (preview.expires <= now) ignore pitchSubPreviews.remove(key);
      };
      for ((mapKey, entry) in pitchSubAlerts.entries().toArray().values()) {
        if (pitchSubAlerts.get(mapKey) != ?entry) continue;
        if (not entry.alerts.any(func alert = alert.due_ms <= now)) continue;
        let due = freshDuePitchAlerts(entry, now);
        if (due.size() > 0 and not (await* enqueueDuePitchAlerts<system>(mapKey, entry, due))) continue;
        let rest = entry.alerts.filter(func alert = alert.due_ms > now);
        if (rest.size() == 0) ignore pitchSubAlerts.delete(mapKey)
        else pitchSubAlerts.add(mapKey, { entry with alerts = rest });
      };
    } finally { pitchSubDeliveryRunning := false };
  };

  transient let _scheduledTimer = Timer.recurringTimer<system>(#seconds(300), func() : async () {
    try { await deliverDueScheduled() } catch (_) { deliveringScheduled := false };
  });

  // ======================================================================
  // Message digests
  // ======================================================================

  func findDigestIndex(id : Text) : ?Nat {
    var index = 0;
    for (item in digests.values()) {
      if (item.id == id) { return ?index };
      index += 1;
    };
    null
  };

  // Worker guarded: digest items are produced by the classification job that
  // reads chat messages, not directly by end users.
  public shared ({ caller }) func record_digest_item(
    id : Text,
    message_id : Text,
    message_type : Types.DigestSource,
    chat_scope_id : Text,
    message_created_at_ms : Nat64,
    classification : Types.DigestClassification,
    summary : Text,
    topic : ?Text,
    mentions : [Text],
    provider : ?Text,
  ) : async Types.DigestResult {
    worker(caller);
    if (not valid(id) or not valid(message_id) or not valid(chat_scope_id)) {
      return #Err("Invalid digest fields");
    };
    switch (findDigestIndex(id)) {
      case (?index) { #Ok(digests[index]) };
      case null {
        let item : Types.DigestItem = {
          id; message_id; message_type; chat_scope_id; message_created_at_ms;
          classification; summary; topic; mentions; provider;
          digested_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000);
        };
        digests := digests.concat([item]);
        #Ok(item)
      };
    }
  };

  public query ({ caller }) func get_digest(source : Types.DigestSource, chat_scope_id : Text, since_ms : Nat64, limit : Nat16) : async Types.DigestResults {
    denyLegacyAccountQuery();
    authenticated(caller);
    if (not valid(chat_scope_id)) { return #Err("Invalid chat scope") };
    if (limit == 0 or limit > 500) { return #Err("Invalid page size") };
    var res : [Types.DigestItem] = [];
    for (item in digests.values()) {
      if (res.size() < Nat16.toNat(limit) and item.message_type == source and item.chat_scope_id == chat_scope_id and item.message_created_at_ms >= since_ms) {
        res := res.concat([item]);
      };
    };
    #Ok(res)
  };

  // ======================================================================
  // Notification preferences
  // ======================================================================

  public query ({ caller }) func get_preferences(user : Text) : async Types.Preferences {
    denyLegacyAccountQuery();
    if (user != caller.toText()) Runtime.trap("Not your preferences");
    authenticated(caller);
    switch (findPreference(user)) {
      case (?prefs) { prefs };
      case null { defaultPreferences(user) };
    }
  };

  public shared ({ caller }) func upsert_preferences(user : Text, input : Types.PreferencesInput) : async Types.PreferencesResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    if (not (do { let removalReply = await ownsInbox(caller, user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) return #Err("Not your preferences");
    authenticated(caller);
    if (not valid(user)) { return #Err("Invalid user") };
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    switch (findPreferenceIndex(user)) {
      case (?index) {
        let existing = preferences[index];
        let updated : Types.Preferences = {
          input with
          user;
          created_at_ms = existing.created_at_ms;
          updated_at_ms = stamp;
        };
        preferences := Array.tabulate<Types.Preferences>(preferences.size(), func(position) {
          if (position == index) { updated } else { preferences[position] }
        });
        #Ok(updated)
      };
      case null {
        let created : Types.Preferences = { input with user; created_at_ms = stamp; updated_at_ms = stamp };
        preferences := preferences.concat([created]);
        #Ok(created)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  // ======================================================================
  // Push alert settings
  // NOTE: public.push_alert_settings has no user_id column in the real
  // schema — it is a single admin-configured row that drives push-failure
  // alerting, not a per-user settings table. Modelled here as a singleton;
  // token registration and per-recipient push preferences remain out of
  // scope / on Supabase.
  // ======================================================================

  func defaultPushAlertSettings() : Types.PushAlertSettings {
    {
      failure_threshold_percent = 20;
      check_window_hours = 24;
      min_notifications = 10;
      cooldown_hours = 6;
      alerts_enabled = true;
      updated_at_ms = 0;
      updated_by = null;
    }
  };

  public query ({ caller }) func get_push_alert_settings() : async Types.PushAlertSettings {
    denyLegacyAccountQuery();
    authenticated(caller);
    switch (push_settings) {
      case (?settings) { settings };
      case null { defaultPushAlertSettings() };
    }
  };

  public shared ({ caller }) func upsert_push_alert_settings(input : Types.PushAlertSettingsInput) : async Types.PushAlertSettings {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    switch (await appAdminOnly(caller)) {
      case (#Err(e)) throw Error.reject(e);
      case (#Ok) {};
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    if (input.failure_threshold_percent > 100 or input.check_window_hours == 0 or input.cooldown_hours > 8760) throw Error.reject("Invalid alert settings");
    let updated : Types.PushAlertSettings = {
      input with
      updated_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000);
      updated_by = ?Principal.toText(caller);
    };
    push_settings := ?updated;
    updated
  
    } finally { removalReceiver.leave(caller) };
  };

  // ======================================================================
  // Chat notification side-effects
  // Per-recipient fan-out triggered by a new chat message. Idempotent per
  // message id: once a message_id has been processed, repeat calls (e.g.
  // retried client-side side-effect dispatch) are no-ops that report 0
  // newly-created notifications instead of erroring or double-enqueuing.
  // Recipients present in mute_list are skipped (muted conversation/thread),
  // as are recipients with the "message" category disabled in their stored
  // Preferences (see recipientAllowed/categoryAllowed above).
  // ======================================================================

  func chatMessageProcessed(message_id : Text) : Bool {
    chat_notified_messages.any(func(id) = id == message_id)
  };

  // A short-lived, device-encrypted attachment for delivery across upgrades.
  // The inbox does not carry the attachment.
  type NativeChatDeliveryPreview = {
    sender : Text; scope : Text; binding : Text; expires : Nat64; rows : [NativeChatPreview.Sealed];
  };
  let nativeChatPreviews : Map.Map<Text, NativeChatDeliveryPreview>;

  func removeNativeChatPreviewsFor(removed : Text -> Bool) {
    for ((id, preview) in nativeChatPreviews.entries().toArray().values()) {
      if (removed(preview.sender) or preview.rows.any(func row = removed(row.recipient))) {
        ignore nativeChatPreviews.remove(id);
      };
    };
  };

  func expireNativeChatPreviews(now : Nat64) {
    for ((id, preview) in nativeChatPreviews.entries().toArray().values()) {
      if (preview.expires <= now) ignore nativeChatPreviews.remove(id);
    };
  };

  public shared ({ caller }) func list_native_chat_preview_targets(users : [Text]) : async [NativeChatPreview.Target] {
    if (caller == Principal.anonymous() or messagingDomainCanister != ?caller or users.size() > 500) return [];
    let allowed = try { await usersWithPreferences(users, "native_chat_preview") } catch (_) { return [] };
    if (messagingDomainCanister != ?caller) return [];
    let recipients = Map.empty<Text, Bool>();
    for (user in allowed.values()) {
      if (recipientAllowed(user, "native_chat_preview")) recipients.add(user, true);
    };
    let targets = List.empty<NativeChatPreview.Target>();
    for (device in device_tokens.values()) {
      if (targets.size() >= NativeChatPreview.maxTargets) break;
      if (recipients.get(device.user) != null) {
        switch (NativeChatPreview.target(device.user, device.platform, device.p256dh, device.auth)) {
          case (?target) { targets.add(target) };
          case null {};
        };
      };
    };
    targets.toArray()
  };

  public shared ({ caller }) func record_chat_notify_batch(
    message_id : Text,
    conversation_id : Text,
    sender : Text,
    preview : Text,
    recipients : [Text],
    mute_list : [Text],
  ) : async Types.ChatNotifyBatchResult {
    await* recordChatNotifyBatch(caller, message_id, conversation_id, sender, preview, recipients, mute_list, null)
  };

  public shared ({ caller }) func record_chat_notify_batch_with_previews(
    message_id : Text, conversation_id : Text, sender : Text, preview : Text, recipients : [Text], mute_list : [Text],
    binding : Text, sealed : [NativeChatPreview.Sealed],
  ) : async Types.ChatNotifyBatchResult {
    if (messagingDomainCanister != ?caller or caller == Principal.anonymous()) return #Err("Messaging authority required");
    await* recordChatNotifyBatch(caller, message_id, conversation_id, sender, preview, recipients, mute_list, ?{ binding; rows = sealed })
  };

  func recordChatNotifyBatch(
    caller : Principal, message_id : Text, conversation_id : Text, sender : Text, preview : Text, recipients : [Text], mute_list : [Text],
    sealed_preview : ?{ binding : Text; rows : [NativeChatPreview.Sealed] },
  ) : async* Types.ChatNotifyBatchResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    authenticated(caller);
    if (not valid(message_id) or not valid(conversation_id) or not valid(sender)) {
      return #Err("Invalid chat notify fields");
    };
    if (recipients.size() > 500) { return #Err("Invalid recipient count") };
    // Caller rules: the configured messaging_domain canister is trusted
    // (it expands recipients and mutes canister-side). Any other caller may
    // only fan out their own messages, and their mute list is ignored —
    // mute state is private to messaging_domain.
    let fromMessagingDomain = switch (messagingDomainCanister) {
      case (?md) { md.equal(caller) };
      case null { false };
    };
    if (openCloudProdNativeQueue and not fromMessagingDomain) return #Err("Chat notices require the messaging authority");
    if (openCloudDevNativeQueue and not fromMessagingDomain and Text.startsWith(message_id, #text "encrypted-")) {
      return #Err("Encrypted DM notices require the messaging authority");
    };
    if (not fromMessagingDomain and Principal.toText(caller) != sender) {
      return #Err("Sender must match caller");
    };
    if (not fromMessagingDomain) do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    let effective_mute_list = if (fromMessagingDomain) { mute_list } else { [] };
    let previewConfig = if (fromMessagingDomain) sealed_preview else null;
    if (chatMessageProcessed(message_id)) { return #Ok(0) };
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    if (accountAdmissionEnabled and recipients.size() > 200 and not fromMessagingDomain) return #Err("Recipient admission batch exceeds 200");
    // Push title like email mode: "Sender · Chat" (sender only for DMs).
    // Name lookup is best-effort; failure leaves the generic title.
    let parts = Iter.toArray(Text.split(preview, #char '\u{1F}'));
    let (chatName, text) = if (fromMessagingDomain and parts.size() >= 2) (parts[0], parts[1]) else ("", preview);
    let replyAuthor = if (fromMessagingDomain and parts.size() >= 3) parts[2] else "";
    let mentioned : [Text] = if (fromMessagingDomain and parts.size() >= 4 and parts[3] != "") Iter.toArray(Text.split(parts[3], #char ',')) else [];
    let reactionMessage = if (fromMessagingDomain and parts.size() == 5 and parts[4] != "") ?parts[4] else null;
    let senderName = await chatSenderName(sender);
    let title = if (senderName == "") chatName else if (chatName == "") senderName else senderName # " · " # chatName;
    let storedBody = if (title == "") text else title # "\u{1F}" # text;
    var allowedRecipients = recipients;
    if (accountAdmissionEnabled) {
      allowedRecipients := [];
      var offset = 0;
      while (offset < recipients.size()) {
        let chunk = Array.tabulate<Text>(Nat.min(200, recipients.size() - offset), func i = recipients[offset + i]);
        allowedRecipients := allowedRecipients.concat(await eligibleUsers(chunk));
        if (removalReceiver.denied(caller) or (fromMessagingDomain and messagingDomainCanister != ?caller))
          throw Error.reject("Messaging authority changed");
        offset += chunk.size();
      };
    };
    var prefsAllowed = allowedRecipients;
    if (openCloudProdNativeQueue) {
      try { prefsAllowed := await usersWithPreferences(allowedRecipients, "message_chat") }
      catch (_) { return #Err("Notification preferences unavailable") };
    };
    if (removalReceiver.denied(caller) or (fromMessagingDomain and messagingDomainCanister != ?caller)) return #Err("Messaging authority changed");
    if (chatMessageProcessed(message_id)) return #Ok(0);
    var created : Nat16 = 0;
    for (recipient in recipients.values()) {
      let muted = effective_mute_list.any(func(m) = m == recipient);
      let kind = if (reactionMessage != null) "message_reaction" else chatKind(recipient, replyAuthor, mentioned);
      if (prefsAllowed.any(func(u) = u == recipient) and valid(recipient) and recipient != sender and not muted and recipientAllowed(recipient, kind)) {
        let id = "chat-" # message_id # "-" # recipient;
        switch (get(id)) {
          case (?_) {};
          case null {
            let notification : Types.Notification = {
              id;
              user = recipient;
              club = conversation_id;
              kind;
              body = storedBody;
              idempotency_key = reactionMessage ?? message_id;
              status = #Pending;
              attempts = 0;
              next_attempt_ms = 0;
              read = false;
              related_id = ?conversation_id;
              created_at_ms = stamp;
            };
            items := items.concat([notification]);
            switch (previewConfig) {
              case (?config) {
                if (nativeChatPreviews.size() < 2048 and not recipientFenced(sender) and valid(config.binding) and config.rows.size() <= NativeChatPreview.maxTargets and
                  recipientAllowed(recipient, "native_chat_preview")) {
                  let rows = config.rows.filter(func row = row.recipient == recipient and NativeChatPreview.valid(row));
                  if (rows.size() > 0) nativeChatPreviews.add(id, { sender; scope = conversation_id; binding = config.binding; expires = stamp + 300_000; rows });
                };
              };
              case null {};
            };
            created += 1;
            if (nativeNotificationKindAllowed(notification)) wakeNativeSender<system>();
          };
        };
      };
    };
    chat_notified_messages := chat_notified_messages.concat([message_id]);
    #Ok(created)
  
    } finally { removalReceiver.leave(caller) };
  };

  // ======================================================================
  // Bulk preferences listing (admin aggregate views)
  // See Types.PreferencesPage NOTE: club_id is accepted for parity with
  // other admin aggregate endpoints across the app, but preferences rows
  // carry no club_id in the real schema, so this paginates the full set.
  // ======================================================================

  public query ({ caller }) func list_preferences_by_club(club_id : Text, limit : Nat32, offset : Nat32) : async Types.PreferencesPageResult {
    governorOnly(caller);
    if (not valid(club_id)) { return #Err("Invalid club") };
    let boundedLimit = Nat32.min(limit, 500);
    let start = Nat.min(Nat32.toNat(offset), preferences.size());
    let end = Nat.min(start + Nat32.toNat(boundedLimit), preferences.size());
    let page = Array.tabulate<Types.Preferences>(end - start, func(i) = preferences[start + i]);
    #Ok({ items = page; total = Nat.toNat32(preferences.size()) })
  };

  public shared ({ caller }) func list_admin_preferences(limit : Nat32, offset : Nat32) : async Types.PreferencesPageResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced");
    try {
      await admitAccount(caller);
      switch (await appAdminOnly(caller)) { case (#Err(e)) return #Err(e); case (#Ok) {} };
      if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
      if (limit == 0 or limit > 500) return #Err("Invalid page size");
      let start = Nat.min(Nat32.toNat(offset), preferences.size());
      let end = Nat.min(start + Nat32.toNat(limit), preferences.size());
      #Ok({ items = Array.tabulate<Types.Preferences>(end - start, func i = preferences[start + i]); total = Nat.toNat32(preferences.size()) })
    } finally { removalReceiver.leave(caller) }
  };

  // ======================================================================
  // Device push tokens
  // Narrow TEST transport authority; Supabase has no notification database.
  // Native wake-up: a content-free POST to the environment's fixed sender. It carries
  // no keys, tokens, recipients or text; the sender then reserves work itself.
  type WakeHeader = { name : Text; value : Text };
  type WakeResponse = { status : Nat; headers : [WakeHeader]; body : Blob };
  transient let wakeManagement : actor {
    http_request : shared {
      url : Text; max_response_bytes : ?Nat64; method : { #get; #head; #post };
      headers : [WakeHeader]; body : ?Blob; transform : ?{
        function : shared query ({ response : WakeResponse; context : Blob }) -> async WakeResponse; context : Blob };
      is_replicated : ?Bool;
    } -> async WakeResponse;
  } = actor "aaaaa-aa";
  transient var nativeWakePending = false;
  transient var nativeWakeRequested = false;
  transient var nativeBackupCursor = 0;
  // Native push runs only on the TEST base queue and the LIVE base queue; LIVE
  // delivers solely to the approved recipient allowlist until widened.
  transient let liveNativeQueue = "w263o-3aaaa-aaaai-ayesq-cai";
  // LIVE second member group's queue: same LIVE sender, same pilot/rollout rules.
  transient let liveGroupNativeQueues = ["zu4gk-vqaaa-aaaal-qxp5a-cai"];
  func isLiveNativeQueue(me : Text) : Bool { me == liveNativeQueue or liveGroupNativeQueues.find(func q = q == me) != null };
  transient let liveNativeRecipients = ["uuq6o-np4vy-sv6o7-ongim-26u3l-uje3n-abouz-7fi33-fwbkk-np27z-rae"];
  transient let openCloudDevNativeQueue =
    accountAdmissionAuthority == ?Principal.fromText("h5lly-yyaaa-aaac5-aadqq-cai") and
    (Principal.fromActor(this).toText() == "gxejc-2iaaa-aaac5-aadxq-cai" or
     Principal.fromActor(this).toText() == "fouiy-qaaaa-aaac5-aad6a-cai");
  transient let openCloudProdNativeQueue =
    accountAdmissionAuthority == ?Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai") and
    (Principal.fromActor(this).toText() == "eslcn-laaaa-aaac5-aaehq-cai" or
     Principal.fromActor(this).toText() == "hl3dx-biaaa-aaac5-aaeoa-cai");
  func restrictedDevPushFields(id : Text, key : Text, kind : Text) : Bool {
    kind == "native_test" or Text.startsWith(id, #text "chat-encrypted-") or Text.startsWith(key, #text "encrypted-")
  };
  func prodNativeKind(kind : Text) : Bool {
    if (RewardEvents.receiptKind(kind)) return true;
    switch (kind) {
      case ("native_test" or "message_chat" or "message_mention" or "message_reply" or "message_reaction" or
        "event_invite" or "event_updated" or "event_cancelled" or "event_reminder" or "event_view_reminder" or
        "event_note" or "event_points_reminder" or "rsvp_update" or "duty_assigned" or "duty_completed" or "duty_reminder" or
        "photo_prompt_reminder" or "photo_uploaded" or "photo_comment" or "photo_reaction" or "comment_reply" or "comment_reaction" or
        "pitch_board_substitution" or "pitch_board_formation" or "pitch_board_team_size" or "pitch_board_half_time" or "pitch_board_full_time" or "pitch_board_game_linked" or
        "club_invite" or "team_invite" or "join_request" or "join_request_approved" or "join_request_declined" or
        "role_assigned" or "role_removed" or "membership_removed" or "club_news" or "fee_reminder" or "payment_reminder" or "competition_broadcast" or "update_reminder") true;
      case (kind) trustedClubNoticeKind(kind);
    }
  };
  func trustedClubNoticeKind(kind : Text) : Bool {
    switch (kind) {
      case ("team_approved" or "team_rejected" or "guardian_added" or "season_published" or "season_archived") true;
      case (_) false;
    }
  };
  func nativeNotificationKindAllowed(item : Types.Notification) : Bool {
    if (item.kind == "schedule_refresh") return false;
    if (openCloudProdNativeQueue) {
      if (RewardEvents.receiptKind(item.kind)) {
        return prodNativeKind(item.kind) and Text.startsWith(item.id, #text "reward:") and item.id == item.idempotency_key;
      };
      if (item.kind == "update_reminder") return UpdateReminderAccess.pushTarget(item.related_id) != null;
      if (item.kind == "native_test") return item.id == item.idempotency_key and Text.startsWith(item.id, #text ("native-test-" # item.user # "-"));
      if (trustedClubNoticeKind(item.kind) or item.kind == "join_request_declined") {
        return Text.startsWith(item.idempotency_key, #text "trusted-membership:") and item.id == item.idempotency_key # "-" # item.user
      };
      return prodNativeKind(item.kind);
    };
    if (not openCloudDevNativeQueue) return true;
    if (item.kind == PitchSubPush.kind and PitchSubPush.isPersonal(item.idempotency_key)) {
      return item.id == item.idempotency_key # "-" # item.user
    };
    if (item.kind == "native_test") {
      return item.id == item.idempotency_key and Text.startsWith(item.id, #text ("native-test-" # item.user # "-"))
    };
    item.kind == "message_chat" and Text.startsWith(item.idempotency_key, #text "encrypted-") and
      item.id == "chat-" # item.idempotency_key # "-" # item.user
  };
  func nativeSenderUrl() : ?Text {
    let me = Principal.fromActor(this).toText();
    if (me == "jfcdq-yiaaa-aaaal-qxloa-cai" or openCloudDevNativeQueue) return ?"https://ecsdwrarzfexssxtrymj.supabase.co/functions/v1/icp-dev-push-sender";
    if (openCloudProdNativeQueue or isLiveNativeQueue(me)) return ?"https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/icp-dev-push-sender";
    null
  };
  func nativeRecipientAllowed(user : Text) : Bool {
    if (openCloudProdNativeQueue) return NativeRolloutPolicy.allMembersEnabled(nativePushRollout);
    NativeRolloutPolicy.allowed(openCloudDevNativeQueue or isLiveNativeQueue(Principal.fromActor(this).toText()),
      not openCloudDevNativeQueue and liveNativeRecipients.find(func r = r == user) != null, nativePushRollout)
  };
  // Separate governor action. Code upgrades preserve the delivery switch.
  public shared ({ caller }) func configure_native_push_rollout(enabled : Bool, expected_worker : Principal) : async { #Ok : Nat64; #Err : Text } {
    governorOnly(caller);
    if (nativeSenderUrl() == null or nativePushWorker != ?expected_worker or Principal.isAnonymous(expected_worker)) return #Err("Native sender binding changed");
    if (items.any(func n = n.status == #Processing)) return #Err("Settle active delivery before changing rollout");
    switch (nativePushRollout) {
      case (?s) { if (s.enabled == enabled) return #Ok(s.started_at_ms) };
      case null { if (not enabled) return #Ok(0) };
    };
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    let boundary = if (enabled) stamp else switch (nativePushRollout) { case (?s) s.started_at_ms; case null stamp };
    nativePushRollout := ?{ enabled; started_at_ms = boundary };
    if (enabled) wakeNativeSender<system>();
    #Ok(boundary)
  };
  public query func native_push_rollout() : async ?NativeRolloutPolicy.State { nativePushRollout };
  func wakeNativeSender<system>() {
    if (nativePushWorker == null) return;
    if (nativeWakePending) { nativeWakeRequested := true; return };
    scheduleNativeWake<system>(0)
  };

  // A budget-limited worker can ask for a new run after releasing its lock.
  // This uses the same content-free, coalesced wake as a newly queued alert.
  public shared ({ caller }) func request_native_push_continuation() : async { #Ok; #Err : Text } {
    if (caller.isAnonymous() or nativePushWorker != ?caller) return #Err("Native sender required");
    if (nativeSenderUrl() == null) return #Err("Native push queue only");
    wakeNativeSender<system>();
    #Ok
  };

  func scheduleNativeWake<system>(attempt : Nat) {
    let url = switch (nativeSenderUrl()) { case (?u) u; case null return };
    let expectedWorker = nativePushWorker;
    if (expectedWorker == null) return;
    nativeWakePending := true;
    let delay = if (attempt == 0) 0 else NativeWakePolicy.retrySeconds;
    ignore Timer.setTimer<system>(#seconds delay, func() : async () {
      if (nativePushWorker != expectedWorker) {
        nativeWakePending := false;
        nativeWakeRequested := false;
        return
      };
      var status : ?Nat = null;
      try {
        let request = {
          url;
          max_response_bytes = ?(1024 : Nat64); method = #post; headers = []; body = null;
          transform = null; is_replicated = ?false;
        };
        let response = if (Runtime.envVar<system>("IGNITE_CLOUD_ENGINE") == ?"1") {
          await wakeManagement.http_request(request)
        } else {
          await (with cycles = 300_000_000) wakeManagement.http_request(request)
        };
        status := ?response.status
      } catch (_) {};
      nativeWakePending := false;
      if (nativePushWorker != expectedWorker) { nativeWakeRequested := false; return };
      if (NativeWakePolicy.retry(attempt, status)) {
        scheduleNativeWake<system>(attempt + 1)
      } else if (nativeWakeRequested) {
        nativeWakeRequested := false;
        wakeNativeSender<system>()
      };
    });
  };

  public shared ({ caller }) func configure_native_push_worker(candidate : Principal) : async { #Ok; #Err : Text } {
    governorOnly(caller);
    if (nativeSenderUrl() == null) return #Err("Native push queue only");
    if (candidate == Principal.anonymous()) return #Err("Invalid sender");
    if (nativePushWorker == ?candidate) return #Ok;
    if (nativePushWorker != null or items.any(func n = n.status == #Processing)) return #Err("Existing delivery must be settled before handover");
    nativePushWorker := ?candidate;
    if (openCloudProdNativeQueue and nativePushRollout == null) {
      nativePushRollout := ?{ enabled = false; started_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000) };
    };
    #Ok
  };

  // Caller-owned native test alert: queues one generic app-scope item for the
  // caller only, through the normal fast-sender path. At most one per minute.
  public shared ({ caller }) func queue_my_native_test_alert() : async { #Ok : Text; #Err : Text } {
    if (caller == Principal.anonymous()) return #Err("Sign in required");
    if (nativeSenderUrl() == null or nativePushWorker == null) return #Err("Fast sender not configured");
    let user = caller.toText();
    if (not nativeRecipientAllowed(user) or recipientFenced(user)) return #Err("Account not enabled for native alerts");
    if (not removalReceiver.enter(caller)) return #Err("Account unavailable");
    try {
      await admitAccount(caller);
      if (removalReceiver.denied(caller)) return #Err("Account unavailable");
      let minute = Nat64.fromIntWrap(Time.now() / 60_000_000_000);
      let id = "native-test-" # user # "-" # minute.toText();
      if (get(id) != null) return #Err("A test alert was already queued this minute");
      let notification : Types.Notification = {
        id; user; club = "app"; kind = "native_test"; body = "Test alert";
        idempotency_key = id; status = #Pending; attempts = 0; next_attempt_ms = 0;
        read = true; related_id = null; created_at_ms = Nat64.fromIntWrap(Time.now() / 1_000_000);
      };
      items := items.concat([notification]);
      wakeNativeSender<system>();
      #Ok(id)
    } finally { removalReceiver.leave(caller) }
  };

  // Caller-owned outcome of one of the caller's own test alerts. Reveals only
  // the caller's own row, delivery outcomes and device-registration counts.
  public shared query ({ caller }) func get_my_native_test_alert(id : Text) : async {
    #Ok : { status : Text; outcomes : [Text]; devices : Nat; shared_devices : Nat };
    #Err : Text;
  } {
    if (caller == Principal.anonymous()) return #Err("Sign in required");
    let user = caller.toText();
    if (not Text.startsWith(id, #text ("native-test-" # user # "-"))) return #Err("Not your test alert");
    let item = get(id) ?? return #Err("Test alert not found");
    let status = switch (item.status) { case (#Pending) "pending"; case (#Processing) "processing"; case (#Delivered) "delivered"; case (#Failed) "failed" };
    let outcomes = nativePushAttempts.filter(func a = a.notification_id == id).map(func a = a.status);
    let mine = device_tokens.filter(func d = d.user == user and (d.platform == "android" or d.platform == "ios"));
    let sharedCount = mine.filter(func d = device_tokens.any(func o = o.token == d.token and o.user != user)).size();
    #Ok({ status; outcomes; devices = mine.size(); shared_devices = sharedCount })
  };

  public query func native_push_configuration() : async { worker : ?Principal; queue : Principal; enabled : Bool } {
    { worker = nativePushWorker; queue = Principal.fromActor(this); enabled = nativePushWorker != null }
  };

  type NativeReservation = {
    receipt : Text; user : Text; token : Text; platform : Text;
    notification_id : Text; kind : Text; related_id : ?Text; scope : Text; key : Text; body : Text;
    private_preview : ?NativeChatPreview.Delivery;
  };

  func nativeDeviceMatchesNotice(item : Types.Notification, device : Types.DeviceToken) : Bool {
    if (device.user != item.user or (device.platform != "android" and device.platform != "ios")) return false;
    if (not openCloudProdNativeQueue or item.kind != "update_reminder") return true;
    let target = UpdateReminderAccess.pushTarget(item.related_id) ?? return false;
    let reported = deviceVersions.find(func row = row.user == device.user and row.platform == device.platform);
    let version = switch (reported) {
      case (?row) if (device.platform == "android") row.build_number else row.app_version;
      case null null;
    };
    UpdateReminderAccess.matchesDevice(target, device.platform, version)
  };

  func hintNativePitchPush(index : Nat, id : Text) {
    if (nativePitchPushHints.size() >= 64) ignore nativePitchPushHints.popFront();
    nativePitchPushHints.pushBack({ index; id });
  };

  func retryNativePitchAuthorization<system>(id : Text) {
    ignore Timer.setTimer<system>(#seconds(30), func() : async () {
      let index = findIndex(id) ?? return;
      let notice = items[index];
      let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
      if (notice.kind == PitchSubPush.kind and notice.status == #Pending and notice.next_attempt_ms <= stamp and
        NativeRolloutPolicy.fresh(notice.created_at_ms, stamp)) {
        hintNativePitchPush(index, id);
        wakeNativeSender<system>();
      };
    });
  };

  func sameNativeSource(left : Types.Notification, right : Types.Notification) : Bool {
    // Reading the inbox changes presentation state without changing delivery authority.
    { left with read = right.read } == right
  };

  public shared ({ caller }) func reserve_native_push() : async { #Ok : ?NativeReservation; #Err : Text } {
    if (nativePushWorker != ?caller or caller == Principal.anonymous()) return #Err("Native sender required");
    if (nativeSenderUrl() == null) return #Err("Native push queue only");
    let now = Nat64.fromIntWrap(Time.now() / 1_000_000);
    expireNativeChatPreviews(now);
    nativePushAttempts := nativePushAttempts.filter(func a = NativePush.retain(a, func(id : Text) : Bool {
      switch (get(id)) {
        case (?n) (n.status == #Delivered or n.status == #Failed) and not NativeRolloutPolicy.fresh(n.created_at_ms, now);
        case null false;
      }
    }));
    if (nativePushAttempts.filter(NativePush.unresolved).size() >= 10000) return #Err("Unresolved delivery capacity reached");
    var scanned = 0;
    var hinted = 0;
    label scan while (scanned < Nat.min(items.size(), NativeWakePolicy.scanLimit)) {
      let count = items.size();
      let candidate = if (hinted < 16) nativePitchPushHints.popFront() else null;
      let captured = switch (candidate) {
        case (?hint) {
          hinted += 1;
          if (hint.index < count and items[hint.index].id == hint.id) items[hint.index]
          else get(hint.id) ?? continue scan
        };
        case null {
          let item = items[rehearsalClaimCursor % count];
          rehearsalClaimCursor := (rehearsalClaimCursor + 1) % count;
          scanned += 1;
          item
        };
      };
      if (captured.status != #Pending or isFenced(captured.club) or recipientFenced(captured.user) or not nativeRecipientAllowed(captured.user)) continue;
      if (not nativeNotificationKindAllowed(captured)) continue;
      let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
      if (not NativeRolloutPolicy.eligible(nativePushRollout, captured.created_at_ms, stamp)) {
        let oldIndex = findIndex(captured.id) ?? continue;
        replace(oldIndex, { captured with status = #Failed });
        continue;
      };
      if (captured.next_attempt_ms > stamp) continue;
      // One source reservation before awaits; no legacy worker may adopt it.
      let index = findIndex(captured.id) ?? continue;
      let processing = { captured with status = #Processing; attempts = captured.attempts + 1 };
      let devicesBefore = device_tokens.filter(func d = d.user == captured.user);
      replace(index, processing); setLease(captured.id, caller);
      // This queue may serve a group whose personal preferences live on G1.
      // A peer lookup failure strips the private preview, preserving the push.
      let permitsPreview = if (nativeChatPreviews.get(captured.id) != null and recipientAllowed(captured.user, "native_chat_preview")) {
        try { (await usersWithPreferences([captured.user], "native_chat_preview")).size() != 0 } catch (_) { false }
      } else false;
      let allowed = try { await this.authorize_native_push(captured.id, captured.idempotency_key, caller) } catch (_) { #Err("Authority unavailable") };
      if (nativePushWorker != ?caller or not ownsLease(captured.id, caller)) return #Err("Sender authority changed");
      switch (allowed) {
        case (#Err(_)) {
          // Authorization failed before a device reservation or provider send.
          // Release this claim so a transient authority failure can recover.
          let pendingIndex = findIndex(captured.id) ?? return #Err("Notification removed");
          let pending = items[pendingIndex];
          if (not sameNativeSource(pending, processing)) return #Err("Notification changed");
          let retryAt = Nat64.fromIntWrap(Time.now() / 1_000_000) + 30_000;
          replace(pendingIndex, { pending with status = #Pending; next_attempt_ms = retryAt });
          clearLease(captured.id);
          if (pending.kind == PitchSubPush.kind) retryNativePitchAuthorization<system>(pending.id);
          return #Err("Delivery permission temporarily unavailable")
        };
        case (#Ok(false)) {
          let deniedIndex = findIndex(captured.id) ?? return #Err("Notification removed");
          let denied = items[deniedIndex];
          if (not sameNativeSource(denied, processing)) return #Err("Notification changed");
          replace(deniedIndex, { denied with status = #Failed }); clearLease(captured.id); continue
        };
        case (#Ok(true)) {};
      };
      let previewKey = PitchSubPush.previewKey(captured.idempotency_key, captured.user);
      let pitchPreview = if (captured.kind == PitchSubPush.kind) (do ? {
        let preview = pitchSubPreviews.get(previewKey)!;
        let related = PitchSubPush.routeRelated(captured.related_id!);
        if (preview.scope.club != captured.club or
          (related != preview.scope.board and related != PitchSubPush.related(preview.scope)) or
          preview.expires <= now or not preview.rows.any(func row = row.recipient == captured.user)) null!;
        preview
      }) else null;
      let checkedPitchPreview = switch (pitchPreview) {
        case (?preview) {
          switch (clubDomainCanister) {
            case (?authority) {
              let clubs : actor { read_pitch_sub_push_recipient : shared (Principal, PitchSubPush.Scope, Text) -> async Bool } =
                actor(authority.toText());
              let allowed = try {
                await (with timeout = 12) clubs.read_pitch_sub_push_recipient(preview.owner, preview.scope, captured.user)
              } catch (_) { false };
              if (allowed and clubDomainCanister == ?authority and
                pitchSubPreviews.get(previewKey) == ?preview) ?preview else null
            };
            case null null;
          }
        };
        case null null;
      };
      if (nativePushWorker != ?caller or not ownsLease(captured.id, caller)) return #Err("Sender authority changed");
      // Re-check after all awaits, then reserve atomically without another await.
      let currentIndex = findIndex(captured.id) ?? return #Err("Notification removed");
      let current = items[currentIndex];
      if (nativePushWorker != ?caller or not ownsLease(captured.id, caller) or not sameNativeSource(current, processing))
        return #Err("Notification changed; source held");
      if (isFenced(captured.club) or recipientFenced(captured.user) or not nativeRecipientAllowed(captured.user) or
        device_tokens.filter(func d = d.user == captured.user) != devicesBefore) {
        // This attempt has never reserved a device or reached the provider.
        replace(currentIndex, { current with status = #Pending });
        clearLease(captured.id);
        if (current.kind == PitchSubPush.kind and not isFenced(captured.club) and not recipientFenced(captured.user) and
          nativeRecipientAllowed(captured.user)) hintNativePitchPush(currentIndex, current.id);
        wakeNativeSender<system>();
        return #Ok(null);
      };
      if (captured.kind == PitchSubPush.kind and not recipientAllowed(captured.user, captured.kind)) {
        replace(currentIndex, { current with status = #Failed }); clearLease(captured.id);
        continue;
      };
      let eligible = device_tokens.filter(func d = nativeDeviceMatchesNotice(captured, d) and
        not device_tokens.any(func other = other.token == d.token and other.user != d.user) and
        not NativePush.occupied(nativePushAttempts, captured.id, d.token, d.updated_at_ms));
      if (eligible.size() == 0) {
        let recorded = nativePushAttempts.filter(func a = a.notification_id == captured.id);
        let successful = recorded.size() > 0 and recorded.all(func a = a.status == "accepted" or a.status == "inactive");
        replace(currentIndex, { current with status = if (successful) #Delivered else #Failed }); clearLease(captured.id);
        continue;
      };
      let device = eligible[0];
      let private_preview : ?NativeChatPreview.Delivery = if (captured.kind == PitchSubPush.kind) (do ? {
        let preview = checkedPitchPreview!;
        if (not recipientAllowed(device.user, PitchSubPush.kind) or
          preview.expires <= Nat64.fromIntWrap(Time.now() / 1_000_000)) null!;
        let target = NativeChatPreview.pitchTarget(device.user, device.platform, device.p256dh, device.auth)!;
        let row = preview.rows.find(func row = row.recipient == device.user and row.public_key == target.public_key)!;
        { binding = captured.idempotency_key; payload = row.payload }
      }) else (do ? {
        if (not permitsPreview or not recipientAllowed(device.user, "native_chat_preview")) null!;
        let target = NativeChatPreview.target(device.user, device.platform, device.p256dh, device.auth)!;
        let preview = nativeChatPreviews.get(captured.id)!;
        if (preview.scope != captured.club or recipientFenced(preview.sender) or
          preview.expires <= Nat64.fromIntWrap(Time.now() / 1_000_000)) null!;
        let row = preview.rows.find(func row = row.recipient == device.user and row.public_key == target.public_key)!;
        { binding = preview.binding; payload = row.payload }
      });
      nativePushSequence += 1;
      let receipt = nativePushSequence.toText();
      nativePushAttempts := nativePushAttempts.concat([{ receipt; notification_id = captured.id; user = device.user; token = device.token; platform = device.platform; device_stamp = device.updated_at_ms; worker = caller; status = "sending" }]);
      let related_id = switch (checkedPitchPreview) {
        case (?pitch) ?PitchSubPush.related(pitch.scope);
        case null {
          if (captured.kind == PitchSubPush.kind) {
            switch (captured.related_id) { case (?value) ?PitchSubPush.routeRelated(value); case null null }
          } else captured.related_id
        };
      };
      return #Ok(?{ receipt; user = device.user; token = device.token; platform = device.platform; notification_id = captured.id; kind = captured.kind; related_id; scope = captured.club; key = captured.idempotency_key; body = if (openCloudProdNativeQueue and isChatKind(captured.kind)) {
        // G2 uses a generic message preview because the governing setting is on G1.
        switch (if (Principal.fromActor(this).toText() == "eslcn-laaaa-aaac5-aaehq-cai") findPreference(captured.user) else null) {
          case (?prefs) { if (prefs.show_message_preview) captured.body else "You have a new chat activity" };
          case null "You have a new chat activity";
        }
      } else captured.body; private_preview });
    };
    #Ok(null)
  };

  // Self-call captures the actual worker explicitly; never trusts public input.
  public shared ({ caller }) func authorize_native_push(id : Text, key : Text, sender : Principal) : async { #Ok : Bool; #Err : Text } {
    if (caller != Principal.fromActor(this) or nativePushWorker != ?sender) return #Err("Queue authority required");
    let captured = get(id) ?? return #Err("Unknown notification");
    if (captured.status != #Processing or captured.idempotency_key != key or not ownsLease(id, sender)) return #Err("Source lease required");
    let subject = try { await async { Principal.fromText(captured.user) } } catch (_) { return #Err("Invalid recipient") };
    if (not removalReceiver.enter(subject)) return #Ok(false);
    try {
      await admitAccount(subject);
      var permitted = false;
      if (isChatKind(captured.kind)) {
        let authority = messagingDomainCanister ?? return #Err("Messaging authority unavailable");
        let messaging : actor {
          read_native_push_access : shared (Principal, Text) -> async Bool;
          read_native_dm_notice_access : shared (Principal, Text, Text) -> async Bool;
        } = actor(authority.toText());
        let encryptedDm = key.startsWith(#text ("encrypted-" # captured.club # "-"));
        permitted := if (encryptedDm) {
          await (with timeout = 12) messaging.read_native_dm_notice_access(subject, captured.club, key)
        } else {
          await (with timeout = 10) messaging.read_native_push_access(subject, captured.club)
        };
        if (messagingDomainCanister != ?authority) return #Err("Messaging authority changed");
      } else if (captured.kind != "competition_broadcast" and (
        captured.club == "" or captured.club == "global" or captured.club == "app" or
        captured.kind == "club_invite" or captured.kind == "team_invite" or captured.kind == "membership_removed" or captured.kind == "role_removed" or
        captured.kind == "join_request_declined" or captured.kind == "team_rejected" or captured.kind == "team_approved" or captured.kind == "guardian_added")) {
        permitted := true;
      } else {
        let authority = clubDomainCanister ?? return #Err("Club authority unavailable");
        let clubs : actor {
          read_has_club_membership : shared (Principal, Text) -> async Bool;
          read_broadcast_official_push_access : shared (Principal, Text, Text, Text) -> async Bool;
        } = actor(authority.toText());
        if (captured.kind == "competition_broadcast") {
          let receiptKey = captured.club # "\u{1f}" # key;
          let competition = captured.related_id ?? return #Err("Broadcast destination required");
          let receipt = competitionBroadcastReceipts.get(receiptKey) ?? return #Err("Broadcast receipt required");
          if (receipt.club != captured.club or receipt.related != competition or receipt.body != captured.body or
            captured.id != receiptKey # "-" # captured.user or
            not (competitionBroadcastAudiences.get(receiptKey) ?? []).any(func user = user == captured.user)) return #Err("Broadcast proof changed");
          permitted := await (with timeout = 10) clubs.read_has_club_membership(subject, captured.club);
          if (not permitted and clubDomainCanister == ?authority) {
            permitted := await (with timeout = 10) clubs.read_broadcast_official_push_access(subject, captured.club, competition, key);
          };
        } else {
          permitted := await (with timeout = 10) clubs.read_has_club_membership(subject, captured.club);
        };
        if (clubDomainCanister != ?authority) return #Err("Club authority changed");
      };
      if (nativePushWorker != ?sender or not ownsLease(id, sender) or
        not sameNativeSource(get(id) ?? return #Err("Notification removed"), captured) or
        isFenced(captured.club) or removalReceiver.denied(subject)) return #Err("Delivery changed");
      if (not permitted) return #Ok(false);
      let allowed = if (openCloudProdNativeQueue) {
        try { (await usersWithPreferences([captured.user], captured.kind)).size() != 0 }
        catch (_) { return #Err("Notification preferences unavailable") }
      } else recipientAllowed(captured.user, captured.kind);
      if (nativePushWorker != ?sender or not ownsLease(id, sender) or
        not sameNativeSource(get(id) ?? return #Err("Notification removed"), captured) or
        isFenced(captured.club) or removalReceiver.denied(subject)) return #Err("Delivery changed");
      #Ok(allowed and recipientAllowed(captured.user, captured.kind))
    } finally { removalReceiver.leave(subject) }
  };

  public shared ({ caller }) func settle_native_push(receipt : Text, outcome : Text) : async { #Ok; #Err : Text } {
    if (nativePushWorker != ?caller) return #Err("Native sender required");
    let attempt = nativePushAttempts.find(func a = a.receipt == receipt) ?? return #Err("Unknown delivery receipt");
    if (not NativePush.canSettle(attempt, caller, outcome)) return #Err("Delivery receipt changed");
    if (attempt.status == outcome) return #Ok;
    let index = findIndex(attempt.notification_id) ?? return #Err("Notification removed; receipt held");
    if (not ownsLease(attempt.notification_id, caller)) return #Err("Source lease changed");
    nativePushAttempts := nativePushAttempts.map(func a = if (a.receipt == receipt) ({ a with status = outcome }) else a);
    if (outcome == "inactive") device_tokens := device_tokens.filter(func d = not (d.user == attempt.user and d.token == attempt.token and d.updated_at_ms == attempt.device_stamp));
    let item = items[index];
    let finished = outcome == "held" or outcome == "stopped" or device_tokens.filter(func d =
      nativeDeviceMatchesNotice(item, d) and
      not device_tokens.any(func other = other.token == d.token and other.user != d.user) and
      not NativePush.occupied(nativePushAttempts, item.id, d.token, d.updated_at_ms)).size() == 0;
    replace(index, { item with status = if (outcome == "held" or outcome == "stopped") #Failed else if (finished) #Delivered else #Pending });
    clearLease(item.id);
    if (not finished) wakeNativeSender<system>();
    #Ok
  };

  // Registration is caller-scoped: a token is always owned by the IC
  // caller's principal text, so a device can only ever be registered to its
  // actual owner (matching Notification.user, which carries the principal
  // text in ICP mode). The push delivery worker (same authorization as
  // claim/acknowledge/fail) reads tokens through list_device_tokens and
  // prunes tokens the push service reports as dead via remove_device_tokens.
  // ======================================================================

  public shared ({ caller }) func browser_push_test_ready() : async Bool {
    await admitAccount(caller);
    authenticated(caller);
    Principal.toText(Principal.fromActor(this)) == "jfcdq-yiaaa-aaaal-qxloa-cai" and workers.size() > 0
  };

  public shared ({ caller }) func register_browser_push_test(token : Text, id : Text) : async { #Ok; #Err : Text } {
    if (Principal.toText(Principal.fromActor(this)) != "jfcdq-yiaaa-aaaal-qxloa-cai") return #Err("TEST only");
    if (not removalReceiver.enter(caller)) return #Err("Account unavailable");
    try {
      await admitAccount(caller);
      if (removalReceiver.denied(caller)) return #Err("Account unavailable");
      authenticated(caller);
      if (token.size() < 20 or token.size() > 4096 or id.size() < 16 or id.size() > 80) return #Err("Invalid test registration");
      let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
      switch (browserPushTests.find(func row = row.id == id)) {
        case (?row) { if (row.owner == caller and row.token == token) return #Ok else return #Err("Test id already used") };
        case null {};
      };
      if (browserPushTests.any(func row = row.token == token and row.owner != caller and row.expires > stamp)) return #Err("Device belongs to another account");
      if (browserPushTests.any(func row = row.owner == caller and row.expires > stamp)) return #Err("Wait for the previous test to finish");
      browserPushTests := browserPushTests.filter(func row = row.expires > stamp);
      if (browserPushTests.size() >= 100) return #Err("Test capacity reached");
      browserPushTests := browserPushTests.concat([{ owner = caller; token; id; expires = stamp + 300_000; status = "registered"; worker = null }]);
      #Ok
    } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func request_browser_push_test(id : Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) return #Err("Account unavailable");
    try {
      await admitAccount(caller);
      authenticated(caller);
      if (removalReceiver.denied(caller)) return #Err("Account unavailable");
      let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
      let row = switch (browserPushTests.find(func row = row.id == id and row.owner == caller)) { case (?row) row; case null return #Err("Register this browser first") };
      if (row.expires <= stamp) return #Err("Test expired");
      if (row.status != "registered" and row.status != "pending") return #Err("Test already attempted");
      browserPushTests := browserPushTests.map(func row = if (row.id == id) ({ row with status = "pending" }) else row);
      #Ok
    } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func revoke_browser_push_test(id : Text) : async { #Ok; #Err : Text } {
    authenticated(caller);
    browserPushTests := browserPushTests.map(func row = if (row.id == id and row.owner == caller) ({ row with status = "revoked"; token = "" }) else row);
    #Ok
  };

  public shared ({ caller }) func browser_push_test_status(id : Text) : async Text {
    await admitAccount(caller);
    authenticated(caller);
    switch (browserPushTests.find(func row = row.id == id and row.owner == caller)) { case (?row) row.status; case null "missing" }
  };

  public shared ({ caller }) func claim_browser_push_test(id : Text) : async { #Ok : ?BrowserPushTest.Row; #Err : Text } {
    worker(caller);
    if (Principal.toText(Principal.fromActor(this)) != "jfcdq-yiaaa-aaaal-qxloa-cai") return #Err("TEST only");
    let row = switch (browserPushTests.find(func row = row.id == id)) { case (?row) row; case null return #Ok(null) };
    await admitAccount(row.owner);
    worker(caller);
    if (removalReceiver.denied(row.owner)) return #Err("Account unavailable");
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    let fresh = switch (browserPushTests.find(func row = row.id == id)) { case (?row) row; case null return #Ok(null) };
    if (not BrowserPushTest.canClaim(fresh, stamp)) return #Ok(null);
    let claimed = { fresh with status = "sending"; worker = ?caller };
    browserPushTests := browserPushTests.map(func row = if (row.id == id) claimed else row);
    #Ok(?claimed)
  };

  public shared ({ caller }) func settle_browser_push_test(id : Text, outcome : Text) : async { #Ok; #Err : Text } {
    worker(caller);
    if (outcome != "accepted" and outcome != "failed" and outcome != "held") return #Err("Invalid outcome");
    let row = switch (browserPushTests.find(func row = row.id == id)) { case (?row) row; case null return #Err("Unknown test") };
    if (row.worker == ?caller and row.status == outcome) return #Ok;
    if (not BrowserPushTest.canSettle(row, caller)) return #Err("Test claim changed");
    browserPushTests := browserPushTests.map(func row = if (row.id == id) ({ row with status = outcome; token = "" }) else row);
    #Ok
  };

  public shared ({ caller }) func register_device_token(platform : Text, token : Text, p256dh : ?Text, auth : ?Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (not valid(platform) or not valid(token)) { return #Err("Invalid device token fields") };
    let user = Principal.toText(caller);
    let stamp = Nat64.fromIntWrap(Time.now() / 1_000_000);
    let entry : Types.DeviceToken = { user; platform; token; p256dh; auth; updated_at_ms = stamp };
    // A phone token belongs to the account that most recently signed in on
    // that phone. Drop it from any other account so a shared or handed-down
    // phone never keeps receiving the previous person's alerts.
    device_tokens := device_tokens.filter(func(existing : Types.DeviceToken) : Bool {
      existing.token != token or existing.user == user
    });
    var replaced = false;
    device_tokens := device_tokens.map(func(existing : Types.DeviceToken) : Types.DeviceToken {
      if (existing.user == user and existing.token == token) { replaced := true; entry } else { existing }
    });
    if (not replaced) { device_tokens := device_tokens.concat([entry]) };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func unregister_device_token(token : Text) : async Types.DeviceTokenCountResult {
    authenticated(caller);
    let user = Principal.toText(caller);
    var removed : Nat16 = 0;
    device_tokens := device_tokens.filter(func(existing : Types.DeviceToken) : Bool {
      if (existing.user == user and existing.token == token) { removed += 1; false } else { true }
    });
    #Ok(removed)
  };

  public shared ({ caller }) func register_device_version(platform : Text, app_version : ?Text, build_number : ?Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (platform != "ios" and platform != "android" and platform != "web") return #Err("Invalid platform");
    for (value in [app_version, build_number].values()) {
      switch (value) { case (?v) { if (v.size() == 0 or v.size() > 64) return #Err("Invalid version") }; case null {} };
    };
    let user = Principal.toText(caller);
    if (not device_tokens.any(func(t) = t.user == user and t.platform == platform)) return #Err("Register a device first");
    deviceVersions := deviceVersions.filter(func(v) = v.user != user or v.platform != platform);
    deviceVersions := deviceVersions.concat([{ user; platform; app_version; build_number }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  };

  // Version metadata is device-reported, not attestation. Never return push tokens.
  public shared ({ caller }) func get_update_reminder_audience(users : [Text], club : Text) : async { #Ok : [{ user : Text; platform : Text; app_version : ?Text; build_number : ?Text }]; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club)) return #Err("Club is temporarily locked for a transfer");
    if (users.size() > 500) return #Err("Too many recipients");
    switch (do { let removalReply = await authorizeUpdateReminder(caller, users, club); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }) { case (#Err(e)) { return #Err(e) }; case (#Ok) {} };
    #Ok(deviceVersions.filter(func(v) = users.any(func(u) = u == v.user) and
      device_tokens.any(func(t) = t.user == v.user and t.platform == v.platform)))
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func list_device_tokens(users : [Text]) : async Types.DeviceTokensResult {
    worker(caller);
    if (users.size() > 100) { return #Err("Too many users") };
    let allowed = await eligibleUsers(users);
    worker(caller);
    #Ok(device_tokens.filter(func(entry : Types.DeviceToken) : Bool {
      allowed.any(func(user : Text) : Bool = user == entry.user)
    }))
  };

  public shared ({ caller }) func remove_device_tokens(user : Text, tokens : [Text]) : async Types.DeviceTokenCountResult {
    worker(caller);
    if (not valid(user)) { return #Err("Invalid user") };
    var removed : Nat16 = 0;
    device_tokens := device_tokens.filter(func(entry : Types.DeviceToken) : Bool {
      if (entry.user == user and tokens.any(func(token : Text) : Bool = token == entry.token)) { removed += 1; false } else { true }
    });
    #Ok(removed)
  };

  // ---- Admin: 24h push delivery health + stale device-token cleanup ----
  // App-admin gated (governor or club_domain app_admin). Backs
  // PushAnalyticsPage's health dashboard and "Cleanup Stale" button.
  public shared ({ caller }) func get_push_delivery_health(now_ms : Nat64) : async Types.PushDeliveryHealthResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    switch (do { let removalReply = await appAdminOnly(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }) {
      case (#Err(e)) { return #Err(e) };
      case (#Ok) {};
    };
    let windowMs : Nat64 = 24 * 3_600_000;
    let cutoff : Nat64 = if (now_ms > windowMs) { now_ms - windowMs } else { 0 };
    var total : Nat32 = 0;
    var pending : Nat32 = 0;
    var processing : Nat32 = 0;
    var delivered : Nat32 = 0;
    var failed : Nat32 = 0;
    for (item in items.values()) {
      if (item.created_at_ms >= cutoff) {
        total += 1;
        switch (item.status) {
          case (#Pending) { pending += 1 };
          case (#Processing) { processing += 1 };
          case (#Delivered) { delivered += 1 };
          case (#Failed) { failed += 1 };
        };
      };
    };
    #Ok({
      window_hours = 24;
      generated_at_ms = now_ms;
      total_24h = total;
      pending_24h = pending;
      processing_24h = processing;
      delivered_24h = delivered;
      failed_24h = failed;
      device_token_count = Nat.toNat32(device_tokens.size());
    });
  
    } finally { removalReceiver.leave(caller) };
  };

  // Removes device tokens untouched for more than `max_age_ms` (stale/dead
  // registrations — same intent as the Supabase cleanup-push-subscriptions
  // edge function). Returns the number removed.
  public shared ({ caller }) func cleanup_stale_device_tokens(now_ms : Nat64, max_age_ms : Nat64) : async Types.DeviceTokenCountResult {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    switch (do { let removalReply = await appAdminOnly(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }) {
      case (#Err(e)) { return #Err(e) };
      case (#Ok) {};
    };
    let cutoff : Nat64 = if (now_ms > max_age_ms) { now_ms - max_age_ms } else { 0 };
    let before = device_tokens.size();
    device_tokens := device_tokens.filter(func(t : Types.DeviceToken) : Bool { t.updated_at_ms >= cutoff });
    #Ok(Nat.toNat16(before - device_tokens.size()));
  
    } finally { removalReceiver.leave(caller) };
  };

  // Governor-only: moves every stored reference of one user's sign-in ID (old) to a new one.
  // Any NEW stored principal / principal-text field added to this canister must be added here.
  //
  // Covered: Notification.user, ScheduledMessage.author, DigestItem.mentions
  // (Text elements; exact match only), Preferences.user, PushAlertSettings.updated_by,
  // DeviceToken.user. Device tokens and preferences are the ephemeral/allowed
  // collections called out by the spec: on collision we keep the NEW row and
  // drop the OLD one instead of erroring or merging.
  // Not touched: governor (governor variable itself), workers (worker wiring),
  // Lease.owner (always a worker principal), messagingDomainCanister
  // (canister wiring), chat_notified_messages (message ids, not identities).
  public shared ({ caller }) func rekey_principal(old : Principal, new_principal : Principal, dry_run : Bool) : async { #ok : Nat; #err : Text } {
    if (removalReceiver.denied(old) or removalReceiver.denied(new_principal)) return #err("Account removal fenced");
    rekeyImpl(caller, old, new_principal, dry_run, false)
  };

  // Same as rekey_principal, but allowed when the new sign-in ID already has data:
  // both IDs' records end up under the new one (keyed duplicates keep the new row).
  public shared ({ caller }) func merge_principal(old : Principal, new_principal : Principal, dry_run : Bool) : async { #ok : Nat; #err : Text } {
    rekeyImpl(caller, old, new_principal, dry_run, true)
  };

  func rekeyImpl(caller : Principal, old : Principal, new : Principal, dry_run : Bool, allowMerge : Bool) : { #ok : Nat; #err : Text } {
    if (removalReceiver.denied(old) or removalReceiver.denied(new)) return #err("Account removal fenced");
    if (removalReceiver.denied(old) or removalReceiver.denied(new)) return #err("Account removal fenced");
    authenticated(caller);
    let isGov = switch (governor) { case (?g) { g.equal(caller) }; case null { false } };
    if (not isGov) return #err("Forbidden");
    if (old.equal(Principal.anonymous()) or new.equal(Principal.anonymous())) return #err("Invalid principal");
    if (old.equal(new)) return #err("old and new principal must differ");
    let governorIsOld = switch (governor) { case (?g) { g.equal(old) }; case null { false } };
    if (governorIsOld) return #err("Cannot rekey the governor");

    let oldText = Principal.toText(old);
    let newText = Principal.toText(new);
    let newDeviceVersions = deviceVersions.filter(func(v) = v.user != oldText).concat(
      deviceVersions.filter(func(v) = v.user == oldText and not deviceVersions.any(func(n) = n.user == newText and n.platform == v.platform))
        .map(func(v) = { v with user = newText })
    );

    // Conflict guard: non-ephemeral records already referencing `new`.
    // (device_tokens and preferences are excluded — they are the
    // ephemeral/allowed collections, handled by keep-new-drop-old below.)
    var conflicts = 0;
    conflicts += items.filter(func(n : Types.Notification) : Bool = n.user == newText).size();
    conflicts += scheduled.filter(func(s : Types.ScheduledMessage) : Bool = s.author == newText).size();
    conflicts += digests.filter(func(d : Types.DigestItem) : Bool = d.mentions.any(func(m : Text) : Bool = m == newText)).size();
    conflicts += switch (push_settings) { case (?p) { if (p.updated_by == ?newText) { 1 } else { 0 } }; case null { 0 } };
    for ((_, audience) in Map.entries(competitionBroadcastAudiences)) if (audience.any(func user = user == newText)) conflicts += 1;
    if (conflicts > 0 and not allowMerge) return #err("New sign-in ID already has " # Nat.toText(conflicts) # " record(s) in notification_queue");

    var changed = 0;
    let broadcastAudienceUpdates = Iter.toArray(Map.entries(competitionBroadcastAudiences)).map(func pair {
      let (key, audience) = pair;
      if (audience.any(func user = user == oldText)) changed += 1;
      var canonical : [Text] = [];
      for (user in audience.values()) {
        let mapped = if (user == oldText) newText else user;
        if (not canonical.any(func existing = existing == mapped)) canonical := canonical.concat([mapped]);
      };
      (key, canonical.sort(Text.compare))
    });

    let newItems = items.map(func(n : Types.Notification) : Types.Notification {
      if (n.user == oldText) { changed += 1; { n with user = newText } } else { n }
    });

    let newScheduled = scheduled.map(func(s : Types.ScheduledMessage) : Types.ScheduledMessage {
      if (s.author == oldText) { changed += 1; { s with author = newText } } else { s }
    });

    let newDigests = digests.map(func(d : Types.DigestItem) : Types.DigestItem {
      if (d.mentions.any(func(m : Text) : Bool = m == oldText)) {
        changed += 1;
        var seenNew = d.mentions.any(func(m : Text) : Bool = m == newText);
        var out : [Text] = [];
        for (m in d.mentions.values()) {
          if (m == oldText) {
            if (not seenNew) { out := out.concat([newText]); seenNew := true };
          } else {
            out := out.concat([m]);
          };
        };
        { d with mentions = out }
      } else { d }
    });

    let newPushSettings = switch (push_settings) {
      case (?p) { if (p.updated_by == ?oldText) { changed += 1; ?{ p with updated_by = ?newText } } else { ?p } };
      case null { null };
    };

    // Device tokens: caller-scoped, keyed by (user, token). On collision
    // (same token already registered under both old and new text) keep the
    // NEW row and drop the OLD one; otherwise just rename old -> new.
    var deviceChanged = 0;
    var dedupedDeviceTokens : [Types.DeviceToken] = [];
    for (t in device_tokens.values()) {
      let renamed : Types.DeviceToken = if (t.user == oldText) { { t with user = newText } } else { t };
      if (t.user == oldText) { deviceChanged += 1 };
      if (not dedupedDeviceTokens.any(func(x : Types.DeviceToken) : Bool = x.user == renamed.user and x.token == renamed.token)) {
        dedupedDeviceTokens := dedupedDeviceTokens.concat([renamed]);
      };
    };
    changed += deviceChanged;

    // Preferences: one row per user. On collision (both old and new already
    // have a stored Preferences row) keep the NEW row and drop the OLD one.
    var prefsChanged = 0;
    let oldPrefs = findPreference(oldText);
    let newPrefsExisting = findPreference(newText);
    let newPreferences = switch (oldPrefs) {
      case (?op) {
        prefsChanged += 1;
        switch (newPrefsExisting) {
          case (?_) { preferences.filter(func(p : Types.Preferences) : Bool = p.user != oldText) };
          case null { preferences.map(func(p : Types.Preferences) : Types.Preferences = if (p.user == oldText) { { op with user = newText } } else { p }) };
        };
      };
      case null { preferences };
    };
    changed += prefsChanged;

    // Test registrations are ephemeral; identity moves revoke rather than transfer device authority.
    let newBrowserPushTests = browserPushTests.map(func row {
      if (row.owner == old) { changed += 1; { row with owner = new; token = ""; status = "revoked" } } else row
    });
    let newNativePushAttempts = nativePushAttempts.map(func row {
      if (row.user == oldText) { changed += 1; { row with user = newText; status = "held" } } else row
    });

    if (not dry_run) {
      items := newItems;
      scheduled := newScheduled;
      digests := newDigests;
      push_settings := newPushSettings;
      device_tokens := dedupedDeviceTokens;
      preferences := newPreferences;
      browserPushTests := newBrowserPushTests;
      nativePushAttempts := newNativePushAttempts;
      deviceVersions := newDeviceVersions;
      for ((key, audience) in broadcastAudienceUpdates.values()) Map.add(competitionBroadcastAudiences, Text.compare, key, audience);
    };

    #ok(changed)
  };

  // Protected consensus reads for the opt-in local account-removal rehearsal.
  public shared ({ caller }) func read_account_get_schedule_refreshes(clubs : [Text]) : async [{ club : Text; team : ?Text; key : Text }] {
    await admitAccount(caller);
    authenticated(caller);
    if (clubs.size() > 100) { return [] };
    let user = Principal.toText(caller);
    var signals : [{ club : Text; team : ?Text; key : Text }] = [];
    for (item in items.values()) {
      if (item.user == user and item.kind == "schedule_refresh" and clubs.any(func(id) = id == item.club)) {
        signals := signals.filter(func(s) = not (s.club == item.club and s.team == item.related_id));
        signals := signals.concat([{ club = item.club; team = item.related_id; key = item.idempotency_key }]);
      };
    };
    signals
  };

  public shared ({ caller }) func read_account_list_scheduled(author : Text, target : ?Text) : async Types.ScheduledResults {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    if (not ScheduleAccess.owns(caller, author)) { return #Err("Author mismatch") };
    if (not valid(author)) { return #Err("Invalid author") };
    var res : [Types.ScheduledMessage] = [];
    for (item in scheduled.values()) {
      let targetOk = switch (target) {
        case (?t) { switch (scheduledTarget(item)) { case (?owned) { owned == t }; case null { false } } };
        case null { true };
      };
      if (item.author == author and targetOk) { res := res.concat([item]) };
    };
    #Ok(res)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_digest(source : Types.DigestSource, chat_scope_id : Text, since_ms : Nat64, limit : Nat16) : async Types.DigestResults {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    let configured = messagingDomainCanister;
    let messaging = switch (configured) { case null return #Err("Chat authority unavailable"); case (?id) id };
    let domain : actor { read_account_can_read_digest : shared (Principal, Text) -> async Bool } = actor(messaging.toText());
    let allowed = try { do { let removalReply = await (with timeout = 10) domain.read_account_can_read_digest(caller, chat_scope_id); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply } } catch (_) { return #Err("Chat authority unavailable") };
    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (not allowed or configured != messagingDomainCanister) return #Err("Chat scope access forbidden");
    authenticated(caller);
    if (not valid(chat_scope_id)) { return #Err("Invalid chat scope") };
    if (limit == 0 or limit > 500) { return #Err("Invalid page size") };
    var res : [Types.DigestItem] = [];
    for (item in digests.values()) {
      if (res.size() < Nat16.toNat(limit) and item.message_type == source and item.chat_scope_id == chat_scope_id and item.message_created_at_ms >= since_ms) {
        res := res.concat([item]);
      };
    };
    #Ok(res)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_preferences(user : Text) : async Types.Preferences {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    if (not (do { let removalReply = await ownsInbox(caller, user); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply })) Runtime.trap("Not your preferences");
    authenticated(caller);
    switch (findPreference(user)) {
      case (?prefs) { prefs };
      case null { defaultPreferences(user) };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_push_alert_settings() : async Types.PushAlertSettings {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    authenticated(caller);
    switch (push_settings) {
      case (?settings) { settings };
      case null { defaultPushAlertSettings() };
    }
  
    } finally { removalReceiver.leave(caller) };
  };
  func recipientFenced(user : Text) : Bool {
    for ((subject, _) in broadcastErasureSubjects.entries()) {
      if (subject.toText() == user or "principal:" # subject.toText() == user) return true;
    };
    for ((subject, _) in removal_subjects.entries()) {
      if (subject.toText() == user or "principal:" # subject.toText() == user) return true;
    };
    false
  };
  public shared ({ caller }) func prepare_account_removal(request : RemovalReceiver.Request) : async { #Ok; #Err : Text } {
    switch (removalReceiver.prepare(caller, request)) {
      case (#Err(e)) #Err(e);
      case (#Ok) {
        // Processing rows and worker leases remain durable drain obligations.
        // Cancelling an unclaimed notification is not evidence an external send ended.
        items := items.map(func(item) = if (recipientFenced(item.user) and item.status == #Pending) ({ item with status = #Failed }) else item);
        scheduled := scheduled.map(func(item) = if (recipientFenced(item.author) and item.status == #Pending) ({ item with status = #Cancelled }) else item);
        removePitchSubPreviewsFor(recipientFenced);
        removeNativeChatPreviewsFor(recipientFenced);
        removeScheduledChatNoticeParticipants(recipientFenced);
        #Ok
      }
    }
  };
  public shared ({ caller }) func read_account_removal_drain(request : RemovalReceiver.Request) : async { #Ok : RemovalReceiver.Receipt; #Err : Text } {
    let outstanding = items.filter(func(item) = item.status == #Processing and request.subjects.any(func(p) = p.toText() == item.user or "principal:" # p.toText() == item.user)).size();
    removalReceiver.receipt(caller, request, Principal.fromActor(this), outstanding)
  };

  public shared ({ caller }) func seal_account_removal(request : RemovalReceiver.Request) : async { #Ok : RemovalReceiver.Receipt; #Err : Text } {
    let outstanding = items.filter(func(item) = item.status == #Processing and request.subjects.any(func(p) = p.toText() == item.user or "principal:" # p.toText() == item.user)).size();
    removalReceiver.seal(caller, request, Principal.fromActor(this), outstanding)
  };
  // ICP owns the backup. No GitHub polling delay, extra credentials, or legacy
  // worker activation. Idle queues make no HTTPS calls; each scan is bounded.
  transient let _nativeBackupTimer = Timer.recurringTimer<system>(#seconds(NativeWakePolicy.backupSeconds), func() : async () {
    let now = Nat64.fromIntWrap(Time.now() / 1_000_000);
    expireNativeChatPreviews(now);
    for ((id, notice) in scheduledChatNotices.entries().toArray().values()) {
      if (notice.sealed.size() > 0 and notice.slot + 300_000 <= now) {
        scheduledChatNotices.add(id, { notice with sealed = [] });
      };
    };
    if (nativePushWorker == null or nativeSenderUrl() == null or nativeWakePending) return;
    let count = items.size();
    var scanned = 0;
    while (scanned < Nat.min(count, NativeWakePolicy.scanLimit)) {
      let item = items[nativeBackupCursor % count];
      nativeBackupCursor += 1;
      scanned += 1;
      if (nativeNotificationKindAllowed(item) and
        NativeWakePolicy.waiting(item.status == #Pending, nativeRecipientAllowed(item.user), recipientFenced(item.user))) {
        wakeNativeSender<system>();
        return
      }
    }
  });
  transient let _pitchSubTimer = Timer.recurringTimer<system>(#seconds(10), func() : async () {
    await deliverDuePitchSubAlerts<system>();
  });

};
