import ProdRewardAuthorities "../../shared/ProdRewardAuthorities";
import Iter "mo:core/Iter";
import RewardEvents "../../shared/RewardEvents";
import Queue "mo:core/Queue";
import Timer "mo:core/Timer";
import AccountAdmission "../../shared/AccountAdmission";
import AccountProtection "../../shared/AccountProtection";
import AccountProtectionEndpoints "../../shared/AccountProtectionEndpoints";
import OpeningConfiguration "../../shared/OpeningConfiguration";
import RemovalReceiver "../../shared/RemovalReceiver";
import RemovalEndpoints "../../shared/RemovalEndpoints";
import Map "mo:core/Map";
import Error "mo:core/Error";
import PrimMem "mo:⛔";
import Cycles "mo:core/Cycles";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Text "mo:core/Text";
import Int "mo:core/Int";
import Int32 "mo:core/Int32";
import Nat "mo:core/Nat";
import Nat32 "mo:core/Nat32";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Runtime "mo:core/Runtime";
import Time "mo:core/Time";
import Types "types";
import RewardRoleMirror "rewardRoleMirror";

persistent actor class Main(governorInit : Principal) = this {
  // Local rehearsal only. Eligibility never grants resource permissions.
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
  include RemovalEndpoints(removalReceiver, Principal.fromActor(this), func _ = 0);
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
    [("club_domain", OpeningConfiguration.optional(clubDomainCanister))]
  };
  // Live memory reading for the admin health page (public, like cycles_balance).
  public query func memory_stats() : async { heap_bytes : Nat; memory_bytes : Nat; stable_bytes : Nat } {
    {
      heap_bytes = PrimMem.rts_heap_size();
      memory_bytes = PrimMem.rts_memory_size();
      stable_bytes = PrimMem.nat64ToNat(PrimMem.stableMemorySize()) * 65536;
    }
  };

  var governor : Principal;

  if (governor.equal(Principal.anonymous()) and not governorInit.equal(Principal.anonymous())) {
    governor := governorInit;
  };
  var roles : [Types.RoleGrant];
  var pointsHistory : [Types.PointsHistoryEntry];
  var userClubPoints : [Types.UserClubPoints];
  var childClubPoints : [Types.ChildClubPoints];
  var clubRewards : [Types.ClubReward];
  var redemptions : [Types.RewardRedemption];
  var cooldowns : [Types.PointsCooldown];
  var bulkAccessPrincipals : [Principal];
  var clubPointsSettings : [Types.ClubPointsSettings];
  var clubDomainCanister : ?Principal;
  var transferFences : [Text];

  var rewardSequence : Nat;
  var redemptionRequests : Map.Map<Text, Text>;
  var rewardNotices : Map.Map<Text, RewardEvents.Notice>;
  var pendingRewardNotices : Queue.Queue<Text>;
  var hiddenLeaderboardMembers : Map.Map<Text, Bool>;

  transient let rewardsQueue = switch (ProdRewardAuthorities.peerForPoints(Principal.fromActor(this).toText(), #Queue)) { case (?id) ?id; case null Runtime.envVar<system>("IGNITE_REWARDS_QUEUE_CANISTER") };
  transient let rewardsEvents = switch (ProdRewardAuthorities.peerForPoints(Principal.fromActor(this).toText(), #Events)) { case (?id) ?id; case null Runtime.envVar<system>("IGNITE_REWARDS_EVENTS_CANISTER") };
  transient var sweepingRewardNotices = false;

  func newId(prefix : Text) : Text {
    rewardSequence += 1;
    prefix # "-v2-" # Principal.fromActor(this).toText() # "-" # Nat.toText(rewardSequence)
  };

  func recordNotice(receipt : Text, club : Text, recipient : Principal, kind : Text, body : Text) {
    if (rewardsQueue == null or Principal.isAnonymous(recipient)) return;
    let id = receipt # ":" # kind;
    Map.add(rewardNotices, Text.compare, id, { id; club; recipient; kind; body });
    Queue.pushBack(pendingRewardNotices, id);
  };

  public shared ({ caller }) func read_reward_notice(id : Text) : async ?RewardEvents.Notice {
    if (rewardsQueue != ?caller.toText()) return null;
    let notice = Map.get(rewardNotices, Text.compare, id) ?? return null;
    if (isFenced(notice.club) or removalReceiver.denied(notice.recipient)) return null;
    ?notice
  };

  func flushRewardNotices() : async () {
    let queue = rewardsQueue ?? return;
    if (sweepingRewardNotices) return;
    sweepingRewardNotices := true;
    try {
      let relay : actor { record_reward_notice : shared Text -> async { #Ok; #Err : Text } } = actor(queue);
      let limit = Nat.min(20, Queue.size(pendingRewardNotices));
      var i = 0;
      while (i < limit) {
        i += 1;
        let id = Queue.peekFront(pendingRewardNotices) ?? return;
        let notice = Map.get(rewardNotices, Text.compare, id) ?? return;
        let done = if (removalReceiver.denied(notice.recipient)) true
        else if (isFenced(notice.club)) false
        else try { (await (with timeout = 10) relay.record_reward_notice(id)) == #Ok } catch (_) { false };
        ignore Queue.popFront(pendingRewardNotices);
        if (done) Map.remove(rewardNotices, Text.compare, id) else Queue.pushBack(pendingRewardNotices, id);
      };
    } finally { sweepingRewardNotices := false }
  };


  func auth(caller : Principal) { if (caller.equal(Principal.anonymous())) Runtime.trap("Authenticated caller required") };
  func valid(value : Text) : Bool { value != "" and value.size() <= 128 };
  func validDesc(value : Text) : Bool { value.size() <= 2000 };
  func nowMs() : Nat64 { Nat.toNat64(Int.abs(Time.now()) / 1_000_000) };

  // "YYYY-MM-DD" UTC calendar day for a millisecond timestamp — mirrors the
  // Postgres `date` type used by points_cooldowns.awarded_date.
  func dayKey(ms : Nat64) : Text {
    let days = ms / 86_400_000;
    Nat64.toText(days)
  };


  // ---- Club transfer fence + snapshot (governor-only operator tooling) ----
  // Inspect is advisory only; the runner re-digests the source before cutover.
  func isFenced(club : Text) : Bool = transferFences.any(func(c) = c == club);
  func blobContainsText(hay : Blob, needle : Text) : Bool {
    let h = Blob.toArray(hay); let n = Blob.toArray(needle.encodeUtf8());
    if (n.size() == 0 or n.size() > h.size()) return false;
    var i = 0;
    while (i + n.size() <= h.size()) { var j = 0; while (j < n.size() and h[i + j] == n[j]) j += 1; if (j == n.size()) return true; i += 1 };
    false
  };
  system func inspect({ caller : Principal; arg : Blob }) : Bool {
    if (transferFences.size() == 0 or isGovernor(caller)) return true;
    not transferFences.any(func(c) = blobContainsText(arg, c))
  };
  public shared ({ caller }) func set_transfer_fence(club : Text, fenced : Bool) : async { #Ok; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    transferFences := transferFences.filter(func(c) = c != club);
    if (fenced) transferFences := transferFences.concat([club]);
    #Ok
  };
  func rewardFenced(id : Text) : Bool = transferFences.size() > 0 and clubRewards.any(func(r) = r.id == id and isFenced(r.club_id));
  func redemptionFenced(id : Text) : Bool = transferFences.size() > 0 and redemptions.any(func(r) = r.id == id and isFenced(r.club_id));
  type PointsSnapshot = { roles : [Types.RoleGrant]; history : [Types.PointsHistoryEntry]; users : [Types.UserClubPoints]; children : [Types.ChildClubPoints];
    rewards : [Types.ClubReward]; redemptions : [Types.RewardRedemption]; cooldowns : [Types.PointsCooldown]; settings : [Types.ClubPointsSettings] };
  func pointsSnapshot(c : Text) : PointsSnapshot = {
    roles = roles.filter(func(x) = x.club_id == c); history = pointsHistory.filter(func(x) = x.club_id == c);
    users = userClubPoints.filter(func(x) = x.club_id == c); children = childClubPoints.filter(func(x) = x.club_id == c);
    rewards = clubRewards.filter(func(x) = x.club_id == c); redemptions = redemptions.filter(func(x) = x.club_id == c);
    cooldowns = cooldowns.filter(func(x) = x.club_id == c); settings = clubPointsSettings.filter(func(x) = x.club_id == c) };
  func dropClub(c : Text) {
    roles := roles.filter(func(x) = x.club_id != c); pointsHistory := pointsHistory.filter(func(x) = x.club_id != c);
    userClubPoints := userClubPoints.filter(func(x) = x.club_id != c); childClubPoints := childClubPoints.filter(func(x) = x.club_id != c);
    clubRewards := clubRewards.filter(func(x) = x.club_id != c); redemptions := redemptions.filter(func(x) = x.club_id != c);
    cooldowns := cooldowns.filter(func(x) = x.club_id != c); clubPointsSettings := clubPointsSettings.filter(func(x) = x.club_id != c);
  };
  public query ({ caller }) func export_club_snapshot(club : Text) : async { #Ok : Blob; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before export");
    #Ok(to_candid (pointsSnapshot(club)))
  };
  public shared ({ caller }) func import_club_snapshot(club : Text, snapshot : Blob) : async { #Ok : Nat; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before import");
    let decoded : ?PointsSnapshot = from_candid (snapshot);
    let s = switch (decoded) { case (?x) x; case null return #Err("Invalid snapshot") };
    if (removalReceiver.snapshotDenied(snapshot)) return #Err("Snapshot references fenced account");
    if (s.roles.any(func(x) = x.club_id != club) or s.history.any(func(x) = x.club_id != club) or s.users.any(func(x) = x.club_id != club)
        or s.children.any(func(x) = x.club_id != club) or s.rewards.any(func(x) = x.club_id != club) or s.redemptions.any(func(x) = x.club_id != club)
        or s.cooldowns.any(func(x) = x.club_id != club) or s.settings.any(func(x) = x.club_id != club)) return #Err("Snapshot contains foreign records");
    if (s.history.any(func(e) = pointsHistory.any(func(x) = x.id == e.id and x.club_id != club))
        or s.rewards.any(func(e) = clubRewards.any(func(x) = x.id == e.id and x.club_id != club))
        or s.redemptions.any(func(e) = redemptions.any(func(x) = x.id == e.id and x.club_id != club))) return #Err("Snapshot id collides with another club");
    dropClub(club); // idempotent replace
    roles := roles.concat(s.roles); pointsHistory := pointsHistory.concat(s.history); userClubPoints := userClubPoints.concat(s.users);
    childClubPoints := childClubPoints.concat(s.children); clubRewards := clubRewards.concat(s.rewards); redemptions := redemptions.concat(s.redemptions);
    cooldowns := cooldowns.concat(s.cooldowns); clubPointsSettings := clubPointsSettings.concat(s.settings);
    #Ok(s.history.size())
  };
  public shared ({ caller }) func purge_club_snapshot(club : Text) : async { #Ok : Nat; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before purge");
    let n = pointsHistory.size(); dropClub(club); #Ok(n - pointsHistory.size())
  };

  func isGovernor(caller : Principal) : Bool {
    not caller.equal(Principal.anonymous()) and governor.equal(caller)
  };
  func hasBulkAccess(caller : Principal) : Bool {
    not caller.equal(Principal.anonymous()) and bulkAccessPrincipals.any(func(p) = p.equal(caller))
  };
  func hasRole(caller : Principal, role : Text, club : Text) : Bool {
    roles.any(func(grant) { grant.user.equal(caller) and grant.role == role and grant.club_id == club and grant.team_id == null })
  };
  // Only the governor chooses the trusted membership source. Never accept
  // roles from the browser; refresh this caller's mirror from club_domain.
  public shared ({ caller }) func set_club_domain_canister(id : Principal) : async { #Ok; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    if (id.equal(Principal.anonymous())) return #Err("Invalid canister");
    clubDomainCanister := ?id;
    #Ok
  };

  func syncClubRoles(caller : Principal, club_id : Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    if (isGovernor(caller)) return #Ok;
    switch (clubDomainCanister) {
      case null #Err("Club membership service is not configured");
      case (?cid) {
        let cd : actor { list_user_club_roles : shared query (Principal, Text) -> async [(Text, ?Text)]; read_account_list_user_club_roles : shared (Principal, Text) -> async [(Text, ?Text)] } = actor (Principal.toText(cid));
        try {
          let fresh = if (accountAdmissionEnabled) do { let removalReply = await cd.read_account_list_user_club_roles(caller, club_id); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply } else do { let removalReply = await cd.list_user_club_roles(caller, club_id); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
          do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
          if (clubDomainCanister != ?cid or isFenced(club_id)) return #Err("Reward authority changed");
          roles := RewardRoleMirror.replace(roles, caller, club_id, fresh);
          #Ok
        } catch (_) { #Err("Could not verify club membership. Please try again.") };
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func refresh_club_roles(club_id : Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not valid(club_id)) return #Err("Invalid club");
    do { let removalReply = await syncClubRoles(caller, club_id); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }
  
    } finally { removalReceiver.leave(caller) };
  };
  // Club/team admins and coaches may award points and administer rewards —
  // mirrors the Supabase RLS "club admin/coach" write policies on
  // points_history, club_rewards and reward_redemptions.
  func isClubAdminOrCoach(caller : Principal, club_id : Text) : Bool {
    isGovernor(caller) or hasRole(caller, "club_admin", club_id)
  };
  // Any role grant scoped to the club counts as membership for read
  // visibility (leaderboards, reward catalog) — mirrors events_domain's
  // isClubMember member-visibility rule.
  func isClubMember(caller : Principal, club : Text) : Bool {
    isGovernor(caller) or roles.any(func(grant) = grant.user.equal(caller) and grant.club_id == club)
  };
  // PROVISIONAL: user subject ids are matched against the caller's principal
  // text, mirroring events_domain's my_rsvps account-id trust convention,
  // until user_id/child_id are bound to principals via identity_access.
  func isSelfUser(caller : Principal, user_id : Text) : Bool {
    Principal.toText(caller) == user_id
  };
  func canReadSubject(caller : Principal, club_id : Text, subject : Types.Subject) : Bool {
    if (isClubAdminOrCoach(caller, club_id)) return true;
    switch (subject) {
      case (#User(uid)) isSelfUser(caller, uid);
      // No parent/child principal link exists canister-side yet, so child
      // balances/history are admin/coach-only for now (provisional, like
      // events_domain's account-id trust note).
      case (#Child(_)) false;
    }
  };

  func rewardAccess(caller : Principal, club : Text, subject : Types.Subject, team : ?Text) : async* ?RewardEvents.Access {
    let authority = clubDomainCanister ?? return null;
    let cd : actor {
      read_reward_access : shared (Principal, Text, RewardEvents.Subject, ?Text) -> async ?RewardEvents.Access;
    } = actor(authority.toText());
    try {
      let access = await (with timeout = 10) cd.read_reward_access(caller, club, subject, team);
      if (clubDomainCanister != ?authority or isFenced(club) or removalReceiver.denied(caller)) return null;
      switch (access) {
        case (?proof) { roles := RewardRoleMirror.replace(roles, caller, club, proof.roles) };
        case null {};
      };
      access
    } catch (_) { null }
  };

  func clubAdmin(caller : Principal, access : RewardEvents.Access) : Bool {
    isGovernor(caller) or (access.member and access.roles.any(func((role, team)) = role == "club_admin" and team == null))
  };

  func staffForTeam(access : RewardEvents.Access, team : ?Text) : Bool {
    team != null and access.member and access.roles.any(func((role, scope)) =
      scope == team and (role == "team_admin" or role == "coach"))
  };

  func ownsSubject(caller : Principal, subject : Types.Subject, access : RewardEvents.Access) : Bool {
    access.member and access.subject_member and (switch (subject) {
      case (#User(id)) isSelfUser(caller, id);
      case (#Child(_)) access.guardian;
    })
  };

  func eligibleChildren(caller : Principal, club : Text, ids : [Text], team : ?Text) : async* ?[(Text, Bool)] {
    if (ids.size() == 0) return ?[];
    if (ids.size() > 100) return null;
    let authority = clubDomainCanister ?? return null;
    let cd : actor { read_reward_child_access_batch : shared (Principal, Text, [Text], ?Text) -> async ?[(Text, Bool)] } = actor(authority.toText());
    try {
      let result = await (with timeout = 10) cd.read_reward_child_access_batch(caller, club, ids, team);
      if (clubDomainCanister != ?authority or isFenced(club) or removalReceiver.denied(caller)) return null;
      result
    } catch (_) { null }
  };

  public shared ({ caller }) func read_reward_eligible_subjects(club : Text, reward_id : Text, child_ids : [Text])
    : async { #Ok : { self : Bool; self_points : Int32; children : [(Text, Int32)] }; #Err : Text } {
    if (not removalReceiver.enter(caller)) return #Err("Account unavailable");
    try {
      auth(caller);
      await admitAccount(caller);
      let reward = clubRewards.find(func(r) = r.id == reward_id and r.club_id == club and r.is_active) ?? return #Err("Reward unavailable");
      let subject : Types.Subject = #User(caller.toText());
      let access = (await* rewardAccess(caller, club, subject, reward.team_id)) ?? return #Err("Reward scope unavailable");
      let children = (await* eligibleChildren(caller, club, child_ids, reward.team_id)) ?? return #Err("Could not verify child reward eligibility");
      if (not clubRewards.any(func(r) = r == reward)) return #Err("Reward changed");
      let self_points = findUserPoints(club, caller.toText());
      let cost : Int = Nat32.toNat(reward.points_required);
      let candidates = children.filter(func((_, allowed)) = allowed).map(func((id, _)) = (id, findChildPoints(club, id)));
      #Ok({ self = ownsSubject(caller, subject, access) and access.team_member and Int32.toInt(self_points) >= cost;
        self_points; children = candidates.filter(func((_, points)) = Int32.toInt(points) >= cost) })
    } finally { removalReceiver.leave(caller) }
  };

  func subjectIds(subject : Types.Subject) : (?Text, ?Text) {
    switch (subject) { case (#User(id)) (?id, null); case (#Child(id)) (null, ?id) }
  };

  func disabled(club : Text) : Bool = clubPointsSettings.any(func(setting) = setting.club_id == club and setting.disabled);

  func isAutomatic(action : Text) : Bool {
    switch (action) {
      case ("early_rsvp" or "early_rsvp_points" or "weekly_chat_streak" or "streak_bonus" or "streak_progress" or
        "duty" or "duty_points" or "attendance" or "attendance_points") true;
      case (_) false;
    }
  };

  func findUserPoints(club_id : Text, user_id : Text) : Int32 {
    switch (userClubPoints.find(func(item) = item.club_id == club_id and item.user_id == user_id)) {
      case (?row) row.points;
      case null 0;
    }
  };
  func findChildPoints(club_id : Text, child_id : Text) : Int32 {
    switch (childClubPoints.find(func(item) = item.club_id == club_id and item.child_id == child_id)) {
      case (?row) row.points;
      case null 0;
    }
  };
  func setUserPoints(club_id : Text, user_id : Text, points : Int32) {
    userClubPoints := userClubPoints.filter(func(item) = not (item.club_id == club_id and item.user_id == user_id));
    userClubPoints := userClubPoints.concat([{ user_id; club_id; points; updated_at_ms = nowMs() }]);
  };
  func setChildPoints(club_id : Text, child_id : Text, points : Int32) {
    childClubPoints := childClubPoints.filter(func(item) = not (item.club_id == club_id and item.child_id == child_id));
    childClubPoints := childClubPoints.concat([{ child_id; club_id; points; updated_at_ms = nowMs() }]);
  };

  public shared ({ caller }) func transfer_governorship(new_governor : Principal) : async { #Ok; #Err : Text } {
    auth(caller);
    if (not isGovernor(caller)) return #Err("Only governor can transfer governorship");
    if (new_governor.equal(Principal.anonymous())) return #Err("New governor cannot be anonymous");
    governor := new_governor;
    #Ok
  };

  public shared ({ caller }) func grant_role(principal : Principal, role : Text, club_id : Text, team_id : ?Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    auth(caller); if (not isGovernor(caller)) return #Err("Governor only");
    if (principal.equal(Principal.anonymous()) or not valid(role) or not valid(club_id)) return #Err("Invalid role assignment");
    if (not roles.any(func(item) = item.user.equal(principal) and item.role == role and item.club_id == club_id and item.team_id == team_id)) {
      roles := roles.concat([{ user = principal; role; club_id; team_id }]);
    };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  };

  // ---------------------------------------------------------------------
  // Awarding
  // ---------------------------------------------------------------------

  // Awards (or, with a negative amount, manually adjusts) points for a
  // subject in a club. Positive awards are cooldown-checked when daily_cap
  // is supplied: mirrors the Supabase try_insert_points_cooldown RPC, which
  // sums today's points_cooldowns rows for (user_id, action_type, scope_id,
  // club_id) and rejects the award once the daily cap would be exceeded.
  // points_cooldowns has no child_id column, so cooldown enforcement only
  // applies to #User subjects — child awards are uncapped canister-side,
  // matching the real schema.
  public shared ({ caller }) func award_points(
    club_id : Text,
    subject : Types.Subject,
    action_type : Text,
    scope_id : Text,
    amount : Int32,
    description : Text,
    source_id : ?Text,
    season_id : ?Text,
    daily_cap : ?Nat32,
  ) : async { #Ok : Types.PointsHistoryEntry; #Err : Text } {
    if (isAutomatic(action_type)) return #Err("Use the canonical points award");
    await* awardPointsAs(caller, club_id, subject, action_type, scope_id, amount, description, source_id, season_id, daily_cap, false)
  };

  func awardPointsAs(caller : Principal,
    club_id : Text,
    subject : Types.Subject,
    action_type : Text,
    scope_id : Text,
    amount : Int32,
    description : Text,
    source_id : ?Text,
    season_id : ?Text,
    daily_cap : ?Nat32,
    once : Bool,
  ) : async* { #Ok : Types.PointsHistoryEntry; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    let target = switch (subject) {
      case (#Child(_)) null;
      case (#User(uid)) { try { await async { ?Principal.fromText(uid) } } catch (_) { return #Err("Invalid account subject") } };
    };
    switch (target) { case (?p) { if (not removalReceiver.enter(p)) return #Err("Account subject fenced") }; case null {} };
    try {
    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    switch (target) { case (?p) { await admitAccount(p); if (removalReceiver.denied(p)) return #Err("Account subject fenced") }; case null {} };
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let pom = action_type == "player_of_match";
    let reversePom = action_type == "pom_removed";
    if (not valid(club_id) or not valid(action_type) or not valid(scope_id) or not validDesc(description)
      or (amount == 0 and not pom)) return #Err("Invalid award");
    let team = if (pom or reversePom) {
      if (source_id != null and source_id != ?scope_id) return #Err("Player-of-match event mismatch");
      let env = rewardsEvents ?? return #Err("Event authority unavailable");
      let eventService : actor { read_reward_event : shared (Text, Text) -> async ?{ team_id : ?Text; winner : ?Text } } = actor(env);
      let event = (try { await (with timeout = 10) eventService.read_reward_event(club_id, scope_id) } catch (_) { null })
        ?? return #Err("Player-of-match event unavailable");
      let winner = switch (subject) { case (#User(id)) "user:" # id; case (#Child(id)) "child:" # id };
      if ((pom and event.winner != ?winner) or (reversePom and event.winner == ?winner))
        return #Err("Player-of-match subject does not match the event");
      event.team_id
    } else null;
    let access = (await* rewardAccess(caller, club_id, subject, team)) ?? return #Err("Reward scope unavailable");
    if (not access.subject_member or not access.team_member) return #Err("Subject is outside the eligible club or team");
    if (engagementMessaging != null and (isEngagement(action_type) or action_type == "chat_message")) return #Err("Trusted engagement producer required");
    let isStreak = action_type == "weekly_chat_streak";
    let (actualAmount, actualDescription) = if (isStreak) {
      if (not ownsSubject(caller, subject, access) or subject != #User(caller.toText()) or not access.premium or disabled(club_id))
        return #Err("Streak award is unavailable");
      let day = (nowMs() / 86_400_000);
      let monday = (day - ((day + 3) % 7)) * 86_400_000;
      if (source_id != ?("week:" # Nat64.toText(monday))) return #Err("Invalid streak source");
      let streak = engagementStreak(club_id, caller.toText());
      if (streak < 3) return #Err("Streak not earned");
      let (tier, bonus) : (Text, Int32) = if (streak >= 7) ("7", 5) else if (streak >= 5) ("5", 3) else ("3", 2);
      (bonus, tier # "-day engagement streak bonus")
    } else {
      if (not (clubAdmin(caller, access) or staffForTeam(access, team))) return #Err("Authorized club or event team staff required");
      (amount, description)
    };
    if (removalReceiver.denied(caller) or isFenced(club_id)) return #Err("Reward scope unavailable");
    switch (target) { case (?p) { if (removalReceiver.denied(p)) return #Err("Account subject fenced") }; case null {} };
    if (not once and isAutomatic(action_type)) return #Err("Use the canonical points award");
    let canonical = if (pom or reversePom) ?scope_id else source_id;
    if (pom) {
      if (amount < 0 or (amount > 0 and not clubRewards.any(func(reward) = reward.club_id == club_id
        and reward.is_active and reward.reward_type == "player_of_match" and
        (reward.team_id == null or reward.team_id == team) and Nat32.toNat(reward.points_required) == Int32.toInt(amount))))
        return #Err("Player-of-match reward does not match the catalog");
    };
    if (reversePom) {
      let credit = findAward(club_id, subject, "player_of_match", scope_id);
      switch (credit) {
        case (?entry) { if (amount != -entry.amount) return #Err("Player-of-match refund mismatch") };
        case null return #Err("Player-of-match award not found");
      }
    };
    if (once or pom or reversePom) {
      let source = canonical ?? return #Err("Canonical award source is required");
      switch (findAward(club_id, subject, action_type, source)) {
        case (?existing) { if (existing.amount == actualAmount) return #Ok(existing); return #Err("Award source already recorded") };
        case null {};
      }
    };
    let ts = nowMs();

    if (amount > 0) {
      switch (subject, daily_cap) {
        case (#User(user_id), ?cap) {
          let today = dayKey(ts);
          let already = cooldowns.filter(func(item) = item.user_id == user_id and item.club_id == club_id and item.action_type == action_type and item.scope_id == scope_id and item.awarded_date == today);
          var sum : Nat32 = 0;
          for (item in already.values()) { sum += item.points_awarded };
          let amountNat = Nat.toNat32(Int.abs(Int32.toInt(amount)));
          if (sum + amountNat > cap) return #Err("Cooldown limit reached");
          let id = "cd-" # club_id # "-" # Nat.toText(cooldowns.size());
          cooldowns := cooldowns.concat([{ id; user_id; club_id; action_type; scope_id; awarded_date = today; points_awarded = amountNat; created_at_ms = ts }]);
        };
        case (_, _) {};
      };
    };

    #Ok(recordAward(caller, club_id, subject, action_type, actualAmount, actualDescription, canonical, season_id,
      switch (target) { case (?p) ?p; case null access.guardian_recipient }))
    } finally { switch (target) { case (?p) removalReceiver.leave(p); case null {} } };
    } finally { removalReceiver.leave(caller) };
  };

  func findAward(club : Text, subject : Types.Subject, action : Text, source : Text) : ?Types.PointsHistoryEntry {
    let (user, child) = subjectIds(subject);
    pointsHistory.find(func(item) =
      item.club_id == club and item.user_id == user and item.child_id == child and
      item.source_type == action and item.source_id == ?source)
  };

  // Ledger, balance, rank transition and notification receipt commit together.
  // This function cannot suspend.
  func recordAward(caller : Principal, club_id : Text, subject : Types.Subject,
    action_type : Text, amount : Int32, description : Text, source_id : ?Text,
    season_id : ?Text, recipient : ?Principal) : Types.PointsHistoryEntry {
    let ts = nowMs();
    let priorRank = if (amount > 0 and rewardsQueue != null) switch (subject) { case (#User(id)) rankFor(club_id, id); case (_) null } else null;
    let prior = switch (subject) {
      case (#User(id)) findUserPoints(club_id, id);
      case (#Child(id)) findChildPoints(club_id, id);
    };
    let (user_id, child_id, balance_after) = switch (subject) {
      case (#User(uid)) {
        let updated = findUserPoints(club_id, uid) + amount;
        setUserPoints(club_id, uid, updated);
        (?uid, null : ?Text, updated);
      };
      case (#Child(cid)) {
        let updated = findChildPoints(club_id, cid) + amount;
        setChildPoints(club_id, cid, updated);
        (null : ?Text, ?cid, updated);
      };
    };

    let entry : Types.PointsHistoryEntry = {
      id = newId("ph");
      club_id; user_id; child_id; amount; balance_after;
      source_type = action_type; source_id; description;
      created_at_ms = ts; created_by = ?caller; season_id;
    };
    pointsHistory := pointsHistory.concat([entry]);
    if (amount > 0 or action_type == "player_of_match") switch (recipient) {
      case (?p) {
        let gained = Int.toText(Int32.toInt(amount));
        let (kind, body) = switch (action_type) {
          case ("early_rsvp") ("early_rsvp_points", "+" # gained # " reward points for responding early!");
          case ("duty_points") ("duty_points", "+" # gained # " reward points for completing a duty!");
          case ("player_of_match") ("player_of_match", switch (subject) {
            case (#User(_)) "🏆 Congratulations! You were selected as Player of the Match!";
            case (#Child(_)) "🏆 Your child was selected as Player of the Match!";
          });
          case ("weekly_chat_streak") ("streak_bonus", description # "! +" # gained # " bonus reward points!");
          case (_) ("points_awarded", "You earned " # gained # " reward points!");
        };
        if (not isEngagement(action_type)) recordNotice(entry.id, club_id, p, kind, body);
        switch (priorRank, if (priorRank == null) null else rankFor(club_id, p.toText())) {
          case (?before, ?after) {
            if (after < before and after <= 20) {
              let emoji = if (after <= 3) "🏆" else if (after <= 10) "🔥" else "📈";
              recordNotice(entry.id, club_id, p, "leaderboard_update",
                emoji # " You're now #" # Nat.toText(after) # " on the leaderboard! Keep going!");
            }
          };
          case (_) {};
        };
        if (clubRewards.any(func(r) = r.club_id == club_id and r.is_active and r.team_id == null
          and Int32.toInt(prior) < Nat32.toNat(r.points_required)
          and Int32.toInt(balance_after) >= Nat32.toNat(r.points_required))) {
          recordNotice(entry.id, club_id, p, "reward_unlocked", "You earned enough points to unlock a reward!");
        }
      };
      case null {};
    };
    entry
  };

  transient let engagementMessaging = switch (ProdRewardAuthorities.peerForPoints(Principal.fromActor(this).toText(), #Messaging)) {
    case (?id) ?id; case null Runtime.envVar<system>("IGNITE_REWARDS_MESSAGING_CANISTER");
  };
  transient let engagementMedia = switch (ProdRewardAuthorities.peerForPoints(Principal.fromActor(this).toText(), #Media)) {
    case (?id) ?id; case null Runtime.envVar<system>("IGNITE_REWARDS_MEDIA_CANISTER");
  };

  // Called by the canister that committed the action. Points never depend on
  // browser-supplied amounts, membership, timestamps or notification text.
  public shared ({ caller }) func record_engagement(
    club : Text, recipient : Principal, action : RewardEvents.Engagement, scope : Text, eventId : Text, happenedAt : Nat64
  ) : async { #Ok; #Err : Text } {
    let (authority, rule, amount, dailyCap, description) : (?Text, Text, Int32, Nat32, Text) = switch action {
      case (#Chat) (engagementMessaging, "chat_engagement", 2, 6, "Chat engagement bonus");
      case (#PhotoUpload) (engagementMedia, "photo_upload", 3, 6, "Photo upload bonus");
      case (#PhotoComment) (engagementMedia, "photo_comment", 1, 3, "Photo comment bonus");
    };
    if (authority != ?caller.toText() or not valid(club) or scope == "" or scope.size() > 256 or eventId == "" or eventId.size() > 256)
      return #Err("Trusted engagement producer required");
    if (Principal.isAnonymous(recipient) or not removalReceiver.enter(recipient)) return #Err("Unavailable recipient");
    try {
      let user = recipient.toText();
      let subject = #User(user);
      let ts = nowMs();
      if (happenedAt > ts or ts - happenedAt > 3_600_000 or dayKey(happenedAt) != dayKey(ts)) return #Err("Expired engagement");
      let today = dayKey(happenedAt);
      let eligible = func() : Bool {
        var earned : Nat32 = 0;
        for (entry in cooldowns.values()) {
          if (entry.user_id == user and entry.club_id == club and entry.action_type == rule and entry.awarded_date == today) {
            if (entry.scope_id == scope) return false;
            earned += entry.points_awarded;
            if (earned >= dailyCap) return false;
          };
        };
        findAward(club, subject, rule, eventId) == null
      };
      if (disabled(club) or isFenced(club) or not eligible()) return #Ok;
      let access = (await* rewardAccess(recipient, club, subject, null)) ?? return #Err("Reward scope unavailable");
      if (not access.member or not access.subject_member or not access.premium or removalReceiver.denied(recipient) or disabled(club) or isFenced(club)) return #Ok;
      if (dayKey(nowMs()) != today or not eligible()) return #Ok;

      // Keep the cap and award atomic after the authority check.
      let newDay = not pointsHistory.any(func row = row.club_id == club and row.user_id == ?user
        and isEngagement(row.source_type) and dayKey(row.created_at_ms) == today);
      cooldowns := cooldowns.concat([{ id = newId("cd"); user_id = user; club_id = club; action_type = rule;
        scope_id = scope; awarded_date = today; points_awarded = Nat32.fromIntWrap(Int32.toInt(amount)); created_at_ms = ts }]);
      let entry = recordAward(caller, club, subject, rule, amount, description, ?eventId, null, ?recipient);
      if (newDay and dayKey(nowMs()) == today) {
        let streak = engagementStreak(club, user);
        if (streak == 2) recordNotice(entry.id, club, recipient, "streak_progress", "🔥 2-day streak! Come back tomorrow for bonus points!");
        if (streak >= 3) {
          let day = nowMs() / 86_400_000;
          let monday = (day - ((day + 3) % 7)) * 86_400_000;
          let source = "week:" # Nat64.toText(monday);
          if (findAward(club, subject, "weekly_chat_streak", source) == null) {
            let (tier, bonus) : (Text, Int32) = if (streak >= 7) ("7", 5) else if (streak >= 5) ("5", 3) else ("3", 2);
            ignore recordAward(caller, club, subject, "weekly_chat_streak", bonus, tier # "-day engagement streak bonus", ?source, null, ?recipient);
          };
        };
      };
      #Ok
    } finally { removalReceiver.leave(recipient) }
  };

  func isEngagement(action : Text) : Bool {
    action == "chat_engagement" or action == "photo_upload" or action == "photo_comment"
  };

  public shared ({ caller }) func award_points_once(
    club_id : Text, subject : Types.Subject, action_type : Text, scope_id : Text,
    amount : Int32, description : Text, source_id : ?Text, season_id : ?Text,
  ) : async { #Ok : Types.PointsHistoryEntry; #Err : Text } {
    if (source_id != ?scope_id or not valid(scope_id)) return #Err("Canonical award source must match scope");
    if (isAutomatic(action_type) and action_type != "weekly_chat_streak") return #Err("Trusted event producer required");
    await* awardPointsAs(caller, club_id, subject, action_type, scope_id, amount, description, source_id, season_id, null, true)
  };

  // Only the paired events service can submit a stored canonical event award.
  public shared ({ caller }) func record_event_reward(club : Text, event : Text, recipient : Principal,
    subject : Types.Subject, action : Text, team : ?Text) : async { #Ok; #Skipped; #Err : Text } {
    if (rewardsEvents != ?caller.toText()) return #Err("Trusted event producer required");
    if (not valid(club) or not valid(event) or Principal.isAnonymous(recipient)) return #Skipped;
    let (amount, description) : (Int32, Text) = switch (action) {
      case ("early_rsvp") (5, "Early RSVP bonus");
      case ("duty_points") (10, "Completed event duty");
      case (_) return #Err("Unsupported event reward");
    };
    if (action == "duty_points" and subject != #User(recipient.toText())) return #Err("Duty assignee mismatch");
    if (removalReceiver.denied(recipient)) return #Skipped;
    let access = (await* rewardAccess(recipient, club, subject, team)) ?? return #Err("Reward scope unavailable");
    if (not ownsSubject(recipient, subject, access) or not access.team_member or not access.premium or disabled(club))
      return #Skipped;
    if (findAward(club, subject, action, event) != null) return #Ok;
    ignore recordAward(caller, club, subject, action, amount, description, ?event, null, ?recipient);
    #Ok
  };

  // Consecutive UTC days (ending today or yesterday) with an engagement
  // entry for the user — the canister-side counterpart of the Supabase
  // get_engagement_streak RPC. Engagement sources mirror the frontend's
  // ENGAGEMENT_SOURCE_TYPES set.
  public query ({ caller }) func get_engagement_streak(club_id : Text, user_id : Text) : async { #Ok : Nat32; #Err : Text } {
    denyLegacyAccountQuery();
    if (not canReadSubject(caller, club_id, #User(user_id))) return #Err("Forbidden");
    #Ok(engagementStreak(club_id, user_id))
  };

  func engagementStreak(club_id : Text, user_id : Text) : Nat32 {
    var days : [Nat64] = [];
    for (item in pointsHistory.values()) {
      if (item.club_id == club_id and item.user_id == ?user_id and
          isEngagement(item.source_type)) {
        let d = item.created_at_ms / 86_400_000;
        if (not days.any(func(x) = x == d)) { days := days.concat([d]) };
      };
    };
    var cursor = nowMs() / 86_400_000;
    if (not days.any(func(x) = x == cursor)) {
      if (cursor == 0) return 0;
      cursor -= 1;
    };
    var streak : Nat32 = 0;
    while (days.any(func(x) = x == cursor)) {
      streak += 1;
      if (cursor == 0) return streak;
      cursor -= 1;
    };
    streak
  };

  // ---------------------------------------------------------------------
  // Club points settings
  // ---------------------------------------------------------------------

  // Any club member may read the points-module settings (the kill switch and
  // display name drive UI rendering for everyone) — mirrors the public
  // select policies on club_subscriptions/clubs.
  public query ({ caller }) func get_club_points_settings(club_id : Text) : async { #Ok : ?Types.ClubPointsSettings; #Err : Text } {
    denyLegacyAccountQuery();
    if (not isClubMember(caller, club_id)) return #Err("Club membership required");
    #Ok(clubPointsSettings.find(func(item) = item.club_id == club_id))
  };

  public shared ({ caller }) func save_club_points_settings(
    club_id : Text,
    display_name : ?Text,
    disabled : Bool,
    points_icon_url : ?Text,
    disable_team_pom_rewards : Bool,
  ) : async { #Ok : Types.ClubPointsSettings; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not valid(club_id)) return #Err("Invalid club");
    switch (do { let removalReply = await syncClubRoles(caller, club_id); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply }) { case (#Err(e)) return #Err(e); case (#Ok) {} };
    switch (display_name) { case (?n) { if (not valid(n)) return #Err("Invalid display name") }; case null {} };
    switch (points_icon_url) { case (?u) { if (not valid(u)) return #Err("Invalid points icon") }; case null {} };
    if (not isClubAdminOrCoach(caller, club_id)) return #Err("Club admin or coach required");
    let ts = nowMs();
    let row : Types.ClubPointsSettings = { club_id; display_name; disabled; updated_at_ms = ts; points_icon_url; disable_team_pom_rewards };
    clubPointsSettings := clubPointsSettings.filter(func(item) = item.club_id != club_id).concat([row]);
    #Ok(row)
  
    } finally { removalReceiver.leave(caller) };
  };

  // ---------------------------------------------------------------------
  // Balances
  // ---------------------------------------------------------------------

  public query ({ caller }) func get_user_points(club_id : Text, user_id : Text) : async { #Ok : Int32; #Err : Text } {
    denyLegacyAccountQuery();
    if (not canReadSubject(caller, club_id, #User(user_id))) return #Err("Forbidden");
    #Ok(findUserPoints(club_id, user_id))
  };

  public query ({ caller }) func get_child_points(club_id : Text, child_id : Text) : async { #Ok : Int32; #Err : Text } {
    denyLegacyAccountQuery();
    if (not canReadSubject(caller, club_id, #Child(child_id))) return #Err("Forbidden");
    #Ok(findChildPoints(club_id, child_id))
  };

  // ---- Bulk lookups (useAllUserClubPoints / useChildrenClubPoints parity) ----
  // Cross-club and batched reads. Results are filtered per club through the
  // same canReadSubject rule as the single-row getters, so a caller only ever
  // sees balances they could already read one at a time — no new visibility.

  public query ({ caller }) func get_user_points_all_clubs(user_id : Text) : async { #Ok : [(Text, Int32)]; #Err : Text } {
    denyLegacyAccountQuery();
    auth(caller);
    #Ok(userClubPoints
      .filter(func(item) = item.user_id == user_id and canReadSubject(caller, item.club_id, #User(user_id)))
      .map(func(item) = (item.club_id, item.points)))
  };

  public query ({ caller }) func get_child_points_all_clubs(child_id : Text) : async { #Ok : [(Text, Int32)]; #Err : Text } {
    denyLegacyAccountQuery();
    auth(caller);
    #Ok(childClubPoints
      .filter(func(item) = item.child_id == child_id and canReadSubject(caller, item.club_id, #Child(child_id)))
      .map(func(item) = (item.club_id, item.points)))
  };

  public query ({ caller }) func get_child_points_batch(club_id : Text, child_ids : [Text]) : async { #Ok : [(Text, Int32)]; #Err : Text } {
    denyLegacyAccountQuery();
    auth(caller);
    if (child_ids.size() > 500) return #Err("At most 500 child ids per batch");
    #Ok(childClubPoints
      .filter(func(item) = item.club_id == club_id and child_ids.any(func(id) = id == item.child_id) and canReadSubject(caller, club_id, #Child(item.child_id)))
      .map(func(item) = (item.child_id, item.points)))
  };

  // Window start (ms) for leaderboard queries — mirrors the Supabase
  // _leaderboard_window_start(_window) helper: "week" = trailing 7 days,
  // "month" = trailing 30 days, anything else (including "all_time") = 0
  // (no lower bound).
  func windowStartMs(window : Text, now : Nat64) : Nat64 {
    if (window == "week") { if (now > 604_800_000) now - 604_800_000 else 0 }
    else if (window == "month") { if (now > 2_592_000_000) now - 2_592_000_000 else 0 }
    else 0
  };

  public type LeaderboardEntry = { subject_id : Text; points : Int32; rank : Nat; total : Nat; hidden : Bool };

  func leaderboardHidden(id : Text) : Bool = Map.get(hiddenLeaderboardMembers, Text.compare, id) == ?true;

  func rankingTotals(club : Text, subjectKind : { #User; #Child }, start : Nat64, viewer : ?Text) : Map.Map<Text, Int32> {
    let totals = Map.empty<Text, Int32>();
    for (item in pointsHistory.values()) {
      if (item.club_id == club and item.created_at_ms >= start) {
        let id = switch (subjectKind) { case (#User) item.user_id; case (#Child) item.child_id };
        switch (id) {
          case (?id) {
            if (subjectKind == #Child or not leaderboardHidden(id) or viewer == ?id) {
              let previous : Int32 = Map.get(totals, Text.compare, id) ?? 0;
              Map.add(totals, Text.compare, id, previous + item.amount);
            }
          };
          case null {};
        }
      }
    };
    totals
  };

  func rankFor(club : Text, id : Text) : ?Nat {
    let totals = rankingTotals(club, #User, 0, null);
    let points = Map.get(totals, Text.compare, id) ?? return null;
    var rank = 1;
    for ((other, score) in Map.entries(totals)) {
      if (score > points or (score == points and Text.compare(other, id) == #less)) rank += 1;
    };
    ?rank
  };

  func leaderboard(club : Text, kind : { #User; #Child }, window : Text, limit : Nat, viewer : ?Text) : [LeaderboardEntry] {
    let totals = rankingTotals(club, kind, windowStartMs(window, nowMs()), viewer);
    let entries = Iter.toArray(Map.entries(totals)).sort(func(a, b) =
      if (a.1 == b.1) Text.compare(a.0, b.0) else Int32.compare(b.1, a.1));
    let total = entries.size();
    let cap = Nat.min(limit, 1000);
    let result = Queue.empty<LeaderboardEntry>();
    var rank = 0;
    var shown = 0;
    for ((subject_id, points) in entries.values()) {
      rank += 1;
      let hidden = kind == #User and leaderboardHidden(subject_id);
      if ((not hidden and shown < cap) or viewer == ?subject_id) {
        Queue.pushBack(result, { subject_id; points; rank; total; hidden });
        if (not hidden) shown += 1;
      }
    };
    Queue.toArray(result)
  };

  // A caller may request scores for their roster in bounded batches; never
  // derive a team total from an accidentally truncated club ranking.
  public shared ({ caller }) func read_team_reward_scores(
    club : Text, window : Text, user_ids : [Text], child_ids : [Text],
  ) : async { #Ok : [(Text, [(Text, Int32)])]; #Err : Text } {
    if (user_ids.size() + child_ids.size() > 500 or not removalReceiver.enter(caller)) return #Err("Reward score scope unavailable");
    try {
      auth(caller);
      await admitAccount(caller);
      let scope = (await* rewardAccess(caller, club, #User(caller.toText()), null)) ?? return #Err("Club membership unavailable");
      if (not scope.member and not isGovernor(caller)) return #Err("Forbidden");
      let start = windowStartMs(window, nowMs());
      let adults = rankingTotals(club, #User, start, null);
      let children = rankingTotals(club, #Child, start, null);
      func selected(ids : [Text], totals : Map.Map<Text, Int32>) : [(Text, Int32)] {
        let result = Queue.empty<(Text, Int32)>();
        for (id in ids.values()) {
          switch (Map.get(totals, Text.compare, id)) {
            case (?points) Queue.pushBack(result, (id, points));
            case null {};
          }
        };
        Queue.toArray(result)
      };
      #Ok([("user", selected(user_ids, adults)), ("child", selected(child_ids, children))])
    } finally { removalReceiver.leave(caller) };
  };

  public query ({ caller }) func get_leaderboard(club_id : Text, subjectKind : { #User; #Child }, window : Text, top_n : Nat) : async { #Ok : [LeaderboardEntry]; #Err : Text } {
    denyLegacyAccountQuery();
    if (not isClubMember(caller, club_id)) return #Err("Forbidden");
    #Ok(leaderboard(club_id, subjectKind, window, top_n, null))
  };

  public shared ({ caller }) func set_leaderboard_opt_out(hidden : Bool) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) return #Err("Account unavailable");
    try {
      auth(caller);
      await admitAccount(caller);
      if (removalReceiver.denied(caller)) return #Err("Account unavailable");
      if (hidden) Map.add(hiddenLeaderboardMembers, Text.compare, caller.toText(), true)
      else Map.remove(hiddenLeaderboardMembers, Text.compare, caller.toText());
      #Ok
    } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_leaderboard_opt_out() : async { #Ok : Bool; #Err : Text } {
    if (not removalReceiver.enter(caller)) return #Err("Account unavailable");
    try {
      auth(caller);
      await admitAccount(caller);
      #Ok(leaderboardHidden(caller.toText()))
    } finally { removalReceiver.leave(caller) }
  };

  // ---------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------

  public type HistoryPage = { items : [Types.PointsHistoryEntry]; total : Nat };

  public query ({ caller }) func list_points_history(club_id : Text, subject : ?Types.Subject, offset : Nat, limit : Nat) : async { #Ok : HistoryPage; #Err : Text } {
    denyLegacyAccountQuery();
    let allowed = switch (subject) {
      case (?s) canReadSubject(caller, club_id, s);
      case null isClubAdminOrCoach(caller, club_id);
    };
    if (not allowed) return #Err("Forbidden");
    let matches = pointsHistory.filter(func(item) =
      item.club_id == club_id and (
        switch (subject) {
          case null true;
          case (?(#User(uid))) item.user_id == ?uid;
          case (?(#Child(cid))) item.child_id == ?cid;
        }
      )
    );
    let sorted = matches.sort(func(a, b) = if (a.created_at_ms == b.created_at_ms) Text.compare(b.id, a.id) else Nat64.compare(b.created_at_ms, a.created_at_ms));
    let total = sorted.size();
    if (offset >= total) return #Ok({ items = []; total });
    let count = Nat.min(Nat.min(limit, 100), Nat.sub(total, offset));
    #Ok({ items = Array.tabulate<Types.PointsHistoryEntry>(count, func(i) = sorted[offset + i]); total })
  };

  // ---------------------------------------------------------------------
  // Rewards (club_admin/governor administered; club members read)
  // ---------------------------------------------------------------------

  public shared ({ caller }) func create_reward(
    club_id : Text, name : Text, description : ?Text, points_required : Nat32,
    is_default : Bool, reward_type : Text, logo_url : ?Text, show_qr_code : Bool,
    sponsor_id : ?Text, team_id : ?Text,
  ) : async { #Ok : Types.ClubReward; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not valid(club_id) or not valid(name) or not valid(reward_type)) return #Err("Invalid reward");
    let access = (await* rewardAccess(caller, club_id, #User(caller.toText()), team_id)) ?? return #Err("Reward scope unavailable");
    if (not clubAdmin(caller, access)) return #Err("Club admin required");
    if (not access.team_active or points_required > 2_147_483_647) return #Err("Invalid reward team or cost");
    let ts = nowMs();
    let reward : Types.ClubReward = {
      id = newId("rwd");
      club_id; name; description; points_required; is_default; is_active = true;
      logo_url; reward_type; qr_code_url = null; show_qr_code; sponsor_id;
      created_at_ms = ts; updated_at_ms = ts; team_id;
    };
    clubRewards := clubRewards.concat([reward]);
    #Ok(reward)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func update_reward(
    id : Text, name : Text, description : ?Text, points_required : Nat32,
    is_default : Bool, is_active : Bool, reward_type : Text, logo_url : ?Text,
    qr_code_url : ?Text, show_qr_code : Bool, sponsor_id : ?Text, team_id : ?Text,
  ) : async { #Ok : Types.ClubReward; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    auth(caller);
    switch (clubRewards.find(func(item) = item.id == id)) {
      case null #Err("Reward not found");
      case (?current) {
        let access = (await* rewardAccess(caller, current.club_id, #User(caller.toText()), team_id)) ?? return #Err("Reward scope unavailable");
        if (not clubAdmin(caller, access)) return #Err("Club admin required");
        if (not valid(name) or not valid(reward_type) or not access.team_active or points_required > 2_147_483_647)
          return #Err("Invalid reward update");
        let latest = clubRewards.find(func(item) = item.id == id and item.club_id == current.club_id) ?? return #Err("Reward not found");
        let updated : Types.ClubReward = { latest with name; description; points_required; is_default; is_active; reward_type; logo_url; qr_code_url; show_qr_code; sponsor_id; team_id; updated_at_ms = nowMs() };
        clubRewards := clubRewards.map(func(item) = if (item.id == id) updated else item);
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func delete_reward(id : Text) : async { #Ok; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (rewardFenced(id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (clubRewards.find(func(item) = item.id == id)) {
      case null #Err("Reward not found");
      case (?current) {
        let access = (await* rewardAccess(caller, current.club_id, #User(caller.toText()), null)) ?? return #Err("Reward scope unavailable");
        if (not clubAdmin(caller, access)) return #Err("Club admin required");
        clubRewards := clubRewards.filter(func(item) = item.id != id);
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  public query ({ caller }) func list_rewards(club_id : Text, team_id : ?Text, active_only : Bool) : async { #Ok : [Types.ClubReward]; #Err : Text } {
    denyLegacyAccountQuery();
    if (not isClubMember(caller, club_id)) return #Err("Forbidden");
    #Ok(clubRewards.filter(func(item) =
      item.club_id == club_id
        and (team_id == null or item.team_id == null or item.team_id == team_id)
        and (not active_only or item.is_active)
    ))
  };

  // ---------------------------------------------------------------------
  // Redemptions
  // ---------------------------------------------------------------------

  // A redemption request belongs to its authenticated requester and exact subject.
  public shared ({ caller }) func redeem_reward(club_id : Text, subject : Types.Subject, reward_id : Text, idempotency_key : ?Text) : async { #Ok : Types.RewardRedemption; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    let target = switch (subject) {
      case (#Child(_)) null;
      case (#User(uid)) { try { await async { ?Principal.fromText(uid) } } catch (_) { return #Err("Invalid account subject") } };
    };
    switch (target) { case (?p) { if (not removalReceiver.enter(p)) return #Err("Account subject fenced") }; case null {} };
    try {
    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    switch (target) { case (?p) { await admitAccount(p); if (removalReceiver.denied(p)) return #Err("Account subject fenced") }; case null {} };
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let key = idempotency_key ?? return #Err("Redemption request key required");
    if (not valid(key)) return #Err("Invalid redemption request key");
    let request = caller.toText() # ":" # key;
    let catalog = clubRewards.find(func(item) = item.id == reward_id and item.club_id == club_id);
    let team = switch (catalog) { case (?r) r.team_id; case null null };
    let access = (await* rewardAccess(caller, club_id, subject, team)) ?? return #Err("Reward scope unavailable");
    if (not ownsSubject(caller, subject, access) or not access.team_member) return #Err("Forbidden");
    if (isFenced(club_id) or removalReceiver.denied(caller)) return #Err("Reward scope unavailable");
    let (user, child) = subjectIds(subject);
    switch (Map.get(redemptionRequests, Text.compare, request)) {
      case (?id) {
        let existing = redemptions.find(func(r) = r.id == id) ?? return #Err("Redemption request receipt unavailable");
        if (existing.club_id != club_id or existing.reward_id != reward_id or existing.user_id != user or existing.child_id != child)
          return #Err("Redemption request does not match its receipt");
        return #Ok(existing);
      };
      case null {};
    };
    // Bind legacy retries only when the debit proves who requested the exact
    // redemption. Historical rows and their source references are preserved.
    switch (redemptions.find(func(r) = r.club_id == club_id and r.reward_id == reward_id and
      r.user_id == user and r.child_id == child and r.idempotency_key == ?key and
      pointsHistory.any(func(h) = h.club_id == club_id and h.user_id == user and h.child_id == child
        and h.created_by == ?caller and h.source_type == "redemption" and (h.source_id == ?r.id or h.source_id == ?reward_id)
        and h.created_at_ms == r.created_at_ms))) {
      case (?existing) return #Ok(existing);
      case null {};
    };
    switch (clubRewards.find(func(item) = item.id == reward_id and item.club_id == club_id)) {
      case null #Err("Reward not found");
      case (?reward) {
        if (not reward.is_active or reward.team_id != team) return #Err("Reward changed");
        if (reward.points_required > 2_147_483_647) return #Err("Invalid reward cost");
        let (user_id, child_id, balance) = switch (subject) {
          case (#User(uid)) (?uid, null : ?Text, findUserPoints(club_id, uid));
          case (#Child(cid)) (null : ?Text, ?cid, findChildPoints(club_id, cid));
        };
        let cost = Int32.fromNat32(reward.points_required);
        if (balance < cost) return #Err("Insufficient points");
        let ts = nowMs();
        let newBalance = balance - cost;
        switch (subject) {
          case (#User(uid)) setUserPoints(club_id, uid, newBalance);
          case (#Child(cid)) setChildPoints(club_id, cid, newBalance);
        };
        let redemptionId = newId("rdm");
        let historyEntry : Types.PointsHistoryEntry = {
          id = newId("ph");
          club_id; user_id; child_id; amount = -cost; balance_after = newBalance;
          source_type = "redemption"; source_id = ?redemptionId; description = "Redeemed: " # reward.name;
          created_at_ms = ts; created_by = ?caller; season_id = null;
        };
        pointsHistory := pointsHistory.concat([historyEntry]);
        let redemption : Types.RewardRedemption = {
          id = redemptionId;
          reward_id; club_id; user_id; child_id; points_spent = reward.points_required;
          status = "pending"; verified_by = null; verified_at_ms = null;
          created_at_ms = ts; redeemed_at_ms = null; idempotency_key;
        };
        redemptions := redemptions.concat([redemption]);
        Map.add(redemptionRequests, Text.compare, request, redemption.id);
        recordNotice(historyEntry.id, club_id, caller, "reward_redeemed", "You redeemed a reward.");
        #Ok(redemption)
      };
    }
  
    } finally { switch (target) { case (?p) removalReceiver.leave(p); case null {} } };
    } finally { removalReceiver.leave(caller) };
  };

  func redemptionSubject(redemption : Types.RewardRedemption) : ?Types.Subject {
    switch (redemption.user_id, redemption.child_id) {
      case (?uid, null) ?#User(uid);
      case (null, ?cid) ?#Child(cid);
      case (_) null;
    }
  };

  func requireRedemptionAccess(caller : Principal, id : Text, allowClaim : Bool) : async* { #Ok : Types.RewardRedemption; #Err : Text } {
    let original = redemptions.find(func(item) = item.id == id) ?? return #Err("Redemption not found");
    let subject = redemptionSubject(original) ?? return #Err("Invalid redemption subject");
    let team = switch (clubRewards.find(func(item) = item.id == original.reward_id and item.club_id == original.club_id)) {
      case (?reward) reward.team_id;
      case null null;
    };
    let access = (await* rewardAccess(caller, original.club_id, subject, team)) ?? return #Err("Reward scope unavailable");
    if (not access.subject_member or not (clubAdmin(caller, access) or
      (access.team_member and (staffForTeam(access, team) or (allowClaim and ownsSubject(caller, subject, access))))))
      return #Err("Redemption access denied");
    if (isFenced(original.club_id) or removalReceiver.denied(caller)) return #Err("Reward scope unavailable");
    let current = redemptions.find(func(item) = item.id == id) ?? return #Err("Redemption not found");
    if (current.club_id != original.club_id or redemptionSubject(current) != ?subject or current.reward_id != original.reward_id)
      return #Err("Redemption changed");
    let currentTeam = switch (clubRewards.find(func(r) = r.id == current.reward_id and r.club_id == current.club_id)) {
      case (?reward) reward.team_id;
      case null null;
    };
    if (currentTeam != team) return #Err("Reward changed");
    #Ok(current)
  };

  public shared ({ caller }) func approve_redemption(id : Text) : async { #Ok : Types.RewardRedemption; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (redemptionFenced(id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (await* requireRedemptionAccess(caller, id, false)) {
      case (#Err(e)) #Err(e);
      case (#Ok(current)) {
        if (current.status == "approved") return #Ok(current);
        if (current.status != "pending") return #Err("Redemption not pending");
        let updated = { current with status = "approved"; verified_by = ?caller; verified_at_ms = ?nowMs() };
        redemptions := redemptions.map(func(item) = if (item.id == id) updated else item);
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func fulfill_redemption(id : Text) : async { #Ok : Types.RewardRedemption; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (redemptionFenced(id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (await* requireRedemptionAccess(caller, id, true)) {
      case (#Err(e)) #Err(e);
      case (#Ok(current)) {
        if (current.status == "fulfilled") return #Ok(current);
        if (current.status != "pending" and current.status != "approved") return #Err("Redemption not fulfillable");
        let ts = nowMs();
        let updated = { current with status = "fulfilled"; verified_by = ?caller; verified_at_ms = ?ts; redeemed_at_ms = ?ts };
        redemptions := redemptions.map(func(item) = if (item.id == id) updated else item);
        // New redemptions always have a bound debit. Resolve recipients from
        // that receipt, never from data supplied by a browser.
        switch (pointsHistory.find(func(h) = h.club_id == current.club_id and h.source_type == "redemption" and h.source_id == ?id
          and h.user_id == current.user_id and h.child_id == current.child_id)) {
          case (?receipt) switch (receipt.created_by) {
            case (?recipient) recordNotice(receipt.id, current.club_id, recipient, "reward_claimed", "Your reward was claimed.");
            case null {};
          };
          case null {};
        };
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  // Cancelling refunds the spent points back to the subject's balance and
  // logs a compensating positive points_history entry.
  public shared ({ caller }) func cancel_redemption(id : Text) : async { #Ok : Types.RewardRedemption; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (redemptionFenced(id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (await* requireRedemptionAccess(caller, id, false)) {
      case (#Err(e)) #Err(e);
      case (#Ok(current)) {
        if (current.status == "cancelled") return #Ok(current);
        if (current.status == "fulfilled") return #Err("Redemption cannot be cancelled");
        let refund = Int32.fromNat32(current.points_spent);
        let ts = nowMs();
        let newBalance = switch (current.user_id, current.child_id) {
          case (?uid, _) { let bal = findUserPoints(current.club_id, uid) + refund; setUserPoints(current.club_id, uid, bal); bal };
          case (_, ?cid) { let bal = findChildPoints(current.club_id, cid) + refund; setChildPoints(current.club_id, cid, bal); bal };
          case (_, _) (0 : Int32);
        };
        let historyEntry : Types.PointsHistoryEntry = {
          id = newId("ph");
          club_id = current.club_id; user_id = current.user_id; child_id = current.child_id;
          amount = refund; balance_after = newBalance; source_type = "redemption_refund"; source_id = ?current.reward_id;
          description = "Refund for cancelled redemption"; created_at_ms = ts; created_by = ?caller; season_id = null;
        };
        pointsHistory := pointsHistory.concat([historyEntry]);
        let updated = { current with status = "cancelled"; verified_by = ?caller; verified_at_ms = ?ts };
        redemptions := redemptions.map(func(item) = if (item.id == id) updated else item);
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  public query ({ caller }) func list_redemptions(club_id : Text, subject : ?Types.Subject) : async { #Ok : [Types.RewardRedemption]; #Err : Text } {
    denyLegacyAccountQuery();
    let isAdmin = isClubAdminOrCoach(caller, club_id);
    switch (subject) {
      case null { if (not isAdmin) return #Err("Forbidden") };
      case (?s) { if (not isAdmin and not canReadSubject(caller, club_id, s)) return #Err("Forbidden") };
    };
    #Ok(redemptions.filter(func(item) =
      item.club_id == club_id and (
        switch (subject) {
          case null true;
          case (?(#User(uid))) item.user_id == ?uid;
          case (?(#Child(cid))) item.child_id == ?cid;
        }
      )
    ))
  };

  // ---------------------------------------------------------------------
  // Governance / export
  // ---------------------------------------------------------------------

  public shared ({ caller }) func addBulkAccessPrincipal(principal : Principal) : async { #Ok; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    if (principal.equal(Principal.anonymous())) return #Err("Invalid principal");
    if (not bulkAccessPrincipals.any(func(p) = p.equal(principal))) { bulkAccessPrincipals := bulkAccessPrincipals.concat([principal]) };
    #Ok
  };

  public shared ({ caller }) func removeBulkAccessPrincipal(principal : Principal) : async { #Ok; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    bulkAccessPrincipals := bulkAccessPrincipals.filter(func(p) = not p.equal(principal));
    #Ok
  };

  public query ({ caller }) func listBulkAccessPrincipals() : async { #Ok : [Principal]; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    #Ok(bulkAccessPrincipals)
  };

  public query ({ caller }) func export_state() : async {
    #Ok : {
      schema : Nat32; governor : Principal; roles : [Types.RoleGrant];
      pointsHistory : [Types.PointsHistoryEntry]; userClubPoints : [Types.UserClubPoints];
      childClubPoints : [Types.ChildClubPoints]; clubRewards : [Types.ClubReward];
      redemptions : [Types.RewardRedemption]; cooldowns : [Types.PointsCooldown];
    };
    #Err : Text;
  } {
    if (not isGovernor(caller) and not hasBulkAccess(caller)) return #Err("Governor required");
    #Ok({ schema = 1; governor; roles; pointsHistory; userClubPoints; childClubPoints; clubRewards; redemptions; cooldowns })
  };
  // Governor-only: moves every stored reference of one user's sign-in ID (old) to a new one.
  // Any NEW stored principal / principal-text field added to this canister must be added here.
  public shared ({ caller }) func rekey_principal(old : Principal, new : Principal, dry_run : Bool) : async { #ok : Nat; #err : Text } {
    if (removalReceiver.denied(old) or removalReceiver.denied(new)) return #err("Account removal fenced");
    if (not isGovernor(caller)) return #err("Forbidden");
    if (old.equal(Principal.anonymous()) or new.equal(Principal.anonymous())) return #err("Invalid principal");
    if (old.equal(new)) return #err("Old and new principal must differ");
    if (old.equal(governor)) return #err("Cannot rekey the governor");

    let oldText = Principal.toText(old);
    let newText = Principal.toText(new);
    func textMatchesOld(t : Text) : Bool { t == oldText or t == ("principal:" # oldText) };
    func rekeyText(t : Text) : Text {
      if (t == oldText) newText
      else if (t == ("principal:" # oldText)) "principal:" # newText
      else t
    };

    // Conflict guard: count NON-EPHEMERAL records already referencing `new`.
    var conflicts = 0;
    conflicts += roles.filter(func(r) = r.user.equal(new)).size();
    conflicts += pointsHistory.filter(func(p) = p.user_id == ?newText or p.created_by == ?new).size();
    conflicts += userClubPoints.filter(func(u) = u.user_id == newText).size();
    conflicts += redemptions.filter(func(r) = r.user_id == ?newText or r.verified_by == ?new).size();
    conflicts += cooldowns.filter(func(c) = c.user_id == newText).size();
    conflicts += bulkAccessPrincipals.filter(func(p) = p.equal(new)).size();
    if (conflicts > 0) return #err("New sign-in ID already has " # Nat.toText(conflicts) # " record(s) in club_points_domain");

    var changed = 0;

    // roles
    let newRoles = roles.map(func(r : Types.RoleGrant) : Types.RoleGrant {
      if (r.user.equal(old)) { changed += 1; { r with user = new } } else r
    });

    // pointsHistory (user_id text, created_by principal)
    let newPointsHistory = pointsHistory.map(func(p : Types.PointsHistoryEntry) : Types.PointsHistoryEntry {
      var row = p;
      if (textMatchesOld(switch (row.user_id) { case (?u) u; case null "" }) and row.user_id != null) {
        changed += 1; row := { row with user_id = ?rekeyText(switch (row.user_id) { case (?u) u; case null "" }) };
      };
      switch (row.created_by) {
        case (?cb) { if (cb.equal(old)) { changed += 1; row := { row with created_by = ?new } } };
        case null {};
      };
      row
    });

    // userClubPoints (keyed by user_id text) — move entry; if new already exists (shouldn't due to guard)
    let newUserClubPoints = userClubPoints.map(func(u : Types.UserClubPoints) : Types.UserClubPoints {
      if (u.user_id == oldText) { changed += 1; { u with user_id = newText } } else u
    });

    // redemptions (user_id text, verified_by principal)
    let newRedemptions = redemptions.map(func(r : Types.RewardRedemption) : Types.RewardRedemption {
      var row = r;
      if (row.user_id == ?oldText) { changed += 1; row := { row with user_id = ?newText } };
      switch (row.verified_by) {
        case (?vb) { if (vb.equal(old)) { changed += 1; row := { row with verified_by = ?new } } };
        case null {};
      };
      row
    });

    // cooldowns (user_id text, keyed with other fields but not a unique key by itself)
    let newCooldowns = cooldowns.map(func(c : Types.PointsCooldown) : Types.PointsCooldown {
      if (c.user_id == oldText) { changed += 1; { c with user_id = newText } } else c
    });

    // bulkAccessPrincipals (array of principals) — replace, dedupe if new already present
    var newBulkAccess = bulkAccessPrincipals;
    if (bulkAccessPrincipals.any(func(p) = p.equal(old))) {
      changed += 1;
      if (bulkAccessPrincipals.any(func(p) = p.equal(new))) {
        newBulkAccess := bulkAccessPrincipals.filter(func(p) = not p.equal(old));
      } else {
        newBulkAccess := bulkAccessPrincipals.map(func(p) = if (p.equal(old)) new else p);
      };
    };

    if (not dry_run) {
      roles := newRoles;
      pointsHistory := newPointsHistory;
      userClubPoints := newUserClubPoints;
      redemptions := newRedemptions;
      cooldowns := newCooldowns;
      bulkAccessPrincipals := newBulkAccess;
    };

    #ok(changed)
  };



  func canReadCurrentSubject(caller : Principal, club : Text, subject : Types.Subject) : async* Bool {
    let access = (await* rewardAccess(caller, club, subject, null)) ?? return false;
    access.subject_member and (ownsSubject(caller, subject, access) or clubAdmin(caller, access))
  };

  func canReadCurrentClubLedger(caller : Principal, club : Text) : async* Bool {
    let access = (await* rewardAccess(caller, club, #User(caller.toText()), null)) ?? return false;
    clubAdmin(caller, access)
  };

  // Additive protected consensus reads; live UI rollout is a separate release gate.
  public shared ({ caller }) func read_account_get_engagement_streak(club_id : Text, user_id : Text) : async { #Ok : Nat32; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (not isSelfUser(caller, user_id) and not (await* canReadCurrentSubject(caller, club_id, #User(user_id)))) return #Err("Forbidden");
    var days : [Nat64] = [];
    for (item in pointsHistory.values()) {
      if (item.club_id == club_id and item.user_id == ?user_id and
          isEngagement(item.source_type)) {
        let d = item.created_at_ms / 86_400_000;
        if (not days.any(func(x) = x == d)) { days := days.concat([d]) };
      };
    };
    var cursor = nowMs() / 86_400_000;
    if (not days.any(func(x) = x == cursor)) {
      if (cursor == 0) return #Ok(0);
      cursor -= 1;
    };
    var streak : Nat32 = 0;
    while (days.any(func(x) = x == cursor)) {
      streak += 1;
      if (cursor == 0) return #Ok(streak);
      cursor -= 1;
    };
    #Ok(streak)
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_club_points_settings(club_id : Text) : async { #Ok : ?Types.ClubPointsSettings; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (not isClubMember(caller, club_id)) return #Err("Club membership required");
    #Ok(clubPointsSettings.find(func(item) = item.club_id == club_id))
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_user_points(club_id : Text, user_id : Text) : async { #Ok : Int32; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (not isSelfUser(caller, user_id) and not (await* canReadCurrentSubject(caller, club_id, #User(user_id)))) return #Err("Forbidden");
    #Ok(findUserPoints(club_id, user_id))
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_child_points(club_id : Text, child_id : Text) : async { #Ok : Int32; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (not (await* canReadCurrentSubject(caller, club_id, #Child(child_id)))) return #Err("Forbidden");
    #Ok(findChildPoints(club_id, child_id))
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_user_points_all_clubs(user_id : Text) : async { #Ok : [(Text, Int32)]; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    auth(caller);
    #Ok(userClubPoints
      .filter(func(item) = item.user_id == user_id and canReadSubject(caller, item.club_id, #User(user_id)))
      .map(func(item) = (item.club_id, item.points)))
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_child_points_all_clubs(child_id : Text) : async { #Ok : [(Text, Int32)]; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    auth(caller);
    #Ok(childClubPoints
      .filter(func(item) = item.child_id == child_id and canReadSubject(caller, item.club_id, #Child(child_id)))
      .map(func(item) = (item.club_id, item.points)))
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_child_points_batch(club_id : Text, child_ids : [Text]) : async { #Ok : [(Text, Int32)]; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    auth(caller);
    let allowed = (await* eligibleChildren(caller, club_id, child_ids, null)) ?? return #Err("Could not verify child reward eligibility");
    #Ok(allowed.filter(func((_, eligible)) = eligible).map(func((id, _)) = (id, findChildPoints(club_id, id))))

    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_get_leaderboard(club_id : Text, subjectKind : { #User; #Child }, window : Text, top_n : Nat) : async { #Ok : [LeaderboardEntry]; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    let scope = (await* rewardAccess(caller, club_id, #User(caller.toText()), null)) ?? return #Err("Club membership unavailable");
    if (not scope.member and not isGovernor(caller)) return #Err("Forbidden");
    #Ok(leaderboard(club_id, subjectKind, window, top_n, if (subjectKind == #User) ?caller.toText() else null))

    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_list_points_history(club_id : Text, subject : ?Types.Subject, offset : Nat, limit : Nat) : async { #Ok : HistoryPage; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    let allowed = switch (subject) {
      case (?s) await* canReadCurrentSubject(caller, club_id, s);
      case null await* canReadCurrentClubLedger(caller, club_id);
    };
    if (not allowed) return #Err("Forbidden");
    let matches = pointsHistory.filter(func(item) =
      item.club_id == club_id and (
        switch (subject) {
          case null true;
          case (?(#User(uid))) item.user_id == ?uid;
          case (?(#Child(cid))) item.child_id == ?cid;
        }
      )
    );
    let sorted = matches.sort(func(a, b) = if (a.created_at_ms == b.created_at_ms) Text.compare(b.id, a.id) else Nat64.compare(b.created_at_ms, a.created_at_ms));
    let total = sorted.size();
    if (offset >= total) return #Ok({ items = []; total });
    let count = Nat.min(Nat.min(limit, 100), Nat.sub(total, offset));
    #Ok({ items = Array.tabulate<Types.PointsHistoryEntry>(count, func(i) = sorted[offset + i]); total })
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_list_rewards(club_id : Text, team_id : ?Text, active_only : Bool) : async { #Ok : [Types.ClubReward]; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    if (not isClubMember(caller, club_id)) return #Err("Forbidden");
    #Ok(clubRewards.filter(func(item) =
      item.club_id == club_id
        and (team_id == null or item.team_id == null or item.team_id == team_id)
        and (not active_only or item.is_active)
    ))
  
    } finally { removalReceiver.leave(caller) };
  };

  public shared ({ caller }) func read_account_list_redemptions(club_id : Text, subject : ?Types.Subject) : async { #Ok : [Types.RewardRedemption]; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    do { let removalReply = await admitAccount(caller); if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced after callback"); removalReply };
    switch (subject) {
      case null { if (not (await* canReadCurrentClubLedger(caller, club_id))) return #Err("Forbidden") };
      case (?s) { if (not (await* canReadCurrentSubject(caller, club_id, s))) return #Err("Forbidden") };
    };
    #Ok(redemptions.filter(func(item) =
      item.club_id == club_id and (
        switch (subject) {
          case null true;
          case (?(#User(uid))) item.user_id == ?uid;
          case (?(#Child(cid))) item.child_id == ?cid;
        }
      )
    ))
  
    } finally { removalReceiver.leave(caller) };
  };
  transient let _rewardNoticeTimer = Timer.recurringTimer<system>(#seconds(30), flushRewardNotices);
};
