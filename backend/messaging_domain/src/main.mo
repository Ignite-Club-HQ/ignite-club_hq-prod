import ProdRewardAuthorities "../../shared/ProdRewardAuthorities";
import RewardEvents "../../shared/RewardEvents";
import PrivateNameWriterWindow "../../shared/PrivateNameWriterWindow";
import PrivateNameWriterEndpoints "../../shared/PrivateNameWriterEndpoints";
import AccountAdmission "../../shared/AccountAdmission";
import AccountProtection "../../shared/AccountProtection";
import AccountProtectionEndpoints "../../shared/AccountProtectionEndpoints";
import OpeningConfiguration "../../shared/OpeningConfiguration";
import RemovalReceiver "../../shared/RemovalReceiver";
import Map "mo:core/Map";
import List "mo:core/List";
import MediaEvidence "../../shared/MediaEvidence";
import PrimMem "mo:⛔";
import Cycles "mo:core/Cycles";
import Array "mo:core/Array";
import Nat "mo:core/Nat";
import Nat16 "mo:core/Nat16";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Nat64 "mo:core/Nat64";
import Int "mo:core/Int";
import Principal "mo:core/Principal";
import Runtime "mo:core/Runtime";
import Time "mo:core/Time";
import Text "mo:core/Text";
import Iter "mo:core/Iter";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Error "mo:core/Error";
import Call "mo:ic/Call";
import IC "mo:ic/Types";
import IcWebSocketCdk "mo:ic-websocket-cdk";
import IcWebSocketCdkState "mo:ic-websocket-cdk/State";
import IcWebSocketCdkTypes "mo:ic-websocket-cdk/Types";
import Types "types";
import InboxLatestIndex "InboxLatestIndex";
import Timer "mo:core/Timer";
import PhotoReminderPolicy "photoReminderPolicy";
import DefaultChatPolicy "defaultChatPolicy";
import PrivateDirectNames "privateDirectNames";
import BroadcastReadPolicy "broadcastReadPolicy";
import PrivateProfileAudience "../../shared/PrivateProfileAudience";
import ConversationKind "conversationKind";
import VetKeysDmPolicy "VetKeysDmPolicy";
import VetKeysDmEnvelope "VetKeysDmEnvelope";
import VetKeysDmStore "VetKeysDmStore";
import VetKeysDmReactions "VetKeysDmReactions";
import RetiredDmState "RetiredDmState";
import DevDmAuthorities "../../shared/DevDmAuthorities";
import OpenCloudDmAuthorities "../../shared/OpenCloudDmAuthorities";
import DirectConversationDeletion "directConversationDeletion";
import DmAccountAudience "DmAccountAudience";
import DmAccountSchedule "DmAccountSchedule";
import ThreadVetKeys "../../shared/ThreadVetKeys";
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
  include AccountProtectionEndpoints(accountProtectionMode, accountAdmissionAuthority, Principal.fromActor(this));
  var removal_intents : Map.Map<Text, RemovalReceiver.Request>;
  var removal_subjects : Map.Map<Principal, Text>;
  var removal_active : Map.Map<Principal, Nat>;
  transient let removalReceiver = RemovalReceiver.Gate(AccountProtection.removalEnabled(accountProtectionMode), accountAdmissionAuthority, removal_intents, removal_subjects, removal_active);
  transient let accountAdmission = AccountAdmission.Gate(AccountProtection.admissionRequired(accountProtectionMode), accountAdmissionAuthority);
  var private_chat_devices : Map.Map<Principal, RetiredDmState.Account>;
  var private_chat_replacement_confirmations : Map.Map<Principal, RetiredDmState.Challenge>;
  var private_chat_archives : Map.Map<Text, RetiredDmState.Session>;
  var private_chat_ciphertext : Map.Map<Text, RetiredDmState.Session>;
  var private_chat_packages : Map.Map<Text, RetiredDmState.Offer>;
  var private_chat_spares : Map.Map<Principal, [RetiredDmState.Offer]>;
  var private_chat_claims : Map.Map<Text, Nat64>;
  var private_chat_backups : Map.Map<Principal, { ciphertext : Blob; updated_ms : Nat64 }>;
  var direct_conversation_deletions : [DirectConversationDeletion.Deletion];
  var vetkeys_dm_threads : Map.Map<Text, VetKeysDmStore.Thread>;
  var vetkeys_dm_audiences : Map.Map<Text, [Principal]>;
  var vetkeys_dm_reactions : Map.Map<Text, VetKeysDmReactions.Thread>;
  var dm_account_audiences : Map.Map<Text, DmAccountAudience.Thread>;
  var dm_account_jobs : DmAccountSchedule.Jobs;
  var dm_account_due : DmAccountSchedule.Due;
  var dm_legacy_retired : Bool;
  transient let prodDm = OpenCloudDmAuthorities.isProdMessaging(Principal.fromActor(this));
  transient let dmIdentity = if (prodDm) OpenCloudDmAuthorities.prodIdentity() else DevDmAuthorities.identity();
  transient let dmPiiAuthority = OpenCloudDmAuthorities.piiFor(Principal.fromActor(this));
  transient let dmConfigured = switch (dmPiiAuthority) {
    case (?authority) accountAdmissionEnabled and accountAdmissionAuthority == ?dmIdentity
      and (if (prodDm) Runtime.envVar<system>("IGNITE_DM_VETKEYS_PROD") == ?"1"
        else Runtime.envVar<system>("IGNITE_DM_VETKEYS_DEV") == ?"1")
      and Runtime.envVar<system>("IGNITE_DM_PII_AUTHORITY") == ?authority.toText();
    case null false;
  };
  // PROD uses the conversation-level vetKey and keeps the retired MLS state.
  transient let dmAccountEncryption = dmConfigured and not prodDm;
  transient let threadEncryptionEnabled = dmConfigured and (if (prodDm)
    Runtime.envVar<system>("IGNITE_CHAT_VETKEYS_PROD") == ?"1"
    else Runtime.envVar<system>("IGNITE_CHAT_VETKEYS_DEV") == ?"1");
  func nativeDmReady() : Bool = dmConfigured and (prodDm or dm_legacy_retired);
  func retainedProdDm(id : Text) : Bool = prodDm and (private_chat_ciphertext.containsKey(id) or
    Iter.any(private_chat_archives.values(), func row = row.conversation_id == id));
  var thread_encryption_audiences : Map.Map<Text, ThreadVetKeys.Audience>;
  var encrypted_broadcast_floor : Nat64;

  // Separate stop-the-world rehearsal only; never enabled by deploy scripts.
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
    [("club_domain", OpeningConfiguration.optional(clubDomainCanister)),
     ("notification_queue", OpeningConfiguration.optional(notificationQueueCanister)),
     ("competition_domain", OpeningConfiguration.optional(competitionDomainCanister))]
  };
  // Live memory reading for the admin health page (public, like cycles_balance).
  public query func memory_stats() : async { heap_bytes : Nat; memory_bytes : Nat; stable_bytes : Nat } {
    {
      heap_bytes = PrimMem.rts_heap_size();
      memory_bytes = PrimMem.rts_memory_size();
      stable_bytes = PrimMem.nat64ToNat(PrimMem.stableMemorySize()) * 65536;
    }
  };

  /// Public: aggregate record counts (shown in admin settings). Counts only —
  /// no record contents, so no PII is exposed.
  public query func usage_stats() : async { conversations : Nat; messages : Nat; scheduled_messages : Nat } {
    { conversations = conversations.size(); messages = messages.size(); scheduled_messages = scheduledMessages.size() };
  };

  var governor : Principal;
  var mediaEvidenceRevision : Nat;
  var transferFences : [Text];

  if (governor.equal(Principal.anonymous()) and not governorInit.equal(Principal.anonymous())) {
    governor := governorInit;
  };
  var roles : [Types.RoleGrant];
  var conversations : [Types.Conversation];
  // Persistent across upgrades and deletions; distinct from legacy numeric DM IDs.
  var nextDirectConversationId : Nat;
  var messages : [Types.Message];
  // Derived only. Upgrade/import never depends on a persisted preview index.
  transient var inboxLatestIndex : ?InboxLatestIndex.Index = null;
  var receipts : [Types.Receipt];
  var unread : [Types.Unread];
  var bulkAccessPrincipals : [Principal];
  var groupMetadata : [Types.GroupMetadata];
  var defaultClubChats : Map.Map<Text, Text>;
  var clubMemberships : [Types.ClubMembership];
  var competitionAdmins : [Types.CompetitionAdmin];
  var dmAttachmentsDisabled : [Principal];
  var groupRoles : [Types.GroupRole];
  var joinRequests : [Types.JoinRequest];
  var polls : [Types.Poll];
  var pollVotes : [Types.PollVote];
  var mutePreferences : [Types.MutePreference];
  var dmLinks : [Types.DmLink];
  var forwardRecords : [Types.ForwardRecord];
  var scheduledMessages : [Types.ScheduledMessage];
  var attachmentMetadata : [Types.AttachmentMetadata];
  var reactions : [Types.Reaction];
  var clubDmSettings : [Types.ClubDmSettings];
  var userMessagingSettings : [Types.UserMessagingSettings];
  // See Types.RecapConfig: api_key is visible to node providers hosting this
  // canister; only a scoped/limited key should ever be stored here.
  var recapConfig : ?Types.RecapConfig;
  var presence : [Types.PresencePing];
  var blockedUsers : [Types.BlockedUser];
  var typingPings : [Types.TypingPing];
  var pinnedMessages : [Types.PinnedMessage];
  var contentReports : [Types.ContentReport];
  var groupJoinPolicies : [{ conversation_id : Text; join_policy : Text; category : ?Text }];
  // Cooldown log for run_chat_photo_gallery_reminders (admin "run now").
  var chatPhotoReminderLog : [Types.ChatPhotoReminderLog];
  var chatPhotoReminderSettings : PhotoReminderPolicy.Settings;
  transient var photoReminderSweepRunning = false;
  // Governor-set notification_queue canister id for the chat notify fan-out
  // hook. Fail-closed while unset: messages send fine, no chat notifications
  // are enqueued. See docs/icp-chat-notify-fanout-spec.md.
  var notificationQueueCanister : ?Principal;
  // Governor-set club_domain canister id for the permanent-delete fan-out.
  // Fail-closed while unset: delete_club_data/delete_team_data reject every
  // caller until the deploy script wires this.
  var clubDomainCanister : ?Principal;
  // Governor-set competition_domain canister id for the competition-admin inbox,
  // where the member thread participants are derived from the competition's
  // admin-role list rather than browser-supplied input.
  var competitionDomainCanister : ?Principal;
  var privateAdminThreads : [{ conversation : Text; competition : Text; member : Principal }];
  var vaultDomainCanister : ?Principal;

  // Global broadcast conversation id. Mirrors the Supabase broadcast_messages
  // feed: one platform-wide stream that every signed-in member can read, with
  // posting restricted to platform admins. The frontend reads and posts by
  // this fixed id, like it does for team/club chats.
  transient let BROADCAST_CONVERSATION_ID = "broadcast";

  // Club-admin room id is derived from the club id, so the frontend can read
  // and send by an id it already knows.
  func clubAdminConversationId(club_id : Text) : Text { "club-admin-" # club_id };

  // Competition-admin room id is derived from the competition id and the
  // participant principal, mirroring the club-admin thread pattern.
  func competitionAdminConversationId(competition_id : Text) : Text { "competition-admin-" # competition_id };
  func competitionAdminThreadId(competition_id : Text, member : Principal) : Text {
    competitionAdminConversationId(competition_id) # "-" # Principal.toText(member)
  };

  // Typed view of the club_domain queries this canister needs. Fail-closed
  // while the club_domain canister id is unset (set_club_domain_canister).
  type ClubDomainRef = actor {
    read_pro_dm_entitlement : shared (Principal, Principal) -> async Bool;
    is_app_admin : shared query (Principal) -> async Bool;
    read_account_is_app_admin : shared (Principal) -> async Bool;
    list_club_admins : shared query (Text) -> async [Principal];
    is_user_on_any_team : shared query ([Text], Principal) -> async Bool;
  };

  type CompetitionDomainRef = actor {
    read_private_admin_thread_participants : shared (Principal, Text) -> async { #Ok : [Principal]; #Err : Text };
    list_competition_roles : shared (Text) -> async { #Ok : [{ user : Principal; role : Text; competition_id : Text; team_id : ?Text }]; #Err : Text };
    list_entries : shared query (Text) -> async { #Ok : [{ club_id : Text; competition_id : Text; division_id : ?Text; status : Text; team_id : Text }]; #Err : Text };
    is_competition_admin : shared query (Text) -> async Bool;
  };

  func clubDomainRef() : async ?ClubDomainRef {
    switch (clubDomainCanister) {
      case null { null };
      case (?cd) {
        let ref : ClubDomainRef = actor (Principal.toText(cd));
        ?ref
      };
    };
  };

  func competitionDomainRef() : async ?CompetitionDomainRef {
    switch (competitionDomainCanister) {
      case null { null };
      case (?cd) {
        let ref : CompetitionDomainRef = actor (Principal.toText(cd));
        ?ref
      };
    };
  };

  // ===================== On-chain LLM canister (chat recap) =====================
  // DFINITY's free, key-free LLM canister on mainnet. Inference runs on ICP
  // nodes — no HTTPS outcall, no API key. See
  // https://docs.internetcomputer.org/guides/backends/ai-inference/.
  // The wire shapes below mirror the `mo:llm` library's chat.mo exactly
  // (same variant tags / field names), so they interop with the real
  // canister without taking the mops dependency.
  transient let LLM_CANISTER_ID = "w36hm-eqaaa-aaaal-qr76a-cai";
  transient let LLM_MODEL = "llama3.1:8b";

  type LlmChatMessage = {
    #user : { content : Text };
    #system_ : { content : Text };
    #assistant : { content : ?Text; tool_calls : [LlmToolCall] };
    #tool : { content : Text; tool_call_id : Text };
  };
  type LlmToolCallArgument = { name : Text; value : Text };
  type LlmToolCall = { id : Text; function : { name : Text; arguments : [LlmToolCallArgument] } };
  type LlmRequest = { model : Text; messages : [LlmChatMessage]; tools : ?[{ #function : { name : Text; description : ?Text; parameters : ?{ type_ : Text; properties : ?[{ type_ : Text; name : Text; description : ?Text; enum_ : ?[Text] }]; required : ?[Text] } } }] };
  type LlmResponse = { message : { content : ?Text; tool_calls : [LlmToolCall] } };
  type LlmCanisterRef = actor { v1_chat : (LlmRequest) -> async LlmResponse };

  func llmCanister() : LlmCanisterRef { actor (LLM_CANISTER_ID) : LlmCanisterRef };

  // Per-caller recap rate limit (1 per 20s). Transient: abuse protection only,
  // resetting on upgrade is fine and avoids needing a migration for it.
  transient var lastRecapAtByCaller : [(Principal, Nat64)] = [];
  transient let RECAP_RATE_LIMIT_MS : Nat64 = 20_000;

  func checkAndMarkRecapRateLimit(caller : Principal) : Bool {
    let now = nowMs();
    switch (lastRecapAtByCaller.find(func((p, _) : (Principal, Nat64)) : Bool = p.equal(caller))) {
      case (?(_, last)) {
        if (now < last + RECAP_RATE_LIMIT_MS) return false;
        lastRecapAtByCaller := lastRecapAtByCaller.map<(Principal, Nat64), (Principal, Nat64)>(func(entry) = if (entry.0.equal(caller)) (entry.0, now) else entry);
      };
      case null {
        lastRecapAtByCaller := lastRecapAtByCaller.concat([(caller, now)]);
      };
    };
    true
  };

  // Shared recap instruction: concise bullet recap, action items, and open
  // questions — never invent facts not present in the transcript.
  transient let RECAP_SYSTEM_PROMPT = "You are summarising a club team group chat for a member who has been away. Read the transcript and reply ONLY with concise markdown bullet points covering: (1) a short recap of what happened, (2) any action items (who needs to do what), (3) any open questions. Use only information present in the transcript — never invent names, dates, or facts that are not there. If a section has nothing to report, omit it.";

  func runRecapCompletion(transcript : Text) : async { #Ok : Text; #Err : Text } {
    if (transcript == "") return #Err("No new messages to recap");
    let request : LlmRequest = {
      model = LLM_MODEL;
      messages = [
        #system_({ content = RECAP_SYSTEM_PROMPT }),
        #user({ content = transcript }),
      ];
      tools = null;
    };
    try {
      let response = await (with timeout = 300) llmCanister().v1_chat(request);
      switch (response.message.content) {
        case (?text) { if (text == "") #Err("Recap model returned an empty response") else #Ok(truncateText(text, 4000)) };
        case null { #Err("Recap model returned no content") };
      }
    } catch (e) {
      // Outcall-style failures (traps, cross-subnet timeouts) surface as
      // catchable errors — never trap the caller's request.
      #Err("Recap request failed: " # Error.message(e))
    }
  };

  // Platform -> minimum required version/build, set by the governor. Read by
  // the native force-update prompt (NativeAppUpdatePrompt parity with the
  // public-minimum-app-version edge function).
  var minimumAppVersions : [(Text, Text)];

  // Realtime poke channel (IC WebSocket). Session state only — transient by
  // design: a canister upgrade drops registrations and connected gateways /
  // clients simply reconnect. No message content ever crosses this channel,
  // only {conversation_id, sequence} pokes (see Types.WsAppMessage).
  transient let wsParams = IcWebSocketCdkTypes.WsInitParams(null, null);
  transient let wsState = IcWebSocketCdkState.IcWebSocketState(wsParams);
  transient let wsHandlers = IcWebSocketCdkTypes.WsHandlers(null, null, null);
  transient let ws = IcWebSocketCdk.IcWebSocket(wsState, wsParams, wsHandlers);
  ws.init<system>();

  public shared ({ caller }) func transfer_governorship(new_governor : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Only governor can transfer governorship");
    if (new_governor.equal(Principal.anonymous())) return #Err("New governor cannot be anonymous");
    governor := new_governor;
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func auth(caller : Principal) {
    if (caller.equal(Principal.anonymous())) Runtime.trap("Authenticated caller required");
  };

  func valid(value : Text) : Bool { value != "" and value.size() <= 128 };

  // Message bodies: same 4000-char cap as announcements (ids stay at 128).
  func validBody(value : Text) : Bool { value != "" and value.size() <= 4000 };

  func allocateDirectConversationId() : Text {
    loop {
      nextDirectConversationId += 1;
      let candidate = "dm-v2-" # Nat.toText(nextDirectConversationId);
      if (not conversations.any(func c = c.id == candidate) and not vetkeys_dm_audiences.containsKey(candidate)) return candidate;
    }
  };

  func nowMs() : Nat64 { Nat.toNat64(Int.abs(Time.now()) / 1_000_000) };

  func validAttachment(attachment : Types.Attachment) : Bool {
    valid(attachment.kind) and valid(attachment.ref_id) and
    (switch (attachment.url) { case null { true }; case (?url) { url.size() <= 2048 } })
  };


  // ---- Club transfer fence + snapshot (governor-only operator tooling) ----
  // Hard checks on the main write paths; the ingress inspect gate is advisory.
  // The transfer runner re-digests before cutover to catch anything else.
  func isFenced(club : Text) : Bool = transferFences.any(func(c) = c == club);
  func convFenced(id : Text) : Bool = transferFences.size() > 0 and conversations.any(func(c) = c.id == id and isFenced(c.club_id));
  func msgFenced(id : Text) : Bool = transferFences.size() > 0 and messages.any(func(m) = m.id == id and convFenced(m.conversation_id));
  func teamFenced(id : Text) : Bool = transferFences.size() > 0 and conversations.any(func(c) = c.team_id == ?id and isFenced(c.club_id));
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
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not isGovernor(caller)) return #Err("Governor required");
    mediaEvidenceRevision += 1;
    transferFences := transferFences.filter(func(c) = c != club);
    mediaEvidenceRevision += 1;
    if (fenced) transferFences := transferFences.concat([club]);
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  // Polls and their votes travel on the first page (with conversations);
  // later pages carry messages only. Optional so pre-poll pages decode null.
  type ChatPage = { conversations : [Types.Conversation]; messages : [Types.Message]; polls : ?[Types.Poll]; poll_votes : ?[Types.PollVote]; next : ?Nat };
  // Paged: conversations are returned on the first page; messages in order.
  public query ({ caller }) func export_club_snapshot_page(club : Text, offset : Nat, limit : Nat) : async { #Ok : Blob; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before export");
    let convs = conversations.filter(func(c) = c.club_id == club);
    let msgs = messages.filter(func(m) = convs.any(func(c) = c.id == m.conversation_id));
    let clubPolls = polls.filter(func(p) = convs.any(func(c) = c.id == p.conversation_id));
    let cap = Nat.min(limit, 500); let end = Nat.min(offset + cap, msgs.size());
    let page : ChatPage = { conversations = if (offset == 0) convs else []; messages = if (offset >= msgs.size()) [] else msgs.sliceToArray(offset, end);
      polls = if (offset == 0) ?clubPolls else null;
      poll_votes = if (offset == 0) ?pollVotes.filter(func(v) = clubPolls.any(func(p) = p.id == v.poll_id)) else null;
      next = if (end < msgs.size()) ?end else null };
    #Ok(to_candid (page))
  };
  public shared ({ caller }) func import_club_snapshot_page(club : Text, page_blob : Blob) : async { #Ok : Nat; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not isGovernor(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before import");
    let decoded : ?ChatPage = from_candid (page_blob);
    let page = switch (decoded) { case (?x) x; case null return #Err("Invalid snapshot page") };
    if (page.conversations.any(func(c) = c.club_id != club)) return #Err("Snapshot contains foreign records");
    if (page.conversations.any(func(c) = conversations.any(func(x) = x.id == c.id and x.club_id != club))) return #Err("Snapshot id collides with another club");
    if (page.conversations.any(func(c) = c.participants.any(func(p) = removalReceiver.denied(p))) or
        page.messages.any(func(m) = removalReceiver.denied(m.sender))) return #Err("Snapshot contains removed identities");
    let staged = conversations.filter(func(c) = not page.conversations.any(func(y) = y.id == c.id)).concat(page.conversations);
    let known = func(id : Text) : Bool = staged.any(func(c) = c.id == id and c.club_id == club);
    if (page.messages.any(func(m) = not known(m.conversation_id))) return #Err("Message for unknown conversation");
    let incomingPolls = page.polls ?? [];
    let incomingVotes = page.poll_votes ?? [];
    if (incomingPolls.any(func(p) = not known(p.conversation_id))) return #Err("Poll for unknown conversation");
    if (incomingPolls.any(func(p) = removalReceiver.denied(p.creator)) or incomingVotes.any(func(v) = removalReceiver.denied(v.user))) return #Err("Snapshot contains removed identities");
    // Votes are authoritative per poll on the same page: every vote must
    // reference a poll carried here, within its option range, one per voter.
    if (incomingVotes.any(func(v) = not incomingPolls.any(func(p) = p.id == v.poll_id and Nat32.toNat(v.option_index) < p.options.size()))) return #Err("Vote for unknown poll or option");
    var seenVotes : [Text] = [];
    for (v in incomingVotes.values()) {
      let key = v.poll_id # "/" # Principal.toText(v.user);
      if (seenVotes.any(func(k) = k == key)) return #Err("Duplicate poll vote");
      seenVotes := seenVotes.concat([key]);
    };
    if (incomingPolls.any(func(p) = polls.any(func(x) = x.id == p.id and not known(x.conversation_id)))) return #Err("Poll id collides with another club");
    mediaEvidenceRevision += 1;
    conversations := staged;
    // Idempotent per message id: re-importing a page never duplicates.
    mediaEvidenceRevision += 1;
    replaceMessages(messages.filter(func(m) = not page.messages.any(func(y) = y.id == m.id)).concat(page.messages));
    polls := polls.filter(func(p) = not incomingPolls.any(func(y) = y.id == p.id)).concat(incomingPolls);
    pollVotes := pollVotes.filter(func(v) = not incomingPolls.any(func(p) = p.id == v.poll_id)).concat(incomingVotes);
    #Ok(page.messages.size())
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func purge_club_snapshot(club : Text) : async { #Ok : Nat; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not isGovernor(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before purge");
    let convs = conversations.filter(func(c) = c.club_id == club);
    let before = messages.size();
    mediaEvidenceRevision += 1;
    replaceMessages(messages.filter(func(m) = not convs.any(func(c) = c.id == m.conversation_id)));
    mediaEvidenceRevision += 1;
    conversations := conversations.filter(func(c) = c.club_id != club);
    #Ok(before - messages.size())
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func isGovernor(caller : Principal) : Bool {
    not caller.equal(Principal.anonymous()) and governor.equal(caller)
  };

  func hasBulkAccess(caller : Principal) : Bool {
    not caller.equal(Principal.anonymous()) and bulkAccessPrincipals.any(func(p) = p.equal(caller))
  };
  public shared ({ caller }) func grant_role(principal : Principal, role : Text, club_id : ?Text, team_id : ?Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    if (principal.equal(Principal.anonymous()) or not validRoleAssignment(role, club_id, team_id)) return #Err("Invalid role assignment");
    if (not roles.any(func(grant) = grant.user.equal(principal) and grant.role == role and grant.club_id == club_id and grant.team_id == team_id)) {
      roles := roles.concat([{ user = principal; role; club_id; team_id }]);
    };
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };


  func hasRole(caller : Principal, role : Text, club_id : ?Text, team_id : ?Text) : Bool {
    roles.any(func(grant) {
      grant.user.equal(caller) and grant.role == role and grant.club_id == club_id and grant.team_id == team_id
    })
  };

  func validRoleAssignment(role : Text, club_id : ?Text, team_id : ?Text) : Bool {
    switch (role) {
      case ("app_admin") { club_id == null and team_id == null };
      case ("club_admin") { club_id != null and team_id == null };
      case ("team_admin") { club_id != null and team_id != null };
      case ("coach") { club_id != null and team_id != null };
      case (_) { false };
    }
  };

  func canModerateTeamMessage(caller : Principal, message : Types.Message) : Bool {
    for (conversation in conversations.values()) {
      if (conversation.id == message.conversation_id) {
        switch (conversation.team_id) {
          case null { return false };
          case (?team_id) {
            return hasRole(caller, "team_admin", ?conversation.club_id, ?team_id)
              or hasRole(caller, "coach", ?conversation.club_id, ?team_id)
              or hasRole(caller, "club_admin", ?conversation.club_id, null)
              or hasRole(caller, "app_admin", null, null);
          };
        };
      };
    };
    false
  };

  func findGroupMetadataIndex(conversation_id : Text) : ?Nat {
    var idx = 0;
    for (m in groupMetadata.values()) {
      if (m.conversation_id == conversation_id) { return ?idx };
      idx += 1;
    };
    null
  };

  func getGroupMetadataFor(conversation_id : Text) : ?Types.GroupMetadata {
    switch (findGroupMetadataIndex(conversation_id)) {
      case null { null };
      case (?i) { ?groupMetadata[i] };
    }
  };

  // Canonical club and team rooms have a conversation row but normally no
  // group metadata. Authenticated metadata readers still need the owning club
  // to resolve senders through the club's private profile service.
  func getGroupMetadataForRead(conversation_id : Text) : ?Types.GroupMetadata {
    switch (getGroupMetadataFor(conversation_id)) { case (?meta) return ?meta; case null {} };
    let ?room = conversations.find(func room = room.id == conversation_id) else return null;
    if (room.club_id == "dm" or room.id == BROADCAST_CONVERSATION_ID) return null;
    let kind = switch (room.team_id) {
      case (?team) { if (room.id != team) return null; "team" };
      case null { if (room.id != room.club_id) return null; "club" };
    };
    ?{
      conversation_id = room.id;
      club_id = ?room.club_id;
      team_id = room.team_id;
      kind;
      name = if (kind == "team") "Team chat" else "Club chat";
      members = room.participants;
      created_at_ms = 0;
      avatar = null;
      description = null;
      deleted = false;
      admin_only_posting = false;
      deleted_at_ms = null;
      deleted_by = null;
    }
  };

  func isCompetitionAdminFor(caller : Principal, conversation_id : Text) : Bool {
    isGovernor(caller) or hasRole(caller, "app_admin", null, null) or
    competitionAdmins.any(func(a) = a.conversation_id == conversation_id and a.user.equal(caller))
  };

  func sharesClub(a : Principal, b : Principal) : Bool {
    let clubsOfA = clubMemberships.filter(func(m) = m.user.equal(a));
    clubsOfA.any(func(ma) = clubMemberships.any(func(mb) = mb.user.equal(b) and mb.club_id == ma.club_id))
  };

  // True when a has blocked b or b has blocked a.
  func isBlockedPair(a : Principal, b : Principal) : Bool {
    blockedUsers.any(func(entry) =
      (entry.blocker.equal(a) and entry.blocked.equal(b)) or
      (entry.blocker.equal(b) and entry.blocked.equal(a))
    )
  };

  func inferConversationKind(conversation : Types.Conversation) : Text {
    let metadata_kind = switch (getGroupMetadataFor(conversation.id)) { case (?meta) ?meta.kind; case null null };
    ConversationKind.infer(conversation, metadata_kind, BROADCAST_CONVERSATION_ID)
  };

  func canAccessConversation(caller : Principal, conversation_id : Text) : Bool {
    // The platform broadcast feed is open-read for every signed-in member
    // (mirrors the Supabase broadcast_messages read policy); posting to it is
    // gated separately, in send_message.
    if (conversation_id == BROADCAST_CONVERSATION_ID and not caller.equal(Principal.anonymous())) return true;
    for (item in conversations.values()) {
      if (item.id == conversation_id) {
        return item.participants.any(func(p) = p.equal(caller));
      };
    };
    false
  };

  func replaceMessages(rows : [Types.Message]) {
    messages := rows;
    inboxLatestIndex := null;
  };

  func latestInboxIndex() : InboxLatestIndex.Index {
    switch (inboxLatestIndex) {
      case (?index) index;
      case null {
        let index = InboxLatestIndex.build(messages);
        inboxLatestIndex := ?index;
        index
      };
    }
  };

  func messageVisible(caller : Principal, message : Types.Message) : Bool {
    DirectConversationDeletion.messageVisible(direct_conversation_deletions, caller, message)
  };
  func dmCutoff(caller : Principal, id : Text) : ?Nat64 {
    DirectConversationDeletion.cutoff(direct_conversation_deletions, caller, id)
  };
  func encryptedMessageVisible(caller : Principal, id : Text, at : Nat64) : Bool {
    switch (dmCutoff(caller, id)) {
      case (?cutoff) at > cutoff;
      case null true;
    };
  };
  func conversationVisible(caller : Principal, conversation : Types.Conversation) : Bool {
    if (conversation.club_id == "dm" and retainedProdDm(conversation.id)) return false;
    switch (vetkeys_dm_threads.get(conversation.id)) {
      case (?thread) {
        switch (VetKeysDmStore.latest(thread)) {
          case (?latest) { if (encryptedMessageVisible(caller, conversation.id, latest.created_at_ms)) return true };
          case null {};
        };
      };
      case null {};
    };
    DirectConversationDeletion.conversationVisible(direct_conversation_deletions, caller, conversation, messages)
  };
  func latestVisibleSequence(caller : Principal, conversation_id : Text) : Nat64 {
    switch (vetkeys_dm_threads.get(conversation_id)) {
      case (?thread) {
        let ?latest = VetKeysDmStore.latest(thread) else return 0;
        return if (encryptedMessageVisible(caller, conversation_id, latest.created_at_ms)) latest.sequence else 0;
      };
      case null {};
    };
    var latest : Nat64 = 0;
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m) and m.sequence > latest) latest := m.sequence;
    };
    latest
  };
  func visiblePins(caller : Principal, conversation_id : Text) : [Types.PinnedMessage] {
    pinnedMessages.filter(func p = p.conversation_id == conversation_id and messages.any(func m = m.id == p.message_id and messageVisible(caller, m)))
  };

  func canReadTeamMessages(caller : Principal, conversation_id : Text) : Bool {
    if (caller.equal(Principal.anonymous())) return false;
    // Platform broadcast feed: readable by every signed-in member.
    if (conversation_id == BROADCAST_CONVERSATION_ID) return true;

    for (conversation in conversations.values()) {
      if (conversation.id == conversation_id) {
        if (encryptedSharedThread(conversation_id) and isGroupDeleted(conversation_id)) return false;
        if (conversation.participants.any(func(participant) = participant.equal(caller))) return true;
        if (encryptedSharedThread(conversation_id)) return false;
        switch (conversation.team_id) {
          case null { return false };
          case (_) {
            return hasRole(caller, "club_admin", ?conversation.club_id, null)
              or hasRole(caller, "app_admin", null, null);
          };
        };
      };
    };
    false
  };


  // Stored chat participants locate access; current club authority must also admit
  // the original human. Real DMs and competition audiences are separate scopes.
  func requiresClubMembership(c : Types.Conversation) : Bool {
    if (c.club_id == "dm" or c.id == BROADCAST_CONVERSATION_ID) return false;
    switch (getGroupMetadataFor(c.id)) {
      case (?m) { m.kind != "competition" and m.kind != "competition_admin" };
      case null { true };
    }
  };

  // These are the pinned OpenCloud messaging authorities. Legacy runtimes
  // keep their existing contract, and DMs and league/competition chats have
  // separate policies.
  func clubProRequired(c : Types.Conversation) : Bool {
    if (dmPiiAuthority == null or c.team_id != null or not requiresClubMembership(c)) return false;
    let kind = inferConversationKind(c);
    if (kind == "club_admin" or kind.startsWith(#text "mini_league:")) return false;
    if (kind == "club") return true;
    if (DefaultChatPolicy.keys().any(func(key) {
      defaultClubChats.get(DefaultChatPolicy.identity(c.club_id, key)) == ?c.id
    })) return true;
    joinPolicyOf(c.id).join_policy != "invite_only"
  };

  func requireClubChatPro(subject : Principal, club : Text) : async* () {
    if (dmPiiAuthority == null or isGovernor(subject)) return;
    auth(subject);
    let ?cd = clubDomainCanister else throw Error.reject("Club subscription authority unavailable");
    let authority : actor {
      get_media_allowance : shared query (Text, ?Text) -> async {
        #Ok : { limit_bytes : Nat; base_bytes : Nat; team_scoped : Bool; premium : Bool }; #Err : Text
      }
    } = actor(cd.toText());
    let result = try {
      await (with timeout = 10) authority.get_media_allowance(club, null)
    } catch (_) { throw Error.reject("Club subscription authority unavailable") };
    if (clubDomainCanister != ?cd or removalReceiver.denied(subject) or isFenced(club)) {
      throw Error.reject("Club chat authorization changed");
    };
    switch (result) {
      case (#Ok(ret)) { if (not ret.premium or ret.team_scoped) throw Error.reject("Club-wide chat requires Club Pro") };
      case (#Err(_)) { throw Error.reject("Club subscription authority unavailable") };
    };
  };

  func requireChatClubMember(subject : Principal, club : Text) : async* () {
    if (isGovernor(subject)) return;
    auth(subject);
    let configured = clubDomainCanister;
    let ?cd = configured else throw Error.reject("Club chat authority unavailable");
    let authority : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(cd.toText());
    let member = try {
      await (with timeout = 10) authority.read_has_club_membership(subject, club)
    } catch (_) { throw Error.reject("Club chat authority unavailable; nothing was changed") };
    if (removalReceiver.denied(subject) or configured != clubDomainCanister or isFenced(club)) throw Error.reject("Club chat authorization changed");
    if (not member) throw Error.reject("Club chat access forbidden");
  };

  // Several clubs: ask the club authority about every club at once, then
  // apply the same checks as requireChatClubMember. Sequential asks made the
  // first inbox load wait one round trip per club.
  func requireChatClubMembers(subject : Principal, clubs : [Text]) : async* () {
    if (clubs.size() <= 1) { for (c in clubs.values()) { await* requireChatClubMember(subject, c) }; return };
    if (isGovernor(subject)) return;
    auth(subject);
    let configured = clubDomainCanister;
    let ?cd = configured else throw Error.reject("Club chat authority unavailable");
    let authority : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(cd.toText());
    let pending = List.empty<async Bool>();
    for (c in clubs.values()) { List.add(pending, (with timeout = 10) authority.read_has_club_membership(subject, c)) };
    var forbidden = false;
    var unavailable = false;
    for (call in List.values(pending)) {
      let member = try { await call } catch (_) { unavailable := true; true };
      if (not member) forbidden := true;
    };
    if (unavailable) throw Error.reject("Club chat authority unavailable; nothing was changed");
    if (removalReceiver.denied(subject) or configured != clubDomainCanister) throw Error.reject("Club chat authorization changed");
    for (c in clubs.values()) { if (isFenced(c)) throw Error.reject("Club chat authorization changed") };
    if (forbidden) throw Error.reject("Club chat access forbidden");
  };

  // Club membership alone cannot authorize an old team conversation: a user
  // may legitimately belong to another team in the same club. Ask the current
  // club authority for this exact team's effective membership and owner.
  func requireChatTeamMember(subject : Principal, club : Text, team : Text) : async* () {
    let configured = clubDomainCanister;
    let cd = configured ?? throw Error.reject("Team chat authority unavailable");
    let authority : actor {
      read_account_read_competition_team_access : shared (Text, Principal) -> async {
        club_id : ?Text; is_member : Bool; can_manage : Bool
      }
    } = actor(cd.toText());
    let proof = try {
      await (with timeout = 10) authority.read_account_read_competition_team_access(team, subject)
    } catch (_) { throw Error.reject("Team chat authority unavailable; nothing was changed") };
    if (configured != clubDomainCanister or isFenced(club) or removalReceiver.denied(subject) or
        proof.club_id != ?club or not proof.is_member)
      throw Error.reject("Team chat membership revoked or team deleted");
  };

  func liveTeamCanManage(subject : Principal, club : Text, team : Text) : async* Bool {
    let configured = clubDomainCanister;
    let cd = configured ?? throw Error.reject("Team chat authority unavailable");
    let authority : actor {
      read_account_read_competition_team_access : shared (Text, Principal) -> async {
        club_id : ?Text; is_member : Bool; can_manage : Bool
      }
    } = actor(cd.toText());
    let proof = try {
      await (with timeout = 10) authority.read_account_read_competition_team_access(team, subject)
    } catch (_) { throw Error.reject("Team chat authority unavailable; nothing was changed") };
    if (configured != clubDomainCanister or isFenced(club) or removalReceiver.denied(subject)) throw Error.reject("Team chat authorization changed");
    proof.club_id == ?club and proof.can_manage
  };

  func canonicalManagedChat(c : Types.Conversation) : Bool {
    if (not requiresClubMembership(c) or c.id != (c.team_id ?? c.club_id)) return false;
    switch (getGroupMetadataFor(c.id)) {
      case null true;
      case (?m) { not m.deleted and m.club_id == ?c.club_id and m.team_id == c.team_id and
        m.kind == (if (c.team_id == null) "club" else "team") };
    }
  };

  func boundStaffKey(c : Types.Conversation) : ?Text {
    if (c.team_id != null or c.id == c.club_id) return null;
    let ?meta = getGroupMetadataFor(c.id) else return null;
    if (meta.deleted or meta.kind != "group" or meta.club_id != ?c.club_id or meta.team_id != null) return null;
    DefaultChatPolicy.keys().find(func key = defaultClubChats.get(DefaultChatPolicy.identity(c.club_id, key)) == ?c.id)
  };

  // Re-read the managed room after the authority call. Never use roster
  // membership to add somebody to an ordinary or invite-only group.
  func repairManagedChatMembers(subject : Principal, club : Text, team : ?Text, rooms : [Types.Conversation]) : async* () {
    let candidates = rooms.filter(func c = c.club_id == club and c.team_id == team and not c.participants.any(func p = p == subject) and
      (canonicalManagedChat(c) or boundStaffKey(c) != null));
    if (candidates.size() == 0 or subject.isAnonymous() or removalReceiver.denied(subject) or isFenced(club)) return;
    let ?configured = clubDomainCanister else return;
    let paid = candidates.any(clubProRequired);
    if (paid) {
      try { await* requireClubChatPro(subject, club) } catch (_) { return };
    };
    let authority : actor { read_managed_chat_membership : shared (Principal, Text, ?Text) -> async ?{ canonical : Bool; staff : [Text] } } = actor(configured.toText());
    let proof = try { await (with timeout = 6) authority.read_managed_chat_membership(subject, club, team) } catch (_) { return };
    let ?allowed = proof else return;
    if (clubDomainCanister != ?configured or removalReceiver.denied(subject) or isFenced(club)) return;
    for (room in candidates.values()) {
      switch (findConversationIndex(room.id)) {
        case null {};
        case (?index) {
          let fresh = conversations[index];
          if (fresh.club_id == club and fresh.team_id == team and not isGroupDeleted(fresh.id) and
              (paid or not clubProRequired(fresh)) and not fresh.participants.any(func p = p == subject)) {
            if (allowed.canonical and canonicalManagedChat(fresh) and fresh.participants.size() < GROUP_MEMBER_LIMIT) {
              let participants = fresh.participants.concat([subject]);
              conversations := Array.tabulate<Types.Conversation>(conversations.size(), func i =
                if (i == index) ({ fresh with participants }) else conversations[i]);
              groupMetadata := groupMetadata.map(func meta = if (meta.conversation_id == fresh.id)
                ({ meta with members = participants }) else meta);
              mediaEvidenceRevision += 1;
            } else {
              switch (boundStaffKey(fresh)) {
                case (?key) { if (allowed.staff.any(func k = k == key)) ignore addGroupMembersCore(fresh.id, [subject], ?club) };
                case null {};
              };
            };
          };
        };
      };
    }
  };

  func requireChatAccess(subject : Principal, conversation_id : Text) : async* () {
    if (removalReceiver.denied(subject)) throw Error.reject("Account removal fenced");
    let captured = conversations.find(func(c) = c.id == conversation_id);
    switch (captured) {
      case null {};
      case (?c) {
        if (requiresClubMembership(c)) {
          let paidScope = clubProRequired(c);
          if (paidScope) await* requireClubChatPro(subject, c.club_id);
          await* requireChatClubMember(subject, c.club_id);
          switch (c.team_id) {
            case (?team) { await* requireChatTeamMember(subject, c.club_id, team) };
            case null {};
          };
          await* repairManagedChatMembers(subject, c.club_id, c.team_id, [c]);
          let fresh = conversations.find(func(item) = item.id == conversation_id);
          switch (fresh) {
            case (?current) {
              if (current.club_id != c.club_id or current.team_id != c.team_id or
                  not requiresClubMembership(current) or clubProRequired(current) != paidScope)
                throw Error.reject("Conversation authorization changed");
            };
            case null { throw Error.reject("Conversation no longer exists") };
          };
        };
      };
    };
  };

  func encryptedSharedThread(id : Text) : Bool {
    thread_encryption_audiences.containsKey(id) or (threadEncryptionEnabled and (id == BROADCAST_CONVERSATION_ID or
      conversations.any(func c = c.id == id and inferConversationKind(c) != "direct")))
  };

  func sealedThreadBody(id : Text, body : Text) : Bool =
    thread_encryption_audiences.containsKey(id) and ThreadVetKeys.marked(body);

  func broadcastEpoch() : Nat64 = Nat64.max(encrypted_broadcast_floor, 1);

  // Cast only the exact roster supplied by messaging through the living club
  // authority. Existing participant lists alone can lag a membership removal.
  func threadEpoch(subject : Principal, id : Text, mustBeMember : Bool, allowRetry : Bool) : async* Nat64 {
    if (not threadEncryptionEnabled or not encryptedSharedThread(id) or subject.isAnonymous() or removalReceiver.denied(subject) or convFenced(id) or isGroupDeleted(id)) {
      throw Error.reject("Encrypted chat unavailable");
    };
    if (id == BROADCAST_CONVERSATION_ID) {
      let epoch = broadcastEpoch();
      if (not thread_encryption_audiences.containsKey(id)) thread_encryption_audiences.add(id, { epoch; members = [] });
      return epoch;
    };
    if (mustBeMember) {
      switch (conversations.find(func c = c.id == id)) {
        case (?thread) { await* repairManagedChatMembers(subject, thread.club_id, thread.team_id, [thread]) };
        case null {};
      };
    };
    if (removalReceiver.denied(subject) or convFenced(id) or isGroupDeleted(id)) throw Error.reject("Encrypted chat unavailable");
    let ?thread = conversations.find(func c = c.id == id) else throw Error.reject("Conversation not found");
    if (mustBeMember and not thread.participants.any(func p = p == subject)) throw Error.reject("Conversation access forbidden");
    let observed = thread_encryption_audiences.get(id);
    let configured = clubDomainCanister;
    let scoped = requiresClubMembership(thread);
    let owner = if (inferConversationKind(thread) == "club_admin" and thread.participants.size() > 0) ?thread.participants[0] else null;
    let members = if (scoped) {
      let ?club = configured else throw Error.reject("Club chat authority unavailable; nothing was changed");
      let authority : actor { read_thread_encryption_members : shared (Text, ?Text, ?Principal, [Principal]) -> async ?[Principal] } = actor(club.toText());
      let result = try {
        await (with timeout = 10) authority.read_thread_encryption_members(thread.club_id, thread.team_id, owner, thread.participants)
      } catch (_) { throw Error.reject("Club chat authority unavailable; nothing was changed") };
      let ?live = result else throw Error.reject("Club chat authorization changed");
      live
    } else if (inferConversationKind(thread) == "competition_admin" or inferConversationKind(thread) == "competition") {
      let ?competition = competitionDomainCanister else throw Error.reject("Competition chat authority unavailable");
      let authority : actor {
        read_thread_encryption_admins : shared (Text, Principal) -> async ?[Principal];
        read_thread_encryption_officials : shared (Text, Text) -> async ?[Principal];
      } = actor(competition.toText());
      let verified = if (inferConversationKind(thread) == "competition_admin") {
        let ?binding = privateAdminThreads.find(func t = t.conversation == id) else throw Error.reject("Competition admin thread binding missing");
        let ?admins = await (with timeout = 10) authority.read_thread_encryption_admins(binding.competition, binding.member)
          else throw Error.reject("Competition chat authorization changed");
        admins.concat([binding.member])
      } else {
        let ?officials = await (with timeout = 10) authority.read_thread_encryption_officials(id, thread.club_id)
          else throw Error.reject("Competition chat authorization changed");
        officials
      };
      if (competitionDomainCanister != ?competition) throw Error.reject("Competition chat authority changed");
      thread.participants.filter(func p = verified.any(func active = active == p))
    } else thread.participants;
    let ?fresh = conversations.find(func c = c.id == id) else throw Error.reject("Conversation no longer exists");
    if (configured != clubDomainCanister or fresh.club_id != thread.club_id or fresh.team_id != thread.team_id or
        fresh.participants != thread.participants or requiresClubMembership(fresh) != scoped or
        convFenced(id) or isGroupDeleted(id) or removalReceiver.denied(subject)) throw Error.reject("Conversation authorization changed");
    let unique = Map.empty<Principal, Bool>();
    for (p in members.values()) {
      if (not p.isAnonymous() and not removalReceiver.denied(p)) unique.add(p, true);
    };
    if (mustBeMember and not unique.containsKey(subject)) throw Error.reject("Conversation access forbidden");
    let roster = Array.fromIter(unique.keys());
    let current = thread_encryption_audiences.get(id);
    switch (current) {
      case (?state) { if (state.members == roster) return state.epoch };
      case null {};
    };
    if (current != observed) {
      if (allowRetry) return await* threadEpoch(subject, id, mustBeMember, false);
      throw Error.reject("Chat encryption audience changed; nothing was changed");
    };
    switch (current) {
      case (?state) {
        let epoch = state.epoch + 1;
        thread_encryption_audiences.add(id, { epoch; members = roster });
        epoch
      };
      case null {
        thread_encryption_audiences.add(id, { epoch = (1 : Nat64); members = roster });
        1
      };
    }
  };

  public shared ({ caller }) func read_thread_encryption_epoch(id : Text) : async { #Ok : Nat64; #Err : Text } {
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      #Ok(await* threadEpoch(caller, id, true, true))
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func authorize_thread_vetkey(subject : Principal, id : Text, epoch : Nat64) : async Bool {
    if (dmPiiAuthority != ?caller or epoch == 0 or not removalReceiver.enter(subject)) return false;
    try {
      await admitAccount(subject);
      epoch <= (await* threadEpoch(subject, id, true, true))
    } catch (_) { false } finally { removalReceiver.leave(subject) }
  };

  public shared ({ caller }) func get_thread_message_for_edit(id : Text) : async { #Ok : Types.Message; #Err : Text } {
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let ?message = messages.find(func m = m.id == id and m.sender == caller) else return #Err("Message author required");
      ignore await* threadEpoch(caller, message.conversation_id, true, true);
      let ?current = messages.find(func m = m.id == id and m.sender == caller) else return #Err("Message no longer exists");
      #Ok(current)
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_thread_reaction_scope(message : Text)
    : async { #Ok : { conversation : Text; epoch : Nat64 }; #Err : Text } {
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let ?row = messages.find(func m = m.id == message and messageVisible(caller, m)) else return #Err("Message not found");
      let epoch = await* threadEpoch(caller, row.conversation_id, true, true);
      if (not messages.any(func m = m.id == message and m.conversation_id == row.conversation_id)) return #Err("Message moved");
      #Ok({ conversation = row.conversation_id; epoch })
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  func requireAnnouncementAuthor(author : Principal, club : Text) : async* () {
    if (not threadEncryptionEnabled or not valid(club)) throw Error.reject("Encrypted announcements unavailable");
    await admitAccount(author);
    await* requireChatClubMember(author, club);
    if (isFenced(club) or (not isGovernor(author) and not hasRole(author, "club_admin", ?club, null) and not hasRole(author, "app_admin", null, null))) {
      throw Error.reject("Club admin required");
    };
  };

  public shared ({ caller }) func plan_encrypted_announcement(club : Text, teams : [Text], includeClub : Bool)
    : async { #Ok : [(Text, Nat64)]; #Err : Text } {
    if (teams.size() > 100 or not removalReceiver.enter(caller)) return #Err("Invalid announcement");
    try {
      await* requireAnnouncementAuthor(caller, club);
      let rows = List.empty<(Text, Nat64)>();
      let targets = if (includeClub) [club].concat(teams) else teams;
      for (id in targets.values()) {
        switch (conversations.find(func c = c.id == id and c.club_id == club and (c.team_id == ?id or (id == club and c.team_id == null)))) {
          case (?_) { List.add(rows, (id, await* threadEpoch(caller, id, false, true))) };
          case null {};
        }
      };
      #Ok(List.toArray(rows))
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func deliver_encrypted_announcement(club : Text, id : Text, key : Text, body : Text)
    : async { #Ok : Types.Message; #Err : Text } {
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(k)) k; case (#Err(e)) return #Err(e) };
    try {
      if (not valid(key) or not removalReceiver.enter(caller)) return #Err("Invalid announcement");
      try {
        await* requireAnnouncementAuthor(caller, club);
        let ?epoch = ThreadVetKeys.epoch(body) else return #Err("Encrypted chat ciphertext required");
        let ?prior = conversations.find(func c = c.id == id and c.club_id == club and (c.team_id == ?id or (id == club and c.team_id == null)))
          else return #Err("Announcement destination unavailable");
        if (epoch != (await* threadEpoch(caller, id, false, true))) return #Err("Chat encryption audience changed; nothing was changed");
        let ?i = findConversationIndex(id) else return #Err("Announcement destination unavailable");
        let current = conversations[i];
        if (current.club_id != prior.club_id or current.team_id != prior.team_id or isFenced(club) or removalReceiver.denied(caller) or
            (not isGovernor(caller) and not hasRole(caller, "club_admin", ?club, null) and not hasRole(caller, "app_admin", null, null)))
          return #Err("Announcement authorization changed");
        switch (messages.find(func m = m.conversation_id == id and m.idempotency_key == key)) {
          case (?old) { if (old.sender != caller) return #Err("Message key is already in use"); return #Ok(old) };
          case null {};
        };
        let saved = postMessage(i, caller, body, key, null, null);
        ignore fanOutChatNotify(saved);
        ignore fanOutWsPokeForMessage(saved);
        #Ok(saved)
      } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  func requireMessageChatAccess(subject : Principal, message_id : Text) : async* () {
    switch (messages.find(func(m) = m.id == message_id)) {
      case (?m) { await* requireChatAccess(subject, m.conversation_id) };
      case null {};
    };
  };

  func requirePollChatAccess(subject : Principal, poll_id : Text) : async* () {
    switch (polls.find(func(p) = p.id == poll_id)) {
      case (?p) { await* requireChatAccess(subject, p.conversation_id) };
      case null {};
    };
  };

  func conversationLatestSequence(conversation_id : Text) : Nat64 {
    for (item in conversations.values()) {
      if (item.id == conversation_id) {
        if (item.next_sequence == 0) return 0 else return item.next_sequence - 1;
      };
    };
    0
  };

  func unreadFor(user : Principal, conversation_id : Text) : Types.Unread {
    var stored : Types.Unread = { conversation_id; user; count = 0; last_read_sequence = 0 };
    for (item in unread.values()) {
      if (item.user.equal(user) and item.conversation_id == conversation_id) {
        stored := item;
      };
    };
    switch (vetkeys_dm_threads.get(conversation_id)) {
      case (?thread) {
        let count : Nat64 = if (dmPair(user, conversation_id) == null) 0
          else VetKeysDmStore.unread(thread, user, stored.last_read_sequence, dmCutoff(user, conversation_id));
        { stored with count }
      };
      case null stored;
    };
  };

  public shared ({ caller }) func create_conversation(club_id : Text, team_id : ?Text, participants : [Principal]) : async { #Ok : Types.Conversation; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (dmPiiAuthority != null and club_id == "dm") return #Err("Use get_or_create_dm");
    if (club_id != "dm") { await* requireChatClubMember(caller, club_id) };
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not valid(club_id) or participants.size() == 0) return #Err("Invalid conversation participants");
    if (not participants.any(func(p) = p.equal(caller))) return #Err("Invalid conversation participants");
    if (participants.any(func(p) = p.equal(Principal.anonymous()))) return #Err("Invalid conversation participants");
    let conversation : Types.Conversation = {
      id = "chat-" # club_id # "-" # Nat.toText(conversations.size() + 1);
      club_id;
      team_id;
      participants;
      next_sequence = 1;
    };
    mediaEvidenceRevision += 1;
    conversations := conversations.concat([conversation]);
    #Ok(conversation)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Find-or-create the canonical club/team chat conversation. The id is
  // deterministic — team id for team chats, club id for the club chat — so
  // the frontend can poll and send by the id it already knows. Only the
  // governor or the configured club_domain canister may provision these:
  // club_domain verifies membership against its authoritative role store
  // before fanning out, so an end user can never self-join a chat here.
  // Existing conversations merge any missing participants (new members).
  public shared ({ caller }) func ensure_conversation(club_id : Text, team_id : ?Text, participants : [Principal]) : async { #Ok : Types.Conversation; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (dmPiiAuthority != null and club_id == "dm") return #Err("Use get_or_create_dm");
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not isGovernor(caller)) {
      switch (clubDomainCanister) {
        case (?cd) { if (not caller.equal(cd)) return #Err("Club domain only") };
        case null { return #Err("Club domain not configured") };
      };
    };
    if (not valid(club_id) or participants.size() == 0) return #Err("Invalid conversation participants");
    if (participants.any(func(p) = p.equal(Principal.anonymous()))) return #Err("Invalid conversation participants");
    let conversationId = switch (team_id) {
      case (?t) { if (not valid(t)) return #Err("Invalid conversation participants"); t };
      case null { club_id };
    };
    switch (findConversationIndex(conversationId)) {
      case (?i) {
        let conv = conversations[i];
        // A reused canonical ID must keep its stored scope; never merge
        // participants into a conversation belonging to another club/team.
        if (conv.club_id != club_id or conv.team_id != team_id) return #Err("Conversation scope mismatch");
        var merged = conv.participants;
        for (p in participants.values()) {
          if (not merged.any(func(existing) = existing.equal(p))) {
            merged := merged.concat([p]);
          };
        };
        let updated : Types.Conversation = { conv with participants = merged };
        mediaEvidenceRevision += 1;
        conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(pos) = if (pos == i) { updated } else { conversations[pos] });
        #Ok(updated)
      };
      case null {
        let conversation : Types.Conversation = { id = conversationId; club_id; team_id; participants; next_sequence = 1 };
        mediaEvidenceRevision += 1;
        conversations := conversations.concat([conversation]);
        #Ok(conversation)
      };
    }
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Platform broadcast feed & club-admin rooms =====================

  // Find-or-create the global broadcast conversation. Any signed-in member may
  // call it: it provisions nothing privileged and grants no membership — reads
  // are open to every authenticated caller (canAccessConversation), and posting
  // is gated in send_message against club_domain's app_admin grant.
  public shared ({ caller }) func ensure_broadcast_conversation() : async { #Ok : Types.Conversation; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    switch (findConversationIndex(BROADCAST_CONVERSATION_ID)) {
      case (?i) { #Ok(conversations[i]) };
      case null {
        let conversation : Types.Conversation = {
          id = BROADCAST_CONVERSATION_ID;
          club_id = "broadcast";
          team_id = null;
          participants = [];
          next_sequence = 1;
        };
        mediaEvidenceRevision += 1;
        conversations := conversations.concat([conversation]);
        let meta : Types.GroupMetadata = {
          conversation_id = BROADCAST_CONVERSATION_ID;
          name = "Broadcast";
          kind = "broadcast";
          club_id = null;
          team_id = null;
          members = [];
          created_at_ms = nowMs();
          avatar = null;
          description = null;
          deleted = false;
          // Posting is enforced against club_domain's app_admin grant in
          // send_message, not through this canister's own group-admin store.
          admin_only_posting = false;
          deleted_at_ms = null;
          deleted_by = null;
        };
        groupMetadata := groupMetadata.concat([meta]);
        #Ok(conversation)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Club-admin threads =====================
  // Mirrors Supabase club_admin_conversations: one thread per club member,
  // answered by that club's admins. The thread id is derived from the club and
  // the member, so both sides address it without a lookup, and membership is
  // re-read from club_domain on every open: a newly promoted admin joins the
  // thread, a removed admin leaves it.

  func clubAdminThreadId(club_id : Text, member : Principal) : Text {
    clubAdminConversationId(club_id) # "-" # Principal.toText(member)
  };

  // Find-or-create (and re-sync) one member's thread with their club's admins.
  // The caller must be that member or one of the club's admins, so nobody can
  // open a thread they belong to.
  public shared ({ caller }) func ensure_club_admin_thread(club_id : Text, member : Principal) : async { #Ok : Types.Conversation; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatClubMember(caller, club_id);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not valid(club_id)) return #Err("Invalid club");
    let clubDomain = await clubDomainRef();
    switch (clubDomain) {
      case null { return #Err("club_domain canister not configured") };
      case (?cd) {
        let configured = clubDomainCanister;
        let admins = await cd.list_club_admins(club_id);
        await admitAccount(caller);
        if (configured != clubDomainCanister or isFenced(club_id)) throw Error.reject("Club authorization changed");
        let isMember = caller.equal(member);
        let isAdmin = admins.any(func(p) = p.equal(caller));
        if (not isMember and not isAdmin and not isGovernor(caller)) return #Err("Not permitted");
        // The member is always participants[0] — the admin inbox reads the
        // thread owner from there, so keep that order stable.
        let participants = Array.tabulate<Principal>(admins.size() + 1, func(i) { if (i == 0) { member } else { admins[i - 1] } });
        let conversationId = clubAdminThreadId(club_id, member);
        switch (findConversationIndex(conversationId)) {
          case (?i) {
            let updated : Types.Conversation = { conversations[i] with participants };
            mediaEvidenceRevision += 1;
            conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(pos) = if (pos == i) { updated } else { conversations[pos] });
            #Ok(updated)
          };
          case null {
            let conversation : Types.Conversation = {
              id = conversationId;
              club_id;
              team_id = null;
              participants;
              next_sequence = 1;
            };
            mediaEvidenceRevision += 1;
            conversations := conversations.concat([conversation]);
            let meta : Types.GroupMetadata = {
              conversation_id = conversationId;
              name = "Club admins";
              kind = "club_admin";
              club_id = ?club_id;
              team_id = null;
              members = participants;
              created_at_ms = nowMs();
              avatar = null;
              description = null;
              deleted = false;
              admin_only_posting = false;
              deleted_at_ms = null;
              deleted_by = null;
            };
            groupMetadata := groupMetadata.concat([meta]);
            #Ok(conversation)
          };
        };
      };
    };
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Club admins see inbox threads for their club. Other current members can
  // discover only their own existing thread, without creating one on read.
  public shared ({ caller }) func list_club_admin_threads(club_id : Text) : async [{ id : Text; member : Principal }] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not valid(club_id) or caller.isAnonymous() or not removalReceiver.enter(caller)) return [];
    try {
      await admitAccount(caller);
      let configured = clubDomainCanister;
      let ?cd = await clubDomainRef() else return [];
      let admins = await (with timeout = 10) cd.list_club_admins(club_id);
      await* requireChatClubMember(caller, club_id);
      if (configured != clubDomainCanister or isFenced(club_id) or removalReceiver.denied(caller))
        throw Error.reject("Club authorization changed");

      let canListClub = isGovernor(caller) or admins.any(func p = p == caller);
      let ownId = clubAdminThreadId(club_id, caller);
      let results = List.empty<{ id : Text; member : Principal }>();
      for (c in conversations.values()) {
        if ((canListClub or c.id == ownId) and c.club_id == club_id and c.team_id == null and c.participants.size() > 0) {
          let owner = c.participants[0];
          if ((canListClub or owner == caller) and c.id == clubAdminThreadId(club_id, owner) and not isGroupDeleted(c.id)) {
            List.add(results, { id = c.id; member = owner });
          };
        };
      };
      List.toArray(results)
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // A competition member's inbox to the competition admins. Only the member
  // themselves, the current admin set for the competition, or the governor can
  // create/list these threads; the admin set is re-read from competition_domain
  // on every open so role changes take effect without browser-supplied lists.
  public shared ({ caller }) func ensure_competition_admin_thread(competition_id : Text, member : Principal) : async { #Ok : Types.Conversation; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not valid(competition_id) or member.equal(Principal.anonymous())) return #Err("Invalid competition");
    if (not caller.equal(member)) return #Err("Only the thread member can open their conversation");
    let competitionDomain = await competitionDomainRef();
    switch (competitionDomain) {
      case null { return #Err("competition_domain canister not configured") };
      case (?cd) {
        let rehearsal = Runtime.envVar<system>("IGNITE_PRIVATE_PROFILE_READS_REHEARSAL") == ?"1";
        let verifiedAdmins = if (rehearsal) switch (await cd.read_private_admin_thread_participants(caller, competition_id)) { case (#Ok(r)) r; case (#Err(e)) return #Err(e) } else [];
        let roles = if (rehearsal) [] else switch (await cd.list_competition_roles(competition_id)) { case (#Ok(r)) r; case (#Err(e)) return #Err(e) };
        let adminPrincipals = roles
          .filter(func(grant) = grant.role == "competition_admin" or grant.role == "admin" or grant.role == "owner")
          .map(func(grant) = grant.user).concat(verifiedAdmins);
        let isAdmin = adminPrincipals.any(func(p) = p.equal(caller));
        var isMember = rehearsal or roles.any(func(grant) = grant.user.equal(caller));
        if (not isMember and not isAdmin and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) {
          let clubDomain = await clubDomainRef();
          let club = switch (clubDomain) {
            case null { return #Err("club_domain canister not configured") };
            case (?value) value;
          };
          let entries = switch (await cd.list_entries(competition_id)) {
            case (#Err(message)) { return #Err(message) };
            case (#Ok(value)) value;
          };
          if (entries.size() > 500) return #Err("Competition has too many entries to verify membership");
          let teamIds = entries
            .filter(func(entry) = entry.status == "accepted" or entry.status == "registered")
            .map(func(entry) = entry.team_id);
          isMember := try {
            await club.is_user_on_any_team(teamIds, caller)
          } catch (_) {
            false
          };
        };
        if (not isMember and not isAdmin and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Competition membership required");
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
        var participants : [Principal] = [member];
        for (p in adminPrincipals.values()) {
          if (not participants.any(func(exist) = exist.equal(p))) {
            participants := participants.concat([p]);
          };
        };
        let conversationId = competitionAdminThreadId(competition_id, member);
        // Authoritative mapping is created only by the existing admitted
        // thread-opening operation, never parsed from a browser chat ID.
        switch (privateAdminThreads.find(func t = t.conversation == conversationId)) {
          case (?t) { if (t.competition != competition_id or t.member != member) return #Err("Admin thread binding mismatch") };
          case null { privateAdminThreads := privateAdminThreads.concat([{ conversation = conversationId; competition = competition_id; member }]) };
        };
        switch (findConversationIndex(conversationId)) {
          case (?i) {
            let updated : Types.Conversation = { conversations[i] with participants };
            mediaEvidenceRevision += 1;
            conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(pos) = if (pos == i) { updated } else { conversations[pos] });
            #Ok(updated)
          };
          case null {
            let conversation : Types.Conversation = {
              id = conversationId;
              club_id = "competition-" # competition_id;
              team_id = null;
              participants;
              next_sequence = 1;
            };
            mediaEvidenceRevision += 1;
            conversations := conversations.concat([conversation]);
            let meta : Types.GroupMetadata = {
              conversation_id = conversationId;
              name = "Competition admins";
              kind = "competition_admin";
              club_id = null;
              team_id = null;
              members = participants;
              created_at_ms = nowMs();
              avatar = null;
              description = null;
              deleted = false;
              admin_only_posting = false;
              deleted_at_ms = null;
              deleted_by = null;
            };
            groupMetadata := groupMetadata.concat([meta]);
            #Ok(conversation)
          };
        };
      };
    };
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_competition_admin_threads(competition_id : Text) : async [{ id : Text; member : Principal }] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    await admitAccount(caller);
    auth(caller);
    if (not valid(competition_id)) return [];
    let competitionDomain = await competitionDomainRef();
    switch (competitionDomain) {
      case null { [] };
      case (?cd) {
        let rehearsal = Runtime.envVar<system>("IGNITE_PRIVATE_PROFILE_READS_REHEARSAL") == ?"1";
        let verifiedAdmins = if (rehearsal) switch (await cd.read_private_admin_thread_participants(caller, competition_id)) { case (#Ok(r)) r; case (#Err(_)) return [] } else [];
        let roles = if (rehearsal) [] else switch (await cd.list_competition_roles(competition_id)) { case (#Ok(r)) r; case (#Err(_)) return [] };
        let adminPrincipals = roles
          .filter(func(grant) = grant.role == "competition_admin" or grant.role == "admin" or grant.role == "owner")
          .map(func(grant) = grant.user).concat(verifiedAdmins);
        if (not adminPrincipals.any(func(p) = p.equal(caller)) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return [];
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
        let prefix = competitionAdminConversationId(competition_id) # "-";
        var out : [{ id : Text; member : Principal }] = [];
        for (c in conversations.values()) {
          if (Text.startsWith(c.id, #text prefix) and c.participants.size() > 0) {
            out := out.concat([{ id = c.id; member = c.participants[0] }]);
          };
        };
        out
      };
    };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func findConversationIndex(conversation_id : Text) : ?Nat {
    var idx = 0;
    for (c in conversations.values()) {
      if (c.id == conversation_id) { return ?idx };
      idx += 1;
    };
    null
  };

  func postMessage(convIndex : Nat, sender : Principal, body : Text, idempotency_key : Text, attachment : ?Types.Attachment, reply_to_id : ?Text) : Types.Message {
    if (removalReceiver.denied(sender)) Runtime.trap("Account removal fenced");
    let conv = conversations[convIndex];
    // Enforce the DEV cutover at the common persistence boundary as well as sendAs.
    // Other callers (including scheduled or forwarded messages) must not bypass it.
    if (dmPiiAuthority != null and conv.club_id == "dm" and conv.team_id == null) Runtime.trap("DM requires vetKeys ciphertext; plaintext was not stored");
    let seq = conv.next_sequence;
    let msg : Types.Message = {
      conversation_id = conv.id;
      id = "msg-" # conv.id # "-" # Nat64.toText(seq);
      sender;
      body;
      sequence = seq;
      idempotency_key;
      edited_at_ms = null;
      attachment;
      created_at_ms = nowMs();
      reply_to_id;
    };
    let updated_conv : Types.Conversation = { conv with next_sequence = seq + 1 };
    mediaEvidenceRevision += 1;
    conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(position) {
      if (position == convIndex) updated_conv else conversations[position]
    });
    mediaEvidenceRevision += 1;
    messages := messages.concat([msg]);
    switch (inboxLatestIndex) {
      case (?index) InboxLatestIndex.remember(index, messages.size() - 1, msg);
      case null {};
    };
    for (participant in conv.participants.values()) {
      if (not participant.equal(sender)) {
        let current_u = unreadFor(participant, conv.id);
        let updated_u : Types.Unread = { current_u with count = current_u.count + 1 };
        unread := unread.filter(func(u) = not (u.user.equal(participant) and u.conversation_id == conv.id));
        unread := unread.concat([updated_u]);
      };
    };
    msg
  };

  // ===================== Chat notification fan-out =====================
  // After a message is persisted, expand the recipient set canister-side
  // (conversation/group membership minus sender, minus blocked pairs) and
  // push it to notification_queue together with the mute list — the browser
  // has no legitimate access to other members' mute state, so the expansion
  // must happen here. Fire-and-forget: the send response never waits on the
  // notify leg and a failure is swallowed; notification_queue dedupes by
  // message_id, so a retry or duplicate hook call is safe.

  public shared ({ caller }) func set_notification_queue_canister(id : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    if (id.equal(Principal.anonymous())) return #Err("Invalid canister id");
    notificationQueueCanister := ?id;
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ---- club_domain permanent-delete fan-out ----
  public shared ({ caller }) func set_club_domain_canister(id : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    if (id.equal(Principal.anonymous())) return #Err("Invalid canister id");
    clubDomainCanister := ?id;
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func set_competition_domain_canister(id : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    if (id.equal(Principal.anonymous())) return #Err("Invalid canister id");
    competitionDomainCanister := ?id;
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Removes every conversation in scope plus all conversation-keyed state
  // (messages, receipts, polls, attachments, reactions, pins, joins, mutes,
  // scheduled sends, forwards, group roles/metadata). `club` additionally
  // clears club-keyed state (memberships, DM settings). Returns the number
  // of conversations removed. Per-user state (blocks, presence, personal
  // settings) and global config are deliberately kept.
  func purgeConversations(isDoomed : (Types.Conversation) -> Bool, club : ?Text) : Nat32 {
    let doomedIds = conversations.filter(isDoomed).map(func(c) = c.id);
    func inDoomed(conversationId : Text) : Bool { doomedIds.any(func(d) = d == conversationId) };
    func inClub(value : Text) : Bool { switch (club) { case (?c) { value == c }; case null { false } } };
    let doomedMessageIds = messages.filter(func(m) = inDoomed(m.conversation_id)).map(func(m) = m.id);
    func isDoomedMessage(messageId : Text) : Bool { doomedMessageIds.any(func(d) = d == messageId) };
    let doomedPollIds = polls.filter(func(p) = inDoomed(p.conversation_id)).map(func(p) = p.id);
    func isDoomedPoll(pollId : Text) : Bool { doomedPollIds.any(func(d) = d == pollId) };
    for (id in doomedIds.values()) {
      vetkeys_dm_threads.remove(id);
      vetkeys_dm_reactions.remove(id);
      purgeDmAudiences(id);
      purgeDmSchedules(id);
    };
    for ((key, notice) in pendingChatNotices.entries().toArray().values()) {
      if (inDoomed(notice.conversation)) ignore pendingChatNotices.remove(key);
    };
    mediaEvidenceRevision += 1;
    conversations := conversations.filter(func(c) = not inDoomed(c.id));
    direct_conversation_deletions := direct_conversation_deletions.filter(func(d) = not inDoomed(d.conversation_id));
    privateAdminThreads := privateAdminThreads.filter(func t = not inDoomed(t.conversation));
    mediaEvidenceRevision += 1;
    replaceMessages(messages.filter(func(m) = not inDoomed(m.conversation_id)));
    receipts := receipts.filter(func(r) = not inDoomed(r.conversation_id));
    unread := unread.filter(func(u) = not inDoomed(u.conversation_id));
    groupMetadata := groupMetadata.filter(func(g) = not inDoomed(g.conversation_id) and (switch (g.club_id) { case (?c) { not inClub(c) }; case null { true } }));
    clubMemberships := clubMemberships.filter(func(m) = not inClub(m.club_id));
    competitionAdmins := competitionAdmins.filter(func(a) = not inDoomed(a.conversation_id));
    groupRoles := groupRoles.filter(func(r) = not inDoomed(r.conversation_id));
    joinRequests := joinRequests.filter(func(r) = not inDoomed(r.conversation_id));
    polls := polls.filter(func(p) = not inDoomed(p.conversation_id));
    pollVotes := pollVotes.filter(func(v) = not isDoomedPoll(v.poll_id));
    mutePreferences := mutePreferences.filter(func(m) = not inDoomed(m.conversation_id));
    dmLinks := dmLinks.filter(func(l) = not inDoomed(l.conversation_id));
    forwardRecords := forwardRecords.filter(func(f) = not inDoomed(f.to_conversation_id) and not inDoomed(f.from_conversation_id));
    mediaEvidenceRevision += 1;
    scheduledMessages := scheduledMessages.filter(func(s) = not inDoomed(s.conversation_id));
    mediaEvidenceRevision += 1;
    attachmentMetadata := attachmentMetadata.filter(func(a) = not inDoomed(a.conversation_id));
    reactions := reactions.filter(func(r) = not isDoomedMessage(r.message_id));
    clubDmSettings := clubDmSettings.filter(func(s) = not inClub(s.club_id));
    typingPings := typingPings.filter(func(t) = not inDoomed(t.conversation_id));
    pinnedMessages := pinnedMessages.filter(func(p) = not inDoomed(p.conversation_id));
    Nat.toNat32(doomedIds.size())
  };

  // Called by club_domain when a club is permanently deleted (manually or
  // by the 30-day auto-purge). Only the configured club_domain canister may
  // call; fail-closed while unset.
  public shared ({ caller }) func delete_club_data(club_id : Text) : async { #Ok : Nat32; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    switch (clubDomainCanister) {
      case null { return #Err("club_domain canister not configured") };
      case (?c) { if (not c.equal(caller)) return #Err("club_domain only") };
    };
    #Ok(purgeConversations(func(c) = c.club_id == club_id, ?club_id))
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Called by club_domain when a single team is permanently deleted.
  public shared ({ caller }) func delete_team_data(team_id : Text) : async { #Ok : Nat32; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    switch (clubDomainCanister) {
      case null { return #Err("club_domain canister not configured") };
      case (?c) { if (not c.equal(caller)) return #Err("club_domain only") };
    };
    #Ok(purgeConversations(func(c) = c.team_id == ?team_id, null))
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Chat photo gallery reminder sweep =====================
  // On-chain counterpart of the Supabase chat-photo-gallery-reminders edge
  // function / AdminChatPhotoRemindersPage "Run now" button. Scans team chat
  // messages with an image/photo attachment whose age falls in
  // [window_end_hours, window_start_hours] ago, skips an (team, author) pair
  // still inside its cooldown, and nudges the uploader through
  // notification_queue.fan_out. App-admin gated (governor or club_domain's
  // app_admin grant), matching this canister's existing admin pattern (see
  // isGovernor / clubDomainRef / is_app_admin above).
  func isPhotoAttachment(attachment : ?Types.Attachment) : Bool {
    switch (attachment) {
      case (?a) { a.kind == "image" or a.kind == "photo" };
      case null { false };
    }
  };

  func lastRemindedMs(team_id : Text, author : Principal) : ?Nat64 {
    for (entry in chatPhotoReminderLog.values()) {
      if (entry.team_id == team_id and entry.author.equal(author)) { return ?entry.last_reminded_ms };
    };
    null
  };

  func recordReminded(team_id : Text, author : Principal, now_ms : Nat64) {
    var found = false;
    chatPhotoReminderLog := chatPhotoReminderLog.map(func(entry : Types.ChatPhotoReminderLog) : Types.ChatPhotoReminderLog {
      if (entry.team_id == team_id and entry.author.equal(author)) { found := true; { entry with last_reminded_ms = now_ms } } else { entry }
    });
    if (not found) {
      chatPhotoReminderLog := chatPhotoReminderLog.concat([{ team_id; author; last_reminded_ms = now_ms }]);
    };
  };

  public shared ({ caller }) func run_chat_photo_gallery_reminders(
    now_ms : Nat64,
    window_start_hours : Nat32,
    window_end_hours : Nat32,
    cooldown_days : Nat32,
  ) : async Types.ChatPhotoReminderResult {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller)) {
      let clubDomain = await clubDomainRef();
      switch (clubDomain) {
        case null { return #Err("club_domain canister not configured") };
        case (?cd) { if (not (if (accountAdmissionEnabled) await cd.read_account_is_app_admin(caller) else await cd.is_app_admin(caller))) { return #Err("App admin required") } };
      };
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    let settings : PhotoReminderPolicy.Settings = { enabled = true; window_start_hours; window_end_hours; cooldown_days };
    if (not PhotoReminderPolicy.valid(settings)) return #Err("Invalid reminder window or cooldown");
    // Browser clocks cannot advance the persistent cooldown or manufacture eligibility.
    ignore now_ms;
    await sweepChatPhotoReminders(nowMs(), settings)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func set_chat_photo_reminder_settings(settings : PhotoReminderPolicy.Settings) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller)) {
      switch (await clubDomainRef()) {
        case null { return #Err("club_domain canister not configured") };
        case (?cd) {
          let allowed = try { if (accountAdmissionEnabled) await cd.read_account_is_app_admin(caller) else await cd.is_app_admin(caller) } catch (_) { false };
          if (not allowed) return #Err("App admin required");
        };
      };
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    if (not PhotoReminderPolicy.valid(settings)) return #Err("Invalid reminder window or cooldown");
    chatPhotoReminderSettings := settings;
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func get_chat_photo_reminder_settings() : async { #Ok : PhotoReminderPolicy.Settings; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller)) {
      switch (await clubDomainRef()) {
        case null { return #Err("club_domain canister not configured") };
        case (?cd) {
          let allowed = try { if (accountAdmissionEnabled) await cd.read_account_is_app_admin(caller) else await cd.is_app_admin(caller) } catch (_) { false };
          if (not allowed) return #Err("App admin required");
        };
      };
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    #Ok(chatPhotoReminderSettings)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func sweepChatPhotoReminders(now_ms : Nat64, settings : PhotoReminderPolicy.Settings) : async Types.ChatPhotoReminderResult {
    if (photoReminderSweepRunning) return #Err("Reminder sweep already running");
    if (not settings.enabled) return #Ok({ scanned = 0; posted = 0; skipped = 0 });
    photoReminderSweepRunning := true;
    try {
    let window_start_hours = settings.window_start_hours;
    let window_end_hours = settings.window_end_hours;
    let cooldown_days = settings.cooldown_days;
    let startDeltaMs = Nat64.fromNat(Nat32.toNat(window_start_hours)) * 3_600_000;
    let endDeltaMs = Nat64.fromNat(Nat32.toNat(window_end_hours)) * 3_600_000;
    let newestEligibleMs : Nat64 = if (now_ms > startDeltaMs) { now_ms - startDeltaMs } else { 0 };
    let oldestEligibleMs : Nat64 = if (now_ms > endDeltaMs) { now_ms - endDeltaMs } else { 0 };
    let cooldownMs = Nat64.fromNat(Nat32.toNat(cooldown_days)) * 86_400_000;
    var scanned : Nat32 = 0;
    var posted : Nat32 = 0;
    var skipped : Nat32 = 0;
    let queueRef : ?(actor { fan_out : shared ([Text], Text, Text, Text, Text, ?Text) -> async { #Ok : Nat16; #Err : Text } }) = switch (notificationQueueCanister) {
      case (?nq) { ?(actor (Principal.toText(nq))) };
      case null { null };
    };
    for (msg in messages.values()) {
      if (isPhotoAttachment(msg.attachment) and msg.created_at_ms >= oldestEligibleMs and msg.created_at_ms <= newestEligibleMs and removalReceiver.enter(msg.sender)) {
        try {
        var teamId : ?Text = null;
        var clubId : ?Text = null;
        for (c in conversations.values()) {
          if (c.id == msg.conversation_id) { teamId := c.team_id; clubId := ?c.club_id };
        };
        switch (teamId) {
          case null {}; // only team chats are in scope
          case (?team) {
            scanned += 1;
            let onCooldown = switch (lastRemindedMs(team, msg.sender)) {
              case (?last) { now_ms < last + cooldownMs };
              case null { false };
            };
            if (onCooldown) {
              skipped += 1;
            } else {
              switch (queueRef, clubId) {
                case (?queue, ?club) {
                  try {
                    let result = await queue.fan_out(
                      [Principal.toText(msg.sender)],
                      club,
                      "media_chat_photo_reminder",
                      "You shared a photo in team chat — add it to the team gallery so everyone can see it.",
                      "chat-photo-reminder-" # msg.id,
                      ?team,
                    );
                    switch (result) {
                      case (#Ok(count)) {
                        posted += Nat32.fromNat(Nat16.toNat(count));
                        if (count > 0 and not removalReceiver.denied(msg.sender)) recordReminded(team, msg.sender, now_ms) else skipped += 1;
                      };
                      case (#Err(_)) { skipped += 1 };
                    };
                  } catch (_) { skipped += 1 };
                };
                case (_, _) { skipped += 1 };
              };
            };
          };
        };
        } finally { removalReceiver.leave(msg.sender) };
      };
    };
    #Ok({ scanned; posted; skipped });
    } finally { photoReminderSweepRunning := false };
  };

  transient let _photoReminderTimer = Timer.recurringTimer<system>(#seconds(3600), func() : async () {
    if (chatPhotoReminderSettings.enabled and Runtime.envVar<system>("IGNITE_PRIVATE_NAME_WRITER_REHEARSAL") != ?"1") {
      ignore await sweepChatPhotoReminders(nowMs(), chatPhotoReminderSettings);
    };
  });

  func chatNotifyPreview(body : Text, attachment : ?Types.Attachment) : Text {
    if (body == "") {
      switch (attachment) {
        case (?a) { if (a.kind == "image" or a.kind == "photo") { "Photo" } else { "File" } };
        case null { "" };
      }
    } else {
      var preview = "";
      var count = 0;
      label chars for (c in body.chars()) {
        if (count >= 140) { break chars };
        preview := preview # Char.toText(c);
        count += 1;
      };
      preview
    }
  };

  // "@[Name](id)" -> "@Name", collecting at most 20 mentioned ids.
  func chatMentions(body : Text) : (Text, [Text]) {
    let cs = Iter.toArray(body.chars());
    var out = ""; var ids : [Text] = []; var i = 0;
    while (i < cs.size()) {
      if (cs[i] == '@' and i + 1 < cs.size() and cs[i + 1] == '[') {
        var j = i + 2; var name = "";
        while (j < cs.size() and cs[j] != ']') { name #= Char.toText(cs[j]); j += 1 };
        if (j + 1 < cs.size() and cs[j + 1] == '(') {
          var k = j + 2; var id = "";
          while (k < cs.size() and cs[k] != ')') { id #= Char.toText(cs[k]); k += 1 };
          if (k < cs.size()) {
            out #= "@" # name;
            if (ids.size() < 20 and id != "" and not ids.any(func(x : Text) : Bool = x == id)) ids := ids.concat([id]);
            i := k + 1;
          } else { out #= Char.toText(cs[i]); i += 1 };
        } else { out #= Char.toText(cs[i]); i += 1 };
      } else { out #= Char.toText(cs[i]); i += 1 };
    };
    (out, ids)
  };

  func fanOutChatNotify(msg : Types.Message) : async () {
    await fanOutChatNotifyWithMentions(msg, [], []);
  };

  func chatAudience(conversation : Types.Conversation) : [Principal] {
    switch (getGroupMetadataFor(conversation.id)) {
      case (?meta) { if (meta.members.size() > 0) meta.members else conversation.participants };
      case null conversation.participants;
    }
  };

  type PendingChatNotice = {
    conversation : Text; sender : Principal; recipients : [Principal]; body : Text;
    binding : Text; sealed : [NativeChatPreview.Sealed]; dmMessage : ?Text;
    created : Nat64; nextAttempt : Nat64;
  };
  let pendingChatNotices : Map.Map<Text, PendingChatNotice>;

  func removeChatNoticeParticipants(removed : Principal -> Bool) {
    for ((key, notice) in pendingChatNotices.entries().toArray().values()) {
      let recipients = notice.recipients.filter(func p = not removed(p));
      if (removed(notice.sender) or recipients.size() == 0) {
        ignore pendingChatNotices.remove(key);
      } else if (recipients.size() != notice.recipients.size()) {
        let sealed = notice.sealed.filter(func row = recipients.any(func p = p.toText() == row.recipient));
        pendingChatNotices.add(key, { notice with recipients; sealed });
      };
    };
    for ((key, preview) in dmScheduledPreviews.entries().toArray().values()) {
      if (removed(preview.author) or removed(preview.peer)) ignore dmScheduledPreviews.remove(key);
    };
  };

  func queueChatNotice(key : Text, conversation : Text, sender : Principal, recipients : [Principal],
    body : Text, binding : Text, sealed : [NativeChatPreview.Sealed], dmMessage : ?Text) : async* () {
    if (recipients.size() == 0 or pendingChatNotices.size() >= 2048 or pendingChatNotices.get(key) != null) return;
    let created = nowMs();
    pendingChatNotices.add(key, { conversation; sender; recipients; body; binding; sealed; dmMessage; created; nextAttempt = created });
    ignore deliverChatNotice(key);
  };

  func deliverChatNotice(key : Text) : async () {
    let ?notice = pendingChatNotices.get(key) else return;
    let now = nowMs();
    if (notice.nextAttempt > now) return;
    if (now >= notice.created + 1_800_000 or removalReceiver.denied(notice.sender)) {
      ignore pendingChatNotices.remove(key);
      return;
    };
    let pending = { notice with nextAttempt = now + 30_000; sealed = if (now >= notice.created + 300_000) [] else notice.sealed };
    pendingChatNotices.add(key, pending);
    let ?queueId = notificationQueueCanister else return;
    if (convFenced(notice.conversation) or not removalReceiver.enter(notice.sender)) return;
    try {
      let conversation = switch (pending.dmMessage) {
        case (?_) dmPair(pending.sender, pending.conversation);
        case null conversations.find(func c = c.id == pending.conversation and canAccessConversation(pending.sender, c.id));
      };
      let ?room = conversation else { ignore pendingChatNotices.remove(key); return };
      let audience = chatAudience(room);
      let recipients = pending.recipients.filter(func recipient = audience.any(func member = member == recipient) and
        not isBlockedPair(pending.sender, recipient) and not removalReceiver.denied(recipient) and
        not mutePreferences.any(func m = m.user == recipient and m.conversation_id == room.id and m.muted) and
        (switch (pending.dmMessage) {
          case (?messageId) switch (vetkeys_dm_threads.get(room.id)) {
            case (?thread) switch (VetKeysDmStore.byId(thread, messageId)) {
              case (?message) encryptedMessageVisible(recipient, room.id, message.created_at_ms);
              case null false;
            };
            case null false;
          };
          case null true;
        }));
      if (recipients.size() == 0) { ignore pendingChatNotices.remove(key); return };
      let queue : actor {
        record_chat_notify_batch : shared (Text, Text, Text, Text, [Text], [Text]) -> async { #Ok : Nat16; #Err : Text };
        record_chat_notify_batch_with_previews : shared (Text, Text, Text, Text, [Text], [Text], Text, [NativeChatPreview.Sealed]) -> async { #Ok : Nat16; #Err : Text };
      } = actor(queueId.toText());
      let users = recipients.map(Principal.toText);
      let reply = if (pending.sealed.size() == 0) {
        await (with timeout = 12) queue.record_chat_notify_batch(key, room.id, pending.sender.toText(), pending.body, users, [])
      } else {
        await (with timeout = 12) queue.record_chat_notify_batch_with_previews(key, room.id, pending.sender.toText(), pending.body, users, [], pending.binding, pending.sealed)
      };
      switch (reply) {
        case (#Ok(_)) { if (notificationQueueCanister == ?queueId and pendingChatNotices.get(key) == ?pending) ignore pendingChatNotices.remove(key) };
        case (#Err(_)) {};
      };
    } catch (_) {} finally { removalReceiver.leave(notice.sender) };
  };

  public shared ({ caller }) func plan_native_chat_preview(conversation_id : Text) : async [NativeChatPreview.Target] {
    if (caller == Principal.anonymous() or not valid(conversation_id) or not removalReceiver.enter(caller)) return [];
    try {
      let queueId = notificationQueueCanister ?? return [];
      let conversation = conversations.find(func row = row.id == conversation_id) ?? return [];
      let direct = inferConversationKind(conversation) == "direct";
      if (direct) ignore await* authorizeVetKeysDm(caller, conversation_id) else {
        await admitAccount(caller);
        await* requireChatAccess(caller, conversation_id);
      };
      if (removalReceiver.denied(caller) or convFenced(conversation_id) or not canAccessConversation(caller, conversation_id) or
        not conversations.any(func row = row == conversation)) return [];
      let members = chatAudience(conversation);
      let users = List.empty<Text>();
      for (member in members.values()) {
        if (users.size() == 500) break;
        if (member != caller and not isBlockedPair(caller, member) and
          not mutePreferences.any(func m = m.user == member and m.conversation_id == conversation_id and m.muted)) {
          users.add(member.toText());
        };
      };
      if (users.size() == 0) return [];
      let queue : actor { list_native_chat_preview_targets : shared ([Text]) -> async [NativeChatPreview.Target] } = actor(queueId.toText());
      let targets = await (with timeout = 3) queue.list_native_chat_preview_targets(users.toArray());
      if (removalReceiver.denied(caller) or notificationQueueCanister != ?queueId or convFenced(conversation_id) or
        not canAccessConversation(caller, conversation_id) or not conversations.any(func row = row == conversation) or
        chatAudience(conversation) != members) return [];
      targets.filter(func target = users.any(func user = user == target.recipient))
    } catch (_) { [] } finally { removalReceiver.leave(caller) }
  };

  func fanOutChatNotifyWithMentions(msg : Types.Message, encryptedMentions : [Principal], previews : [NativeChatPreview.Sealed]) : async () {
    let ?conversation = conversations.find(func c = c.id == msg.conversation_id) else return;
    // Snapshot the original eligible audience. Retries can narrow this list,
    // so someone who joins later does not receive a past notification.
    let recipients = chatAudience(conversation).values().filter(func p =
      p != msg.sender and not isBlockedPair(msg.sender, p) and
      not mutePreferences.any(func m = m.user == p and m.conversation_id == conversation.id and m.muted)
    ).take(500).toArray();
    let chatName = switch (getGroupMetadataFor(conversation.id)) { case (?meta) meta.name; case null "" };
    let replyAuthor = switch (msg.reply_to_id) {
      case (?id) switch (messages.find(func row = row.id == id and row.conversation_id == conversation.id)) {
        case (?row) row.sender.toText();
        case null "";
      };
      case null "";
    };
    let (cleanBody, mentioned) = if (sealedThreadBody(msg.conversation_id, msg.body)) {
      ("New message", encryptedMentions.map(Principal.toText))
    } else chatMentions(msg.body);
    let body = chatName # "\u{1F}" # chatNotifyPreview(cleanBody, msg.attachment) # "\u{1F}" #
      replyAuthor # "\u{1F}" # Text.join(mentioned.vals(), ",");
    await* queueChatNotice(msg.id, conversation.id, msg.sender, recipients, body, msg.idempotency_key, previews, null);
  };

  // Source identity includes the reactor, so retrying a write or toggling
  // the same target repeatedly cannot generate repeated alerts.
  func notifyMessageReaction(conversation : Text, message : Text, jump : Text, author : Principal, reactor : Principal) : async () {
    if (author == reactor or isBlockedPair(author, reactor) or not removalReceiver.enter(reactor)) return;
    try {
      let queueId = notificationQueueCanister ?? return;
      if (convFenced(conversation)) return;
      let queue : actor { record_chat_notify_batch : shared (Text, Text, Text, Text, [Text], [Text]) -> async { #Ok : Nat16; #Err : Text } } = actor(queueId.toText());
      let muted = mutePreferences.any(func row = row.user == author and row.conversation_id == conversation and row.muted);
      let key = "message-reaction-" # conversation # "-" # message # "-" # reactor.toText();
      ignore await queue.record_chat_notify_batch(key, conversation, reactor.toText(),
        "\u{1F}Reacted to your message\u{1F}\u{1F}\u{1F}" # jump,
        [author.toText()], if (muted) [author.toText()] else []);
    } catch (_) {} finally { removalReceiver.leave(reactor) };
  };

  // Realtime poke fan-out: hands each chat member (including the sender —
  // their other devices need it too) a tiny {conversation_id, sequence} poke
  // via the WS channel. Never carries message content; clients refetch
  // through the normal certified query path. Fire-and-forget and fully
  // fail-open: with no gateway connected every send is a no-op and chat
  // works exactly as before (adaptive polling).
  func fanOutWsPoke(conversation_id : Text, sequence : Nat64) : async () {
    var conv : ?Types.Conversation = null;
    for (c in conversations.values()) { if (c.id == conversation_id) { conv := ?c } };
    switch (conv) {
      case null {};
      case (?conversation) {
        let members = switch (getGroupMetadataFor(conversation.id)) {
          case (?meta) { if (meta.members.size() > 0) { meta.members } else { conversation.participants } };
          case null { conversation.participants };
        };
        let bytes = to_candid (#chat_poke({ conversation_id; sequence }) : Types.WsAppMessage);
        var sent = 0;
        label send for (p in members.values()) {
          // Same 500-recipient cap as the notification fan-out.
          if (sent >= 500) { break send };
          sent += 1;
          try { ignore await ws.send(p, bytes) } catch (_) {};
        };
      };
    };
  };

  func fanOutWsPokeForMessage(msg : Types.Message) : async () {
    if (not removalReceiver.enter(msg.sender)) return;
    try { await fanOutWsPoke(msg.conversation_id, msg.sequence) }
    finally { removalReceiver.leave(msg.sender) };
  };

  // Reactions mutate `reactions` without bumping the conversation sequence,
  // so they poke with the current sequence as the version marker.
  func fanOutWsReactionPoke(message_id : Text) : async () {
    for (m in messages.values()) {
      if (m.id == message_id) {
        await fanOutWsPoke(m.conversation_id, m.sequence);
        return;
      };
    };
  };

  public shared ({ caller }) func send_message(conversation_id : Text, body : Text, idempotency_key : Text, attachment : ?Types.Attachment, reply_to_id : ?Text) : async { #Ok : Types.Message; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    // Admission and chat access are checked once, inside sendAs (shared with
    // scheduled delivery). Repeating them here doubled the sequential
    // cross-service checks per message, so rapid sends hit check timeouts.
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (conversations.find(func(c) = c.id == conversation_id)) { case (?c) { if (isFenced(c.club_id)) return #Err("Club is temporarily locked for a transfer"); }; case null {} };
    await* sendAs(caller, conversation_id, body, idempotency_key, attachment, reply_to_id, [], [])
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func send_thread_message(conversation : Text, body : Text, key : Text, attachment : ?Types.Attachment, reply : ?Text, mentions : [Principal]) : async { #Ok : Types.Message; #Err : Text } {
    await* sendThreadMessage(caller, conversation, body, key, attachment, reply, mentions, [])
  };

  public shared ({ caller }) func send_thread_message_with_previews(conversation : Text, body : Text, key : Text, attachment : ?Types.Attachment, reply : ?Text, mentions : [Principal], native_previews : [NativeChatPreview.Sealed]) : async { #Ok : Types.Message; #Err : Text } {
    await* sendThreadMessage(caller, conversation, body, key, attachment, reply, mentions, native_previews)
  };

  func sendThreadMessage(caller : Principal, conversation : Text, body : Text, key : Text, attachment : ?Types.Attachment, reply : ?Text, mentions : [Principal], previews : [NativeChatPreview.Sealed]) : async* { #Ok : Types.Message; #Err : Text } {
    if (not threadEncryptionEnabled or not encryptedSharedThread(conversation) or ThreadVetKeys.epoch(body) == null or mentions.size() > 20)
      return #Err("Encrypted chat ciphertext required");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(k)) k; case (#Err(e)) return #Err(e) };
    try {
      await* sendAs(caller, conversation, body, key, attachment, reply, mentions, previews)
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Scheduled-message delivery: notification_queue's timer posts a due
  // scheduled message as its author. Only the configured notification_queue
  // canister may call this; the author still goes through every send_message
  // check (membership, blocks, admin-only posting, broadcast admin), so a
  // scheduled message can never post where its author could not post live.
  public shared ({ caller }) func deliver_scheduled_message(sender : Principal, conversation_id : Text, body : Text, idempotency_key : Text, attachment : ?Types.Attachment, reply_to_id : ?Text,
    notice : ?{ mentions : [Principal]; sealed : [NativeChatPreview.Sealed] }) : async { #Ok : Types.Message; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    let trusted = switch (notificationQueueCanister) { case (?nq) { nq.equal(caller) }; case null { false } };
    if (not trusted) return #Err("Only notification_queue may deliver scheduled messages");
    if (sender.equal(Principal.anonymous())) return #Err("Invalid sender");
    let metadata = notice ?? ({ mentions = []; sealed = [] });
    let mentions = metadata.mentions.values().take(20).toArray();
    await* sendAs(sender, conversation_id, body, idempotency_key, attachment, reply_to_id, mentions, metadata.sealed)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  transient let engagementPoints = switch (ProdRewardAuthorities.pointsFor(Principal.fromActor(this).toText(), #Messaging)) {
    case (?id) ?id; case null Runtime.envVar<system>("IGNITE_REWARDS_POINTS_CANISTER");
  };
  transient var chatEngagementDay : Nat64 = 0;
  transient var chatEngagementScopes = Map.empty<(Text, Principal), Bool>();

  func recordChatEngagement(conversation : Types.Conversation, message : Types.Message) : async () {
    let points = engagementPoints ?? return;
    switch (inferConversationKind(conversation)) {
      case ("club" or "team" or "group") {};
      case (_) return;
    };
    let day = message.created_at_ms / 86_400_000;
    if (day != chatEngagementDay) {
      chatEngagementDay := day;
      chatEngagementScopes := Map.empty<(Text, Principal), Bool>();
    };
    let scope = (conversation.id, message.sender);
    let compareScope = func(a : (Text, Principal), b : (Text, Principal)) : { #less; #equal; #greater } {
      switch (Text.compare(a.0, b.0)) { case (#equal) Principal.compare(a.1, b.1); case (order) order }
    };
    if (Map.get(chatEngagementScopes, compareScope, scope) != null) return;
    let tracked = Map.size(chatEngagementScopes) < 20_000;
    if (tracked) Map.add(chatEngagementScopes, compareScope, scope, true);
    let service : actor { record_engagement : shared (Text, Principal, RewardEvents.Engagement, Text, Text, Nat64) -> async { #Ok; #Err : Text } } = actor(points);
    let result = try {
      await (with timeout = 10) service.record_engagement(conversation.club_id, message.sender, #Chat, conversation.id, message.id, message.created_at_ms)
    } catch (_) { #Err("Engagement service unavailable") };
    if (tracked and chatEngagementDay == day and result != #Ok) Map.remove(chatEngagementScopes, compareScope, scope);
  };

  func sendAs(caller : Principal, conversation_id : Text, body : Text, idempotency_key : Text, attachment : ?Types.Attachment, reply_to_id : ?Text, mentions : [Principal], previews : [NativeChatPreview.Sealed]) : async* { #Ok : Types.Message; #Err : Text } {
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    await* requireChatAccess(caller, conversation_id);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    switch (conversations.find(func c = c.id == conversation_id and inferConversationKind(c) == "direct")) {
      case (?conversation) {
        if (dmPiiAuthority != null) return #Err("DM requires vetKeys ciphertext; plaintext was not stored");
        switch (await* directWriteDenial(caller, conversation)) {
          case (?reason) return #Err(reason);
          case null {};
        };
      };
      case null {};
    };
    // The broadcast conversation is open-read, so the check above passes for
    // every signed-in member; only platform admins (club_domain's app_admin
    // grant) may post to it.
    if (conversation_id == BROADCAST_CONVERSATION_ID and not isGovernor(caller)) {
      let clubDomain = await clubDomainRef();
      switch (clubDomain) {
        case null { return #Err("club_domain canister not configured") };
        case (?cd) {
          let admin = if (accountAdmissionEnabled) await cd.read_account_is_app_admin(caller) else await cd.is_app_admin(caller);
          if (not admin) return #Err("App admin required");
          // The admin lookup awaited: re-confirm admission and access after it.
          await admitAccount(caller);
          if (not canAccessConversation(caller, conversation_id) or convFenced(conversation_id)) return #Err("Conversation authorization changed");
          await* requireChatAccess(caller, conversation_id);
        };
      };
    };
    if (not canAccessConversation(caller, conversation_id) or convFenced(conversation_id)) return #Err("Conversation authorization changed");
    // DM blocking: refuse to post when either party has blocked the other.
    for (c in conversations.values()) {
      if (c.id == conversation_id and inferConversationKind(c) == "direct") {
        for (p in c.participants.values()) {
          if (not p.equal(caller) and isBlockedPair(caller, p)) return #Err("Direct message blocked");
        };
      };
    };
    if (not valid(idempotency_key)) return #Err("Invalid message");
    let protectedThread = encryptedSharedThread(conversation_id);
    let currentGeneration = if (protectedThread) {
      let ?epoch = ThreadVetKeys.epoch(body) else return #Err("Encrypted chat ciphertext required");
      let current = await* threadEpoch(caller, conversation_id, true, true);
      epoch == current
    } else {
      if (not validBody(body)) return #Err("Invalid message");
      true
    };
    switch (attachment) { case (?a) { if (not validAttachment(a)) return #Err("Invalid attachment") }; case null {} };
    switch (getGroupMetadataFor(conversation_id)) {
      case (?meta) {
        if (meta.kind == "competition" and not isCompetitionAdminFor(caller, conversation_id)) {
          return #Err("Competition chat admin required");
        };
        if (
          meta.admin_only_posting and (meta.kind == "group" or meta.kind == "broadcast") and
          not isGroupAdmin(caller, conversation_id)
        ) {
          return #Err("Only group admins can post");
        };
      };
      case null {};
    };
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and m.idempotency_key == idempotency_key) {
        if (protectedThread and m.sender != caller) return #Err("Message key is already in use");
        return #Ok(m);
      };
    };
    if (not currentGeneration) return #Err("Chat encryption audience changed; nothing was changed");
    switch (reply_to_id) {
      case (?rid) {
        var found = false;
        for (m in messages.values()) {
          if (m.conversation_id == conversation_id and m.id == rid) { found := true };
        };
        if (not found) return #Err("Reply target not found");
      };
      case null {};
    };
    switch (findConversationIndex(conversation_id)) {
      case null { #Err("Conversation not found") };
      case (?i) {
        let posted = postMessage(i, caller, body, idempotency_key, attachment, reply_to_id);
        ignore fanOutChatNotifyWithMentions(posted, mentions, if (previews.size() <= NativeChatPreview.maxTargets) previews else []);
        if (engagementPoints != null) ignore recordChatEngagement(conversations[i], posted);
        ignore fanOutWsPokeForMessage(posted);
        #Ok(posted)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  };

  // Club announcement fan-out: posts the same message to the club chat
  // (team_id null) and/or each listed team's conversation. Teams without a
  // conversation are skipped and reported, never fatal. Idempotency keys are
  // derived per conversation, so a retried broadcast is safe. Announcements
  // allow a longer body than chat messages (valid() caps at 128 chars).
  public shared ({ caller }) func broadcast_announcement(club_id : Text, team_ids : [Text], include_club_chat : Bool, body : Text, idempotency_key : Text) : async { #Ok : Types.BroadcastResult; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (threadEncryptionEnabled or thread_encryption_audiences.containsKey(club_id) or
        team_ids.any(func id = thread_encryption_audiences.containsKey(id))) return #Err("Use the encrypted announcement workflow");
    await* requireChatClubMember(caller, club_id);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not valid(club_id) or not valid(idempotency_key)) return #Err("Invalid announcement");
    if (body == "" or body.size() > 4000) return #Err("Invalid announcement body");
    if (team_ids.size() > 100) return #Err("Too many teams");
    if (team_ids.any(func(team) = not valid(team))) return #Err("Invalid team");
    if (not isGovernor(caller) and not hasRole(caller, "club_admin", ?club_id, null) and not hasRole(caller, "app_admin", null, null)) return #Err("Club admin required");
    let teamTargets : [?Text] = Array.map<Text, ?Text>(team_ids, func(team) = ?team);
    let targets : [?Text] = if (include_club_chat) { ([null] : [?Text]).concat(teamTargets) } else { teamTargets };
    var delivered : Nat32 = 0;
    var skipped : [Text] = [];
    for (target in targets.values()) {
      var conv_idx : ?Nat = null;
      var idx = 0;
      for (c in conversations.values()) {
        if (c.club_id == club_id and c.team_id == target) { conv_idx := ?idx };
        idx += 1;
      };
      switch (conv_idx) {
        case null {
          switch (target) {
            case (?team) { skipped := skipped.concat([team]) };
            case null {};
          };
        };
        case (?i) {
          let conv = conversations[i];
          let key = idempotency_key # "-" # conv.id;
          var already = false;
          for (m in messages.values()) {
            if (m.conversation_id == conv.id and m.idempotency_key == key) { already := true };
          };
          if (not already) {
            let posted = postMessage(i, caller, body, key, null, null);
            ignore fanOutChatNotify(posted);
            ignore fanOutWsPokeForMessage(posted);
            delivered += 1;
          };
        };
      };
    };
    #Ok({ delivered; skipped })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  public shared ({ caller }) func update_message(message_id : Text, body : Text) : async { #Ok : Types.Message; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireMessageChatAccess(caller, message_id);
    if (msgFenced(message_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (dmPiiAuthority != null and messages.any(func m = m.id == message_id and
      conversations.any(func c = c.id == m.conversation_id and c.club_id == "dm" and c.team_id == null))) {
      return #Err("Encrypted DMs cannot be edited through this endpoint");
    };
    let encryptedEdit = switch (messages.find(func m = m.id == message_id)) {
      case (?m) {
        if (encryptedSharedThread(m.conversation_id)) {
          if (m.sender != caller) return #Err("Message author required");
          let ?epoch = ThreadVetKeys.epoch(body) else return #Err("Encrypted chat ciphertext required");
          if (epoch != (await* threadEpoch(caller, m.conversation_id, true, true))) return #Err("Chat encryption audience changed; nothing was changed");
          true
        } else false
      };
      case null false;
    };
    if (not encryptedEdit and not validBody(body)) return #Err("Invalid message");
    var found_idx : ?Nat = null;
    var idx = 0;
    for (message in messages.values()) {
      if (message.id == message_id) { found_idx := ?idx };
      idx += 1;
    };
    switch (found_idx) {
      case null { #Err("Message not found") };
      case (?i) {
        let current = messages[i];
        if (not current.sender.equal(caller)) return #Err("Message author required");
        var is_team_message = false;
        for (conversation in conversations.values()) {
          if (conversation.id == current.conversation_id and conversation.team_id != null) {
            is_team_message := true;
          };
        };
        if (not is_team_message and not encryptedEdit) return #Err("Team message required");
        let updated : Types.Message = { current with body; edited_at_ms = ?nowMs() };
        mediaEvidenceRevision += 1;
        replaceMessages(Array.tabulate<Types.Message>(messages.size(), func(position) {
          if (position == i) updated else messages[position]
        }));
        if (encryptedEdit) ignore fanOutWsPokeForMessage(updated);
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };


  public shared ({ caller }) func mark_read(conversation_id : Text, message_id : Text) : async { #Ok : Types.Receipt; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (dmPiiAuthority != null and conversations.any(func c = c.id == conversation_id and c.club_id == "dm" and c.team_id == null)) {
      try { ignore await* authorizeVetKeysDm(caller, conversation_id) } catch (_) { return #Err("DM access denied") };
      let thread = vetkeys_dm_threads.get(conversation_id) ?? return #Err("Encrypted conversation not found");
      let target = VetKeysDmStore.byId(thread, message_id) ?? return #Err("Message not found");
      if (not encryptedMessageVisible(caller, conversation_id, target.created_at_ms)) return #Err("Message not found");
      let previous = unreadFor(caller, conversation_id);
      let frontier = Nat64.max(previous.last_read_sequence, target.sequence);
      let receipt : Types.Receipt = { conversation_id; user = caller; message_id; read = true };
      if (frontier == target.sequence) {
        let count = VetKeysDmStore.unread(thread, caller, frontier, dmCutoff(caller, conversation_id));
        unread := unread.filter(func u = not (u.user == caller and u.conversation_id == conversation_id)).concat([{ previous with last_read_sequence = frontier; count }]);
        receipts := receipts.filter(func r = not (r.conversation_id == conversation_id and r.user == caller)).concat([receipt]);
      };
      return #Ok(receipt);
    };
    var target_msg : ?Types.Message = null;
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and m.id == message_id and messageVisible(caller, m)) { target_msg := ?m };
    };
    switch (target_msg) {
      case null { #Err("Message not found") };
      case (?msg) {
        let receipt : Types.Receipt = { conversation_id; user = caller; message_id; read = true };
        mediaEvidenceRevision += 1;
        receipts := receipts.filter(func(r) = not (r.conversation_id == conversation_id and r.user.equal(caller)));
        receipts := receipts.concat([receipt]);
        var unread_count_val : Nat64 = 0;
        for (m in messages.values()) {
          if (m.conversation_id == conversation_id and m.sequence > msg.sequence and not m.sender.equal(caller)) {
            unread_count_val += 1;
          };
        };
        let updated_u : Types.Unread = { conversation_id; user = caller; count = unread_count_val; last_read_sequence = msg.sequence };
        unread := unread.filter(func(u) = not (u.user.equal(caller) and u.conversation_id == conversation_id));
        unread := unread.concat([updated_u]);
        #Ok(receipt)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_messages(conversation_id : Text, after : ?Nat64) : async [Types.Message] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) throw Error.reject("Conversation access forbidden");
    var filtered : [Types.Message] = [];
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m)) {
        let keep = switch (after) {
          case (?seq) { m.sequence > seq };
          case null { true };
        };
        if (keep and filtered.size() < 100) { filtered := filtered.concat([m]) };
      };
    };
    filtered
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_messages_page(conversation_id : Text, after : ?Nat64, limit : Nat16) : async { #Ok : Types.MessagePage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let latest = latestVisibleSequence(caller, conversation_id);
    switch (after) {
      case (?cursor) { if (cursor > latest) return #Err("Stale cursor") };
      case null {};
    };
    var page_messages : [Types.Message] = [];
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m)) {
        let keep = switch (after) { case (?seq) { m.sequence > seq }; case null { true } };
        if (keep and page_messages.size() < Nat16.toNat(limit)) { page_messages := page_messages.concat([m]) };
      };
    };
    let next_seq : ?Nat64 = if (page_messages.size() == 0) {
      null
    } else {
      let last_msg = page_messages[page_messages.size() - 1];
      if (last_msg.sequence < latest) ?last_msg.sequence else null
    };
    #Ok({ messages = page_messages; next_sequence = next_seq; latest_sequence = latest })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Newest-first page read. `before = null` returns the newest `limit`
  // messages; `before = ?seq` returns the `limit` messages just older than
  // that sequence. `next_sequence` carries the backward cursor — pass it back
  // as `before` to load the next-older page, null means nothing older remains.
  // (list_messages_page pages forward from the OLDEST message, which is not
  // what a chat screen wants when it first opens.)
  public shared ({ caller }) func list_latest_messages_page(conversation_id : Text, before : ?Nat64, limit : Nat16) : async { #Ok : Types.MessagePage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let latest = latestVisibleSequence(caller, conversation_id);
    switch (before) {
      case (?cursor) { if (cursor > latest) return #Err("Stale cursor") };
      case null {};
    };
    let cap : Nat64 = switch (before) { case (?cursor) { cursor }; case null { latest + 1 } };
    // Messages are appended in send order, so sequence ascends within a
    // conversation: count the matching rows, then drop the surplus oldest.
    var matching : Nat = 0;
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and m.sequence < cap and messageVisible(caller, m)) { matching += 1 };
    };
    let limit_n = Nat16.toNat(limit);
    let skip = if (matching > limit_n) { matching - limit_n } else { 0 };
    var page_messages : [Types.Message] = [];
    var seen : Nat = 0;
    var oldest_in_page : Nat64 = 0;
    var oldest_set = false;
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and m.sequence < cap and messageVisible(caller, m)) {
        if (seen >= skip) {
          page_messages := page_messages.concat([m]);
          if (not oldest_set or m.sequence < oldest_in_page) {
            oldest_in_page := m.sequence;
            oldest_set := true;
          };
        };
        seen += 1;
      };
    };
    let next_seq : ?Nat64 = if (skip > 0 and oldest_set) ?oldest_in_page else null;
    #Ok({ messages = page_messages; next_sequence = next_seq; latest_sequence = latest })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };


  // Case-insensitive substring search over a conversation's message bodies,
  // newest matches first. Mirrors the Supabase chat-history search used by
  // chatHistorySearchFetcher.ts so ICP-routed threads get the same feature.
  public shared ({ caller }) func search_messages(conversation_id : Text, needle : Text, limit : Nat16) : async { #Ok : [Types.Message]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let lower_needle = Text.toLower(needle);
    var matches : [Types.Message] = [];
    var i = messages.size();
    while (i > 0 and matches.size() < Nat16.toNat(limit)) {
      i -= 1;
      let m = messages[i];
      if (m.conversation_id == conversation_id and messageVisible(caller, m) and not sealedThreadBody(conversation_id, m.body) and Text.contains(Text.toLower(m.body), #text lower_needle)) {
        matches := matches.concat([m]);
      };
    };
    #Ok(matches)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Full reaction rows (user + emoji) for a conversation so clients can
  // render "who reacted" and restore reactions on refetch. list_messages_page
  // intentionally stays lightweight; reactions are fetched alongside it.
  public shared ({ caller }) func list_reactions(conversation_id : Text) : async { #Ok : [Types.Reaction]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    // One pass each over messages and reactions (was messages x reactions with array rebuilds).
    let inChat = Map.empty<Text, ()>();
    for (m in messages.values()) { if (m.conversation_id == conversation_id) inChat.add(Text.compare, m.id, ()) };
    let collected = List.empty<Types.Reaction>();
    for (r in reactions.values()) { if (inChat.containsKey(Text.compare, r.message_id)) collected.add(r) };
    let result = collected.toArray();
    #Ok(result)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // One round trip for a chat screen opening: the newest message page, the
  // reactions on those messages, the conversation's pins, and the results of
  // polls referenced by the page's messages. Pins are null when the caller
  // may read messages but not pins (anonymous / no conversation access);
  // clients then fall back to list_pinned_messages. Polls ride along because
  // each poll card would otherwise need its own update call (plus its own
  // membership check) just to render.
  public shared ({ caller }) func open_conversation(conversation_id : Text, limit : Nat16) : async {
    #Ok : { page : Types.MessagePage; reactions : [Types.Reaction]; pins : ?[Types.PinnedMessage]; polls : [Types.PollResults] };
    #Err : Text;
  } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let latest = latestVisibleSequence(caller, conversation_id);
    var matching : Nat = 0;
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m)) { matching += 1 };
    };
    let limit_n = Nat16.toNat(limit);
    let skip = if (matching > limit_n) { matching - limit_n } else { 0 };
    var page_messages : [Types.Message] = [];
    var seen : Nat = 0;
    var oldest_in_page : Nat64 = 0;
    var oldest_set = false;
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m)) {
        if (seen >= skip) {
          page_messages := page_messages.concat([m]);
          if (not oldest_set or m.sequence < oldest_in_page) {
            oldest_in_page := m.sequence;
            oldest_set := true;
          };
        };
        seen += 1;
      };
    };
    var page_reactions : [Types.Reaction] = [];
    for (r in reactions.values()) {
      if (page_messages.find(func(m : Types.Message) : Bool { m.id == r.message_id }) != null) {
        page_reactions := page_reactions.concat([r]);
      };
    };
    let pins : ?[Types.PinnedMessage] = if (caller.equal(Principal.anonymous()) or not canAccessConversation(caller, conversation_id)) {
      null
    } else {
      ?visiblePins(caller, conversation_id)
    };
    // Polls referenced by this page's messages, bounded to 6. The single
    // conversation access check above covers them (polls inherit their
    // conversation's visibility), so cards render without extra round trips.
    let page_polls = conversationPagePolls(conversation_id, page_messages);
    let next_seq : ?Nat64 = if (skip > 0 and oldest_set) ?oldest_in_page else null;
    #Ok({
      page = { messages = page_messages; next_sequence = next_seq; latest_sequence = latest };
      reactions = page_reactions;
      pins;
      polls = page_polls;
    })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Query twin of open_conversation for the first visible page. Same gates
  // (legacy-query denial, removal fence, private-name window, club membership
  // through club_domain's is_club_member query, message/pin visibility) and
  // the same bounded selection. Any refusal or unreachable authority returns
  // #Err / traps so clients fall back to the consensus update — never wider.
  // Protected account modes trap in denyLegacyAccountQuery (updates only).
  public shared composite query ({ caller }) func open_conversation_query(conversation_id : Text, limit : Nat16) : async {
    #Ok : { page : Types.MessagePage; reactions : [Types.Reaction]; pins : ?[Types.PinnedMessage]; polls : [Types.PollResults] };
    #Err : Text;
  } {
    denyLegacyAccountQuery();
    switch (privateNameWriterGate.enter()) { case (#Ok(_)) {}; case (#Err(reason)) return #Err(reason) };
    if (caller.equal(Principal.anonymous())) return #Err("Conversation access forbidden");
    if (removalReceiver.denied(caller)) return #Err("Account removal fenced");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    switch (conversations.find(func(c) = c.id == conversation_id)) {
      case null {};
      case (?c) {
        // The protected consensus path checks the paid entitlement as well.
        if (clubProRequired(c) and not isGovernor(caller)) return #Err("Club chat requires protected read");
        if (requiresClubMembership(c) and not isGovernor(caller)) {
          let ?cd = clubDomainCanister else return #Err("Club chat authority unavailable");
          if (isFenced(c.club_id)) return #Err("Club chat authorization changed");
          let authority : actor { is_club_member : shared query (Principal, Text) -> async Bool } = actor(cd.toText());
          let member = try { await authority.is_club_member(caller, c.club_id) } catch (_) { return #Err("Club chat authority unavailable") };
          if (not member or clubDomainCanister != ?cd or isFenced(c.club_id)) return #Err("Club chat access forbidden");
          switch (c.team_id) {
            case (?team) {
              // Fast-path query must meet the exact-team permission boundary
              // of the protected update path, including deleted-team tombstones.
              let scoped : actor {
                read_competition_team_access : shared query (Text, Principal) -> async {
                  club_id : ?Text; is_member : Bool; can_manage : Bool
                }
              } = actor(cd.toText());
              let proof = try { await scoped.read_competition_team_access(team, caller) }
                catch (_) { return #Err("Team chat authority unavailable") };
              if (clubDomainCanister != ?cd or isFenced(c.club_id) or
                  proof.club_id != ?c.club_id or not proof.is_member)
                return #Err("Team chat membership revoked or team deleted");
            };
            case null {};
          };
        };
      };
    };
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    let latest = latestVisibleSequence(caller, conversation_id);
    var matching : Nat = 0;
    for (m in messages.values()) { if (m.conversation_id == conversation_id and messageVisible(caller, m)) { matching += 1 } };
    let limit_n = Nat16.toNat(limit);
    let skip = if (matching > limit_n) { matching - limit_n } else { 0 };
    var page_messages : [Types.Message] = [];
    var seen : Nat = 0;
    var oldest_in_page : Nat64 = 0;
    var oldest_set = false;
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m)) {
        if (seen >= skip) {
          page_messages := page_messages.concat([m]);
          if (not oldest_set or m.sequence < oldest_in_page) { oldest_in_page := m.sequence; oldest_set := true };
        };
        seen += 1;
      };
    };
    var page_reactions : [Types.Reaction] = [];
    for (r in reactions.values()) {
      if (page_messages.find(func(m : Types.Message) : Bool { m.id == r.message_id }) != null) {
        page_reactions := page_reactions.concat([r]);
      };
    };
    let pins : ?[Types.PinnedMessage] = if (not canAccessConversation(caller, conversation_id)) null
      else ?visiblePins(caller, conversation_id);
    let next_seq : ?Nat64 = if (skip > 0 and oldest_set) ?oldest_in_page else null;
    #Ok({
      page = { messages = page_messages; next_sequence = next_seq; latest_sequence = latest };
      reactions = page_reactions;
      pins;
      polls = conversationPagePolls(conversation_id, page_messages);
    })
  };

  // Call only after the opening endpoint's account/conversation checks.
  // Both wire twins use the same bounded selection and vote aggregation.
  func conversationPagePolls(conversation_id : Text, page_messages : [Types.Message]) : [Types.PollResults] {
    var page_polls : [Types.PollResults] = [];
    label pollScan for (p in polls.values()) {
      if (page_polls.size() >= 6) break pollScan;
      if (p.conversation_id != conversation_id) continue pollScan;
      let token = "[poll:" # p.id # "]";
      let referenced = page_messages.find(func(m : Types.Message) : Bool { Text.contains(m.body, #text token) }) != null;
      if (referenced) { page_polls := page_polls.concat([pollResultsFor(p)]) };
    };
    page_polls
  };

  public shared ({ caller }) func unread_count(conversation_id : Text) : async { #Ok : Types.Unread; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    #Ok(unreadFor(caller, conversation_id))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func delete_message(message_id : Text) : async { #Ok : Types.Message; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireMessageChatAccess(caller, message_id);
    if (msgFenced(message_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    var found_idx : ?Nat = null;
    var idx = 0;
    for (m in messages.values()) {
      if (m.id == message_id) { found_idx := ?idx };
      idx += 1;
    };
    switch (found_idx) {
      case null { #Err("Message not found") };
      case (?i) {
        let msg = messages[i];
        if (not msg.sender.equal(caller) and not canModerateTeamMessage(caller, msg)) return #Err("Message deletion forbidden");
        mediaEvidenceRevision += 1;
        replaceMessages(Array.tabulate<Types.Message>(messages.size() - 1, func(pos) {
          if (pos < i) messages[pos] else messages[pos + 1]
        }));
        #Ok(msg)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func addBulkAccessPrincipal(principal : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    if (principal.equal(Principal.anonymous())) return #Err("Invalid principal");
    if (not bulkAccessPrincipals.any(func(p) = p.equal(principal))) { bulkAccessPrincipals := bulkAccessPrincipals.concat([principal]) };
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func removeBulkAccessPrincipal(principal : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    bulkAccessPrincipals := bulkAccessPrincipals.filter(func(p) = not p.equal(principal));
    #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public query ({ caller }) func listBulkAccessPrincipals() : async { #Ok : [Principal]; #Err : Text } {
    if (not isGovernor(caller)) return #Err("Governor only");
    #Ok(bulkAccessPrincipals)
  };

  // Permanently removes the caller's own personal chat records during
  // account erasure: every message they sent (including in direct chats),
  // their read receipts, unread counters, mute preferences and poll votes,
  // and their membership in conversations. Conversations themselves are
  // retained for the remaining participants.
  public shared ({ caller }) func purge_my_data() : async { #Ok : Nat32; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    auth(caller);
    var removed : Nat = 0;
    for (conversation in conversations.values()) {
      if (conversation.club_id == "dm" and conversation.team_id == null and conversation.participants.any(func p = p == caller)) {
        purgeDmAudiences(conversation.id);
        purgeDmSchedules(conversation.id);
        switch (vetkeys_dm_threads.get(conversation.id)) {
          case (?thread) {
            removed += thread.rows.size();
            vetkeys_dm_threads.remove(conversation.id);
            vetkeys_dm_reactions.remove(conversation.id);
          };
          case null {};
        };
        if (dmPiiAuthority != null) ignore privateChatWsPoke(conversation.id, 0, conversation.participants);
      };
    };
    let keepMessages = messages.filter(func(m) = not m.sender.equal(caller));
    removeChatNoticeParticipants(func subject = subject == caller);
    mediaEvidenceRevision += 1;
    removed += messages.size() - keepMessages.size(); replaceMessages(keepMessages);
    let keepReceipts = receipts.filter(func(r) = not r.user.equal(caller));
    removed += receipts.size() - keepReceipts.size(); receipts := keepReceipts;
    let keepUnread = unread.filter(func(u) = not u.user.equal(caller));
    removed += unread.size() - keepUnread.size(); unread := keepUnread;
    let keepMutes = mutePreferences.filter(func(p) = not p.user.equal(caller));
    removed += mutePreferences.size() - keepMutes.size(); mutePreferences := keepMutes;
    let keepVotes = pollVotes.filter(func(v) = not v.user.equal(caller));
    removed += pollVotes.size() - keepVotes.size(); pollVotes := keepVotes;
    let keepConversations = conversations.filter(func(c) = c.participants.size() > 0 and (c.participants.size() > 1 or not c.participants[0].equal(caller)));
    removed += conversations.size() - keepConversations.size();
    mediaEvidenceRevision += 1;
    conversations := keepConversations.map(func(c) = { c with participants = c.participants.filter(func(p) = not p.equal(caller)) });
    let keepLinks = dmLinks.filter(func(l) = not l.a.equal(caller) and not l.b.equal(caller));
    removed += dmLinks.size() - keepLinks.size(); dmLinks := keepLinks;
    #Ok(Nat32.fromNat(removed))
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public query ({ caller }) func export_state() : async { #Ok : Types.State; #Err : Text } {
    denyLegacyAccountQuery();
    if (not isGovernor(caller) and not hasBulkAccess(caller)) return #Err("Governor only");
    #Ok({ schema = 4; governor; roles; conversations; messages; receipts; unread; groupMetadata; clubMemberships; competitionAdmins; dmAttachmentsDisabled; groupRoles; joinRequests; polls; pollVotes; mutePreferences; dmLinks; forwardRecords; scheduledMessages; attachmentMetadata; reactions; clubDmSettings; userMessagingSettings; typingPings; pinnedMessages; contentReports })
  };

  func validKind(kind : Text) : Bool {
    kind == "direct" or kind == "club" or kind == "team" or kind == "group" or kind == "broadcast" or kind == "competition" or kind == "club_admin"
  };

  func canManageGroupMetadata(caller : Principal, meta : Types.GroupMetadata) : Bool {
    isGovernor(caller) or hasRole(caller, "app_admin", null, null) or
    (switch (meta.club_id) { case (?club_id) { hasRole(caller, "club_admin", ?club_id, null) }; case null { false } }) or
    (switch (meta.club_id, meta.team_id) { case (?club_id, ?team_id) { hasRole(caller, "team_admin", ?club_id, ?team_id) or hasRole(caller, "coach", ?club_id, ?team_id) }; case (_, _) { false } }) or
    meta.members.any(func(m) = m.equal(caller))
  };

  // Upserts the Supabase `chat_groups` equivalent for a conversation: name,
  // kind, club/team scope, and membership list. The conversation itself must
  // already exist (created via create_conversation); this only attaches
  // display/authorization metadata to it. Callers must be a governor,
  // app_admin, the club/team admin for the target scope, or already a member
  // being asked to update their own group's metadata.
  public shared ({ caller }) func upsert_group_metadata(
    conversation_id : Text,
    name : Text,
    kind : Text,
    club_id : ?Text,
    team_id : ?Text,
    members : [Principal],
  ) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (findConversationIndex(conversation_id) == null) return #Err("Conversation not found");
    if (not valid(conversation_id) or not valid(name) or not validKind(kind)) return #Err("Invalid group metadata");
    if (members.any(func(m) = m.equal(Principal.anonymous()))) return #Err("Invalid member");
    let existing = getGroupMetadataFor(conversation_id);
    let stored = conversations.find(func(c) = c.id == conversation_id);
    if (not isGovernor(caller)) {
      switch (stored) {
        case (?c) {
          if (club_id != ?c.club_id or team_id != c.team_id) return #Err("Conversation scope is immutable");
          if (requiresClubMembership(c) and (kind == "competition" or kind == "competition_admin")) return #Err("Conversation scope is immutable");
          if (dmPiiAuthority != null and kind != inferConversationKind(c) and (kind == "club_admin" or kind == "club")) return #Err("Conversation scope is immutable");
        }; case null {};
      };
    };
    switch (existing) {
      case (?meta) { if (not canManageGroupMetadata(caller, meta)) return #Err("Group metadata management forbidden") };
      case null {
        if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null) or members.any(func(m) = m.equal(caller)))) {
          return #Err("Group metadata management forbidden");
        };
      };
    };
    let updated : Types.GroupMetadata = {
      conversation_id; name; kind; club_id; team_id; members;
      created_at_ms = switch (existing) { case (?m) { m.created_at_ms }; case null { nowMs() } };
      avatar = switch (existing) { case (?m) { m.avatar }; case null { null } };
      description = switch (existing) { case (?m) { m.description }; case null { null } };
      deleted = switch (existing) { case (?m) { m.deleted }; case null { false } };
      admin_only_posting = switch (existing) { case (?m) { m.admin_only_posting }; case null { false } };
      deleted_at_ms = switch (existing) { case (?m) { m.deleted_at_ms }; case null { null } };
      deleted_by = switch (existing) { case (?m) { m.deleted_by }; case null { null } };
    };
    groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
    groupMetadata := groupMetadata.concat([updated]);
    #Ok(updated)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func get_group_metadata(conversation_id : Text) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id) and not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    switch (getGroupMetadataForRead(conversation_id)) {
      case (?meta) { #Ok(meta) };
      case null { #Err("Group metadata not found") };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Shared-club DM eligibility record. Governor/app_admin only — mirrors the
  // Supabase club_members table this substitutes for.
  public shared ({ caller }) func upsert_club_membership(user : Principal, club_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller) and not hasRole(caller, "app_admin", null, null) and not hasRole(caller, "club_admin", ?club_id, null)) return #Err("Club admin required");
    if (user.equal(Principal.anonymous()) or not valid(club_id)) return #Err("Invalid membership");
    if (not clubMemberships.any(func(m) = m.user.equal(user) and m.club_id == club_id)) {
      clubMemberships := clubMemberships.concat([{ user; club_id }]);
    };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Two users may DM each other only if they share at least one club.
  public query ({ caller }) func can_dm_user(other : Principal) : async Bool {
    denyLegacyAccountQuery();
    if (caller.equal(Principal.anonymous()) or other.equal(Principal.anonymous())) return false;
    if (caller.equal(other)) return false;
    if (isBlockedPair(caller, other)) return false;
    sharesClub(caller, other)
  };

  transient let PRO_DM_REQUIRED = "Direct messages require a shared Pro club or Pro team and permission from the club";
  transient let PRO_DM_UNAVAILABLE = "Direct message plan access could not be verified";

  func proDmDenial(sender : Principal, peer : Principal) : async* ?Text {
    func allowedPair() : Bool {
      sender != peer and not sender.isAnonymous() and not peer.isAnonymous() and
        not removalReceiver.denied(sender) and not removalReceiver.denied(peer) and not isBlockedPair(sender, peer)
    };
    if (not allowedPair()) return ?"Direct message access denied";
    let configured = clubDomainCanister;
    let pinned = OpenCloudDmAuthorities.dmClubDomains(Principal.fromActor(this));
    let authorities = switch (configured) {
      case (?local) {
        if (pinned.size() == 0 or pinned.any(func p = p == local)) {
          [local].concat(pinned.filter(func p = p != local))
        } else pinned
      };
      case null pinned;
    };
    var unavailable = authorities.size() == 0;
    for (authority in authorities.values()) {
      let club : ClubDomainRef = actor (authority.toText());
      let eligible = try { await (with timeout = 10) club.read_pro_dm_entitlement(sender, peer) }
        catch (_) { unavailable := true; false };
      if (not allowedPair() or configured != clubDomainCanister) return ?"Direct message access changed";
      if (eligible) return null;
    };
    if (unavailable) ?PRO_DM_UNAVAILABLE else ?PRO_DM_REQUIRED
  };

  func directWriteDenial(sender : Principal, opening : Types.Conversation) : async* ?Text {
    let ?peer = opening.participants.find(func p = p != sender) else return ?"Direct message peer unavailable";
    if (opening.participants.size() != 2 or not opening.participants.any(func p = p == sender))
      return ?"Direct message access denied";
    switch (await* proDmDenial(sender, peer)) {
      case (?reason) return ?reason;
      case null {};
    };
    let ?current = conversations.find(func c = c.id == opening.id) else return ?"Direct message access changed";
    if (current.participants != opening.participants or inferConversationKind(current) != "direct" or convFenced(current.id))
      return ?"Direct message access changed";
    if (dmPiiAuthority != null and (retainedProdDm(current.id) or dmPair(sender, current.id) == null))
      return ?"Direct message access changed";
    null
  };

  public shared ({ caller }) func can_send_pro_dm(other : Principal) : async Bool {
    if (caller.isAnonymous() or other.isAnonymous() or caller == other) return false;
    await admitAccount(caller);
    switch (await* proDmDenial(caller, other)) {
      case null true;
      case (?reason) {
        if (reason == PRO_DM_UNAVAILABLE) throw Error.reject(reason);
        false
      };
    }
  };

  public shared ({ caller }) func set_dm_attachments_disabled(user : Principal, disabled : Bool) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("App admin required");
    dmAttachmentsDisabled := dmAttachmentsDisabled.filter(func(p) = not p.equal(user));
    if (disabled) { dmAttachmentsDisabled := dmAttachmentsDisabled.concat([user]) };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public query ({ caller }) func dm_attachments_disabled(user : Principal) : async Bool {
    denyLegacyAccountQuery();
    dmAttachmentsDisabled.any(func(p) = p.equal(user))
  };

  public shared ({ caller }) func grant_competition_admin(conversation_id : Text, user : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("App admin required");
    if (user.equal(Principal.anonymous()) or not valid(conversation_id)) return #Err("Invalid competition admin");
    if (not competitionAdmins.any(func(a) = a.conversation_id == conversation_id and a.user.equal(user))) {
      competitionAdmins := competitionAdmins.concat([{ conversation_id; user }]);
    };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func is_competition_admin(conversation_id : Text) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    isCompetitionAdminFor(caller, conversation_id)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Club group listing (club chat tabs) is authorized by the live club
  // authority: every club listing first runs requireChatClubMember(s), which
  // asks club_domain about the caller and throws unless they currently belong
  // to the club (governor excepted). The local clubMemberships mirror is never
  // populated, so it must not gate browsing.

  func canBrowseTeamGroups(caller : Principal, club_id : Text, team_id : Text) : Bool {
    if (caller.equal(Principal.anonymous())) return false;
    if (isGovernor(caller) or hasRole(caller, "app_admin", null, null) or hasRole(caller, "club_admin", ?club_id, null) or hasRole(caller, "team_admin", ?club_id, ?team_id) or hasRole(caller, "coach", ?club_id, ?team_id)) return true;
    groupMetadata.any(func(m) = m.team_id == ?team_id and m.members.any(func(p) = p.equal(caller)))
  };

  func toGroupSummary(caller : Principal, meta : Types.GroupMetadata) : Types.GroupSummary {
    {
      conversation_id = meta.conversation_id;
      name = meta.name;
      kind = meta.kind;
      club_id = meta.club_id;
      team_id = meta.team_id;
      avatar = meta.avatar;
      description = meta.description;
      member_count = Nat32.fromNat(meta.members.size());
      is_member = meta.members.any(func(p) = p.equal(caller));
    }
  };

  // A league tag locates an existing private group; it never grants membership.
  public shared ({ caller }) func get_mini_league_chat(club_id : Text, league_id : Text) : async { #Ok : ?Types.GroupSummary; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatClubMember(caller, club_id);
    if (caller.equal(Principal.anonymous())) return #Err("Forbidden");
    let matches = groupMetadata.filter(func(m) = not m.deleted and m.club_id == ?club_id and m.kind == "mini_league:" # league_id and m.members.any(func(p) = p.equal(caller)));
    if (matches.size() > 1) return #Err("Conflicting league chats");
    #Ok(if (matches.size() == 0) null else ?toGroupSummary(caller, matches[0]))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  // Club administrators select the private audience, just as for ordinary group creation.
  // Find-or-create is atomic and safe to resume; no cross-canister await.
  public shared ({ caller }) func ensure_mini_league_chat(club_id : Text, league_id : Text, name : Text, members : [Principal]) : async { #Ok : Types.GroupSummary; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatClubMember(caller, club_id);
    auth(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    if (not isGovernor(caller) and not hasRole(caller, "club_admin", ?club_id, null)) return #Err("Club admin required");
    if (not valid(club_id) or not valid(league_id) or not valid(name)) return #Err("Invalid league chat");
    let found = groupMetadata.filter(func(m) = not m.deleted and m.club_id == ?club_id and m.kind == "mini_league:" # league_id);
    if (found.size() > 1) return #Err("Conflicting league chats");
    if (found.size() == 1) { if (not found[0].members.any(func(p) = p.equal(caller))) return #Err("Chat membership required"); return #Ok(toGroupSummary(caller, found[0])) };
    if (members.size() == 0 or members.size() > GROUP_MEMBER_LIMIT or members.any(func(p) = p.equal(Principal.anonymous())) or not members.any(func(p) = p.equal(caller))) return #Err("Invalid chat audience");
    let conversation : Types.Conversation = { id = "chat-" # club_id # "-" # Nat.toText(conversations.size() + 1); club_id; team_id = null; participants = members; next_sequence = 1 };
    let meta : Types.GroupMetadata = { conversation_id = conversation.id; name; kind = "mini_league:" # league_id; club_id = ?club_id; team_id = null; members; created_at_ms = nowMs(); avatar = null; description = null; deleted = false; admin_only_posting = false; deleted_at_ms = null; deleted_by = null };
    mediaEvidenceRevision += 1;
    conversations := conversations.concat([conversation]);
    groupMetadata := groupMetadata.concat([meta]);
    groupRoles := groupRoles.concat(members.map(func(p) : Types.GroupRole = { conversation_id = conversation.id; user = p; role = if (p.equal(caller)) "admin" else "member" }));
    #Ok(toGroupSummary(caller, meta))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_groups_by_club(club_id : Text) : async { #Ok : [Types.GroupSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatClubMember(caller, club_id);
    if (not valid(club_id)) return #Err("Invalid club id");
    let matches = groupMetadata.filter(func(m) = m.club_id == ?club_id and m.team_id == null and not m.deleted);
    #Ok(Array.map<Types.GroupMetadata, Types.GroupSummary>(matches, func(m) = toGroupSummary(caller, m)))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_groups_by_team(team_id : Text) : async { #Ok : [Types.GroupSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (not valid(team_id)) return #Err("Invalid team id");
    var club_of_team = "";
    for (m in groupMetadata.values()) { if (m.team_id == ?team_id) { club_of_team := Option.get(m.club_id, "") } };
    await* requireChatClubMember(caller, club_of_team);
    // Local roles are governor-only mirrors; coaches/team admins are proven
    // live through club_domain's team access (can_manage).
    if (not canBrowseTeamGroups(caller, club_of_team, team_id) and not (await* liveTeamCanManage(caller, club_of_team, team_id))) return #Err("Team access forbidden");
    let matches = groupMetadata.filter(func(m) = m.team_id == ?team_id and not m.deleted);
    #Ok(Array.map<Types.GroupMetadata, Types.GroupSummary>(matches, func(m) = toGroupSummary(caller, m)))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Read receipts for a conversation page: `receipts` already stores each
  // member's read frontier (conversation_id, user, message_id, read) —
  // updated by mark_read — so no new stable state is needed, only a
  // conversation-scoped read path. Privacy-scoped to conversation members
  // (participants or group members) so a caller only sees who has read
  // messages in conversations they belong to.
  public shared ({ caller }) func list_read_receipts(conversation_id : Text) : async { #Ok : [Types.Receipt]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canAccessConversation(caller, conversation_id) and not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    switch (vetkeys_dm_threads.get(conversation_id)) {
      case (?thread) {
        if (dmPair(caller, conversation_id) == null) return #Err("DM access denied");
        return #Ok(receipts.filter(func r = r.conversation_id == conversation_id and
          (switch (VetKeysDmStore.byId(thread, r.message_id)) {
            case (?message) encryptedMessageVisible(caller, conversation_id, message.created_at_ms);
            case null false;
          })));
      };
      case null {};
    };
    #Ok(receipts.filter(func(r) = r.conversation_id == conversation_id and messages.any(func(m) = m.id == r.message_id and messageVisible(caller, m))))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Aggregated unread counts for every conversation the caller participates
  // in, annotated with each conversation's metadata kind so the frontend can
  // bucket into {teams, clubs, groups, dms, broadcast} without a second
  // round-trip per conversation.
  public shared ({ caller }) func my_unread_counts() : async [Types.UnreadSummary] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (caller.equal(Principal.anonymous())) return [];
    var result : [Types.UnreadSummary] = [];
    for (conversation in conversations.values()) {
      let visible = try { await* requireChatAccess(caller, conversation.id); true } catch (_) { false };
      if (visible and conversation.participants.any(func(p) = p.equal(caller))) {
        let u = unreadFor(caller, conversation.id);
        if (u.count > 0) {
          result := result.concat([{ conversation_id = conversation.id; kind = inferConversationKind(conversation); count = u.count }]);
        };
      };
    };
    result
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Group management (roles, bulk, soft-delete, join requests) =====================

  func validGroupRole(role : Text) : Bool { role == "owner" or role == "admin" or role == "member" };

  func isGroupAdmin(caller : Principal, conversation_id : Text) : Bool {
    isGovernor(caller) or hasRole(caller, "app_admin", null, null) or
    groupRoles.any(func(r) = r.conversation_id == conversation_id and r.user.equal(caller) and (r.role == "owner" or r.role == "admin"))
  };

  func isGroupDeleted(conversation_id : Text) : Bool {
    switch (getGroupMetadataFor(conversation_id)) { case (?m) { m.deleted }; case null { false } }
  };

  // Member-list cap shared by group creation and add_group_members: keeps a
  // single conversation's fan-out/participant arrays bounded under
  // user-driven growth (matches the 500-recipient cap used by the chat
  // notify / WS poke fan-outs).
  transient let GROUP_MEMBER_LIMIT = 500;

  // Explicit standard-chat identity. Ordinary create_group_with_roles remains
  // create-only: custom chats may share names and retain separate histories.
  // Authorize externally first, then reload/claim/create with NO await between
  // the lookup and commit. Concurrent devices therefore receive the same ID.
  public shared ({ caller }) func ensure_default_club_chat(
    club_id : Text, standard_key : Text, existing_id : ?Text,
    role_entries : [(Principal, Text)],
  ) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await admitAccount(caller);
      await* requireChatClubMember(caller, club_id);
      auth(caller);
      // Standard staff chats are created/repaired only by a live club admin;
      // ordinary members may not claim an uncreated identity as owner.
      await* requireClubChatPro(caller, club_id);
      switch (await requireClubAdminLive(caller, club_id)) { case (?e) return #Err(e); case null {} };
      if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
      let ?standardName = DefaultChatPolicy.name(standard_key) else return #Err("Unknown standard chat");
      if (not valid(club_id)) return #Err("Invalid club id");
      if (role_entries.size() == 0 or role_entries.size() > GROUP_MEMBER_LIMIT) return #Err("Invalid chat audience");
      if (role_entries.any(func((p, r)) = p.equal(Principal.anonymous()) or not validGroupRole(r))) return #Err("Invalid role entry");
      if (not role_entries.any(func((p, _)) = p.equal(caller))) return #Err("Creator must be a member");
      let identity = DefaultChatPolicy.identity(club_id, standard_key);
      // A saved binding is authoritative even if a stale device proposes a
      // different legacy copy. Return only to existing members/managers; never
      // add the caller or apply caller-supplied owner roles on a reuse.
      switch (defaultClubChats.get(identity)) {
        case (?id) {
          switch (getGroupMetadataFor(id)) {
            case (?meta) {
              if (meta.club_id != ?club_id or meta.team_id != null) return #Err("Standard chat scope changed");
              if (meta.deleted) return #Err("Standard chat deleted; administrator restore required");
              return #Ok(meta);
            };
            case null { return #Err("Standard chat missing; administrator review required") };
          };
        };
        case null {};
      };
      // Adopt an explicitly selected existing chat only with its existing
      // management permission. No name-only scan, no membership/history edit.
      switch (existing_id) {
        case (?id) {
          let ?meta = getGroupMetadataFor(id) else return #Err("Existing chat not found");
          if (meta.club_id != ?club_id or meta.team_id != null or meta.kind != "group" or meta.name != standardName or meta.deleted) return #Err("Existing chat is not an active standard candidate");
          defaultClubChats.add(identity, id);
          return #Ok(meta);
        };
        case null {};
      };
      let members = role_entries.map(func((p, _)) = p);
      // Reuse the existing creator authorization/audience contract. The new
      // operation changes uniqueness, not who may create or invite members.
      let conversation : Types.Conversation = {
        id = identity; club_id; team_id = null; participants = members; next_sequence = 1;
      };
      if (conversations.any(func(c) = c.id == identity)) return #Err("Standard chat identity conflict");
      let meta : Types.GroupMetadata = {
        conversation_id = identity; name = standardName; kind = "group";
        club_id = ?club_id; team_id = null; members; created_at_ms = nowMs();
        avatar = null; description = null; deleted = false; admin_only_posting = false;
        deleted_at_ms = null; deleted_by = null;
      };
      mediaEvidenceRevision += 1;
      conversations := conversations.concat([conversation]);
      groupMetadata := groupMetadata.concat([meta]);
      groupRoles := groupRoles.concat(role_entries.map(func((p, r)) = { conversation_id = identity; user = p; role = r }));
      defaultClubChats.add(identity, identity);
      #Ok(meta)
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func create_group_with_roles(
    club_id : Text,
    team_id : ?Text,
    name : Text,
    kind : Text,
    role_entries : [(Principal, Text)],
  ) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (kind != "competition") {
      if (dmPiiAuthority != null and kind != "group" and kind != "club" and kind != "team") return #Err("Invalid group kind");
      if (team_id == null) await* requireClubChatPro(caller, club_id);
      await* requireChatClubMember(caller, club_id);
      if (dmPiiAuthority != null) switch (team_id) {
        case (?team) {
          try { await* requireChatTeamMember(caller, club_id, team) }
          catch (_) { if (not (await* liveTeamCanManage(caller, club_id, team))) return #Err("Team access forbidden") };
        };
        case null {};
      };
    };
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not valid(club_id) or not valid(name) or not validKind(kind)) return #Err("Invalid group");
    if (role_entries.size() == 0) return #Err("At least one member required");
    if (role_entries.size() > GROUP_MEMBER_LIMIT) return #Err("Too many members: limit " # Nat.toText(GROUP_MEMBER_LIMIT));
    if (role_entries.any(func((p, r)) = p.equal(Principal.anonymous()) or not validGroupRole(r))) return #Err("Invalid role entry");
    if (not role_entries.any(func((p, _r)) = p.equal(caller))) return #Err("Creator must be a member");
    let members : [Principal] = Array.map<(Principal, Text), Principal>(role_entries, func((p, _r)) = p);
    let conversation : Types.Conversation = {
      id = "chat-" # club_id # "-" # Nat.toText(conversations.size() + 1);
      club_id; team_id; participants = members; next_sequence = 1;
    };
    mediaEvidenceRevision += 1;
    conversations := conversations.concat([conversation]);
    let meta : Types.GroupMetadata = {
      conversation_id = conversation.id; name; kind; club_id = ?club_id; team_id; members;
      created_at_ms = nowMs(); avatar = null; description = null; deleted = false; admin_only_posting = false;
      deleted_at_ms = null; deleted_by = null;
    };
    groupMetadata := groupMetadata.concat([meta]);
    groupRoles := groupRoles.concat(Array.map<(Principal, Text), Types.GroupRole>(role_entries, func((p, r)) = { conversation_id = conversation.id; user = p; role = r }));
    #Ok(meta)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func update_group(conversation_id : Text, name : ?Text, avatar : ?Text, description : ?Text, admin_only_posting : ?Bool) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (getGroupMetadataFor(conversation_id)) {
      case null { #Err("Group metadata not found") };
      case (?meta) {
        if (meta.deleted) return #Err("Group deleted");
        if (not canManageGroupMetadata(caller, meta) and not isGroupAdmin(caller, conversation_id)) return #Err("Group management forbidden");
        switch (name) { case (?n) { if (not valid(n)) return #Err("Invalid name") }; case null {} };
        let updated : Types.GroupMetadata = {
          meta with
          name = switch (name) { case (?n) { n }; case null { meta.name } };
          avatar = switch (avatar) { case (?_) { avatar }; case null { meta.avatar } };
          description = switch (description) { case (?_) { description }; case null { meta.description } };
          admin_only_posting = switch (admin_only_posting) { case (?v) { v }; case null { meta.admin_only_posting } };
        };
        groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
        groupMetadata := groupMetadata.concat([updated]);
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func add_group_members(conversation_id : Text, members : [Principal]) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (members.size() == 0 or members.any(func(p) = p.equal(Principal.anonymous()))) return #Err("Invalid members");
    switch (getGroupMetadataFor(conversation_id), findConversationIndex(conversation_id)) {
      case (null, _) { #Err("Group metadata not found") };
      case (_, null) { #Err("Conversation not found") };
      case (?meta, ?ci) {
        if (meta.deleted) return #Err("Group deleted");
        if (not canManageGroupMetadata(caller, meta) and not isGroupAdmin(caller, conversation_id)) {
          // Narrow repair path: a live club admin may top up a bound standard
          // staff chat they are not in. Personal/private groups are unaffected.
          let ?clubId = meta.club_id else return #Err("Group management forbidden");
          if (meta.team_id != null or not isBoundStandardChat(clubId, conversation_id)) return #Err("Group management forbidden");
          switch (await requireClubAdminLive(caller, clubId)) { case (?_) return #Err("Group management forbidden"); case null {} };
          return addGroupMembersCore(conversation_id, members, ?clubId);
        };
        addGroupMembersCore(conversation_id, members, null)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func isBoundStandardChat(club_id : Text, conversation_id : Text) : Bool {
    for (key in DefaultChatPolicy.keys().values()) {
      if (defaultClubChats.get(DefaultChatPolicy.identity(club_id, key)) == ?conversation_id) return true;
    };
    false
  };

  // Re-reads state (callers may have awaited) and enforces the member cap on
  // the DISTINCT resulting audience, so resubmitting existing members is safe.
  func addGroupMembersCore(conversation_id : Text, members : [Principal], standardClub : ?Text) : { #Ok : Types.GroupMetadata; #Err : Text } {
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    switch (getGroupMetadataFor(conversation_id), findConversationIndex(conversation_id)) {
      case (null, _) { #Err("Group metadata not found") };
      case (_, null) { #Err("Conversation not found") };
      case (?meta, ?ci) {
        if (meta.deleted) return #Err("Group deleted");
        switch (standardClub) {
          case (?c) { if (meta.club_id != ?c or meta.team_id != null or not isBoundStandardChat(c, conversation_id)) return #Err("Group management forbidden") };
          case null {};
        };
        var newMembers = meta.members;
        var newRoles = groupRoles;
        for (m in members.values()) {
          if (not newMembers.any(func(p) = p.equal(m))) {
            newMembers := newMembers.concat([m]);
            newRoles := newRoles.concat([{ conversation_id; user = m; role = "member" }]);
          };
        };
        if (newMembers.size() > GROUP_MEMBER_LIMIT) return #Err("Too many members: limit " # Nat.toText(GROUP_MEMBER_LIMIT));
        let conv = conversations[ci];
        var newParticipants = conv.participants;
        for (m in members.values()) {
          if (not newParticipants.any(func(p) = p.equal(m))) { newParticipants := newParticipants.concat([m]) };
        };
        mediaEvidenceRevision += 1;
        conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(pos) = if (pos == ci) { { conv with participants = newParticipants } } else { conversations[pos] });
        let updated : Types.GroupMetadata = { meta with members = newMembers };
        groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
        groupMetadata := groupMetadata.concat([updated]);
        groupRoles := newRoles;
        #Ok(updated)
      };
    }
  };

  // Shared removal core for remove_group_member/leave_group: drops `member`
  // from the group's member list, its group-role entries, and the backing
  // conversation's participants.
  func removeGroupMemberCore(conversation_id : Text, meta : Types.GroupMetadata, ci : Nat, member : Principal) : Types.GroupMetadata {
    let updated : Types.GroupMetadata = { meta with members = meta.members.filter(func(p) = not p.equal(member)) };
    groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
    groupMetadata := groupMetadata.concat([updated]);
    groupRoles := groupRoles.filter(func(r) = not (r.conversation_id == conversation_id and r.user.equal(member)));
    let conv = conversations[ci];
    let newParticipants = conv.participants.filter(func(p) = not p.equal(member));
    mediaEvidenceRevision += 1;
    conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(pos) = if (pos == ci) { { conv with participants = newParticipants } } else { conversations[pos] });
    updated
  };

  // Same permission rule as add_group_members: group/metadata manager
  // (owner/admin role, scoped admin, governor/app_admin) only.
  public shared ({ caller }) func remove_group_member(conversation_id : Text, member : Principal) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (member.equal(Principal.anonymous())) return #Err("Invalid member");
    switch (getGroupMetadataFor(conversation_id), findConversationIndex(conversation_id)) {
      case (null, _) { #Err("Group metadata not found") };
      case (_, null) { #Err("Conversation not found") };
      case (?meta, ?ci) {
        if (meta.deleted) return #Err("Group deleted");
        if (not canManageGroupMetadata(caller, meta) and not isGroupAdmin(caller, conversation_id)) return #Err("Group management forbidden");
        if (not meta.members.any(func(p) = p.equal(member))) return #Err("Member not found");
        #Ok(removeGroupMemberCore(conversation_id, meta, ci, member))
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // A member removing themselves: requires current membership, no admin
  // gate (mirrors remove_group_member's effect targeted at the caller).
  public shared ({ caller }) func leave_group(conversation_id : Text) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (getGroupMetadataFor(conversation_id), findConversationIndex(conversation_id)) {
      case (null, _) { #Err("Group metadata not found") };
      case (_, null) { #Err("Conversation not found") };
      case (?meta, ?ci) {
        if (meta.deleted) return #Err("Group deleted");
        if (not meta.members.any(func(p) = p.equal(caller))) return #Err("Not a member");
        #Ok(removeGroupMemberCore(conversation_id, meta, ci, caller))
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func soft_delete_group(conversation_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (getGroupMetadataFor(conversation_id)) {
      case null { #Err("Group metadata not found") };
      case (?meta) {
        if (not canManageGroupMetadata(caller, meta) and not isGroupAdmin(caller, conversation_id)) return #Err("Group management forbidden");
        groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
        groupMetadata := groupMetadata.concat([{ meta with deleted = true; deleted_at_ms = ?nowMs(); deleted_by = ?caller }]);
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Admin restore/purge for the Deleted Chats tool. App admins act on any
  // group; club admins only on groups of their own club.
  func canAdminRestore(caller : Principal, meta : Types.GroupMetadata) : Bool {
    isGovernor(caller) or hasRole(caller, "app_admin", null, null) or
    (switch (meta.club_id) { case (?c) { hasRole(caller, "club_admin", ?c, null) }; case null { false } })
  };

  public query ({ caller }) func list_deleted_groups() : async { #Ok : [Types.GroupMetadata]; #Err : Text } {
    denyLegacyAccountQuery();
    auth(caller);
    if (isGovernor(caller) or hasRole(caller, "app_admin", null, null)) {
      return #Ok(groupMetadata.filter(func(m) = m.deleted));
    };
    if (hasRole(caller, "club_admin", null, null)) {
      return #Ok(groupMetadata.filter(func(m) = m.deleted and (switch (m.club_id) { case (?c) { hasRole(caller, "club_admin", ?c, null) }; case null { false } })));
    };
    #Err("Admin access required")
  };

  public shared ({ caller }) func restore_group(conversation_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (getGroupMetadataFor(conversation_id)) {
      case null { #Err("Group metadata not found") };
      case (?meta) {
        if (not meta.deleted) return #Err("Group is not deleted");
        if (not canAdminRestore(caller, meta)) return #Err("Admin access required");
        groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
        groupMetadata := groupMetadata.concat([{ meta with deleted = false; deleted_at_ms = null; deleted_by = null }]);
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func purge_group(conversation_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    auth(caller);
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    switch (getGroupMetadataFor(conversation_id)) {
      case null { #Err("Group metadata not found") };
      case (?meta) {
        if (not meta.deleted) return #Err("Group is not deleted");
        let messageIds = messages.filter(func(m) = m.conversation_id == conversation_id).map(func(m) = m.id);
        let pollIds = polls.filter(func(p) = p.conversation_id == conversation_id).map(func(p) = p.id);
        groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
        mediaEvidenceRevision += 1;
        conversations := conversations.filter(func(c) = c.id != conversation_id);
        privateAdminThreads := privateAdminThreads.filter(func t = t.conversation != conversation_id);
        mediaEvidenceRevision += 1;
        replaceMessages(messages.filter(func(m) = m.conversation_id != conversation_id));
        receipts := receipts.filter(func(r) = r.conversation_id != conversation_id);
        unread := unread.filter(func(u) = u.conversation_id != conversation_id);
        groupRoles := groupRoles.filter(func(r) = r.conversation_id != conversation_id);
        joinRequests := joinRequests.filter(func(r) = r.conversation_id != conversation_id);
        polls := polls.filter(func(p) = p.conversation_id != conversation_id);
        pollVotes := pollVotes.filter(func(v) = not pollIds.any(func(id) = v.poll_id == id));
        mutePreferences := mutePreferences.filter(func(p) = p.conversation_id != conversation_id);
        dmLinks := dmLinks.filter(func(l) = l.conversation_id != conversation_id);
        forwardRecords := forwardRecords.filter(func(f) = f.to_conversation_id != conversation_id and f.from_conversation_id != conversation_id);
        mediaEvidenceRevision += 1;
        scheduledMessages := scheduledMessages.filter(func(s) = s.conversation_id != conversation_id);
        mediaEvidenceRevision += 1;
        attachmentMetadata := attachmentMetadata.filter(func(a) = a.conversation_id != conversation_id);
        reactions := reactions.filter(func(r) = not messageIds.any(func(id) = r.message_id == id));
        typingPings := typingPings.filter(func(t) = t.conversation_id != conversation_id);
        pinnedMessages := pinnedMessages.filter(func(p) = p.conversation_id != conversation_id);
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Admin listing of the DM-attachment restriction lists. The per-user set
  // stores principals directly; the per-club list returns full club settings.
  public query ({ caller }) func list_dm_attachments_disabled() : async { #Ok : [Principal]; #Err : Text } {
    denyLegacyAccountQuery();
    auth(caller);
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    #Ok(dmAttachmentsDisabled)
  };

  public query ({ caller }) func list_club_dm_settings() : async { #Ok : [Types.ClubDmSettings]; #Err : Text } {
    denyLegacyAccountQuery();
    auth(caller);
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    #Ok(clubDmSettings)
  };

  public shared ({ caller }) func request_join_group(conversation_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (findGroupMetadataIndex(conversation_id) == null) return #Err("Group metadata not found");
    if (isGroupDeleted(conversation_id)) return #Err("Group deleted");
    if (joinRequests.any(func(r) = r.conversation_id == conversation_id and r.user.equal(caller) and r.status == "pending")) return #Ok;
    joinRequests := joinRequests.filter(func(r) = not (r.conversation_id == conversation_id and r.user.equal(caller)));
    joinRequests := joinRequests.concat([{ conversation_id; user = caller; status = "pending"; created_at_ms = nowMs() }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func approve_join_request(conversation_id : Text, user : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not isGroupAdmin(caller, conversation_id)) return #Err("Group admin required");
    if (not joinRequests.any(func(r) = r.conversation_id == conversation_id and r.user.equal(user) and r.status == "pending")) return #Err("Join request not found");
    joinRequests := Array.map<Types.JoinRequest, Types.JoinRequest>(joinRequests, func(r) = if (r.conversation_id == conversation_id and r.user.equal(user)) { { r with status = "approved" } } else { r });
    switch (getGroupMetadataFor(conversation_id), findConversationIndex(conversation_id)) {
      case (?meta, ?ci) {
        if (not meta.members.any(func(p) = p.equal(user))) {
          let updated : Types.GroupMetadata = { meta with members = meta.members.concat([user]) };
          groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
          groupMetadata := groupMetadata.concat([updated]);
          groupRoles := groupRoles.concat([{ conversation_id; user; role = "member" }]);
        };
        let conv = conversations[ci];
        if (not conv.participants.any(func(p) = p.equal(user))) {
          mediaEvidenceRevision += 1;
          conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(pos) = if (pos == ci) { { conv with participants = conv.participants.concat([user]) } } else { conversations[pos] });
        };
      };
      case (_, _) {};
    };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Open-group discovery =====================
  func joinPolicyOf(conversation_id : Text) : { join_policy : Text; category : ?Text } {
    switch (groupJoinPolicies.find(func(p) = p.conversation_id == conversation_id)) {
      case (?p) { { join_policy = p.join_policy; category = p.category } };
      case null { { join_policy = "invite_only"; category = null } };
    }
  };

  func canManageGroupPolicy(caller : Principal, conversation_id : Text) : Bool {
    if (isGroupAdmin(caller, conversation_id)) return true;
    switch (getGroupMetadataFor(conversation_id)) {
      case (?m) { switch (m.club_id) { case (?c) { hasRole(caller, "club_admin", ?c, null) }; case null { false } } };
      case null { false };
    }
  };

  public shared ({ caller }) func set_group_join_policy(conversation_id : Text, join_policy : Text, category : ?Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (join_policy != "invite_only" and join_policy != "request_to_join" and join_policy != "open_to_club") return #Err("Invalid join policy");
    switch (category) { case (?c) { if (not valid(c)) return #Err("Invalid category") }; case null {} };
    if (findGroupMetadataIndex(conversation_id) == null) return #Err("Group metadata not found");
    if (not canManageGroupPolicy(caller, conversation_id)) return #Err("Group admin required");
    if (dmPiiAuthority != null and join_policy != "invite_only") {
      switch (conversations.find(func(c) = c.id == conversation_id)) {
        case (?c) {
          if (c.team_id == null and requiresClubMembership(c) and inferConversationKind(c) == "group") {
            await* requireClubChatPro(caller, c.club_id);
            await* requireChatAccess(caller, conversation_id);
            if (convFenced(conversation_id) or not canManageGroupPolicy(caller, conversation_id)) return #Err("Group authorization changed");
          };
        };
        case null {};
      };
    };
    groupJoinPolicies := groupJoinPolicies.filter(func(p) = p.conversation_id != conversation_id);
    groupJoinPolicies := groupJoinPolicies.concat([{ conversation_id; join_policy; category }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func get_group_join_policy(conversation_id : Text) : async { join_policy : Text; category : ?Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    joinPolicyOf(conversation_id)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Club-level groups (no team) a club member may discover: open_to_club or
  // request_to_join, not deleted.
  public shared ({ caller }) func list_open_groups(club_id : Text) : async { #Ok : [{ summary : Types.GroupSummary; join_policy : Text; category : ?Text; requested : Bool }]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatClubMember(caller, club_id);
    if (not valid(club_id)) return #Err("Invalid club id");
    var out : [{ summary : Types.GroupSummary; join_policy : Text; category : ?Text; requested : Bool }] = [];
    for (m in groupMetadata.values()) {
      if (m.club_id == ?club_id and m.team_id == null and not m.deleted) {
        let p = joinPolicyOf(m.conversation_id);
        if (p.join_policy != "invite_only") {
          let requested = joinRequests.any(func(r) = r.conversation_id == m.conversation_id and r.user.equal(caller) and r.status == "pending");
          out := out.concat([{ summary = toGroupSummary(caller, m); join_policy = p.join_policy; category = p.category; requested }]);
        };
      };
    };
    #Ok(out)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func join_open_group(conversation_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (joinPolicyOf(conversation_id).join_policy != "open_to_club") return #Err("Group is not open");
    switch (getGroupMetadataFor(conversation_id), findConversationIndex(conversation_id)) {
      case (?meta, ?ci) {
        if (meta.deleted) return #Err("Group deleted");
        let club = switch (meta.club_id) { case (?c) c; case null { return #Err("Not a club group") } };
        // requireChatAccess above verified live club membership for the
        // conversation's club; the group must belong to that same club.
        if (conversations[ci].club_id != club or not requiresClubMembership(conversations[ci])) return #Err("Club access forbidden");
        if (not meta.members.any(func(p) = p.equal(caller))) {
          if (meta.members.size() >= GROUP_MEMBER_LIMIT) return #Err("Group is full");
          let updated : Types.GroupMetadata = { meta with members = meta.members.concat([caller]) };
          groupMetadata := groupMetadata.filter(func(m) = m.conversation_id != conversation_id);
          groupMetadata := groupMetadata.concat([updated]);
          groupRoles := groupRoles.concat([{ conversation_id; user = caller; role = "member" }]);
        };
        let conv = conversations[ci];
        if (not conv.participants.any(func(p) = p.equal(caller))) {
          mediaEvidenceRevision += 1;
          conversations := Array.tabulate<Types.Conversation>(conversations.size(), func(pos) = if (pos == ci) { { conv with participants = conv.participants.concat([caller]) } } else { conversations[pos] });
        };
        #Ok
      };
      case (_, _) { #Err("Group not found") };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func reject_join_request(conversation_id : Text, user : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not isGroupAdmin(caller, conversation_id)) return #Err("Group admin required");
    joinRequests := Array.map<Types.JoinRequest, Types.JoinRequest>(joinRequests, func(r) = if (r.conversation_id == conversation_id and r.user.equal(user)) { { r with status = "rejected" } } else { r });
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_join_requests(conversation_id : Text) : async { #Ok : [Types.JoinRequest]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not isGroupAdmin(caller, conversation_id)) return #Err("Group admin required");
    #Ok(joinRequests.filter(func(r) = r.conversation_id == conversation_id))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Polls =====================

  func findPollIndex(poll_id : Text) : ?Nat {
    var idx = 0;
    for (p in polls.values()) { if (p.id == poll_id) { return ?idx }; idx += 1 };
    null
  };

  public shared ({ caller }) func create_poll(conversation_id : Text, message_id : ?Text, question : Text, options : [Text]) : async { #Ok : Types.Poll; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (options.size() < 2 or options.size() > 10) return #Err("Invalid poll");
    if (options.any(func(o) = not valid(o))) return #Err("Invalid poll option");
    if (encryptedSharedThread(conversation_id)) {
      let ?epoch = ThreadVetKeys.epoch(question) else return #Err("Encrypted poll required");
      if (not Text.startsWith(options[0], #text "sealed:") or epoch != (await* threadEpoch(caller, conversation_id, true, true))) return #Err("Invalid encrypted poll");
      for (i in options.keys()) {
        if (i > 0 and options[i] != Nat.toText(i)) return #Err("Invalid encrypted poll options");
      };
    } else if (not valid(question)) return #Err("Invalid poll");
    let poll : Types.Poll = {
      id = "poll-" # conversation_id # "-" # Nat.toText(polls.size() + 1);
      conversation_id; message_id; question; options; creator = caller; closed = false; created_at_ms = nowMs();
    };
    polls := polls.concat([poll]);
    #Ok(poll)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func vote_poll(poll_id : Text, option_index : Nat32) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requirePollChatAccess(caller, poll_id);
    auth(caller);
    switch (findPollIndex(poll_id)) {
      case null { #Err("Poll not found") };
      case (?i) {
        let poll = polls[i];
        if (poll.closed) return #Err("Poll closed");
        if (not canAccessConversation(caller, poll.conversation_id)) return #Err("Conversation access forbidden");
        if (Nat32.toNat(option_index) >= poll.options.size()) return #Err("Invalid option");
        pollVotes := pollVotes.filter(func(v) = not (v.poll_id == poll_id and v.user.equal(caller)));
        pollVotes := pollVotes.concat([{ poll_id; user = caller; option_index }]);
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func close_poll(poll_id : Text) : async { #Ok : Types.Poll; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requirePollChatAccess(caller, poll_id);
    auth(caller);
    switch (findPollIndex(poll_id)) {
      case null { #Err("Poll not found") };
      case (?i) {
        let poll = polls[i];
        if (not poll.creator.equal(caller) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Poll close forbidden");
        let updated = { poll with closed = true };
        polls := Array.tabulate<Types.Poll>(polls.size(), func(pos) = if (pos == i) updated else polls[pos]);
        #Ok(updated)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Same gating as close_poll: poll creator, governor, or app_admin. Removes
  // the poll and every vote cast on it.
  public shared ({ caller }) func delete_poll(poll_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requirePollChatAccess(caller, poll_id);
    auth(caller);
    switch (findPollIndex(poll_id)) {
      case null { #Err("Poll not found") };
      case (?i) {
        let poll = polls[i];
        if (not poll.creator.equal(caller) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Poll delete forbidden");
        polls := polls.filter(func(p) = p.id != poll_id);
        pollVotes := pollVotes.filter(func(v) = v.poll_id != poll_id);
        #Ok
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Counts and votes for one poll. Shared by get_poll_results and the
  // open_conversation bundle so both return identical results.
  func pollResultsFor(poll : Types.Poll) : Types.PollResults {
    var counts = Array.repeat<Nat32>(0, poll.options.size());
    var total : Nat32 = 0;
    for (v in pollVotes.values()) {
      if (v.poll_id == poll.id) {
        let idx = Nat32.toNat(v.option_index);
        if (idx < counts.size()) {
          counts := Array.tabulate<Nat32>(counts.size(), func(pos) = if (pos == idx) counts[pos] + 1 else counts[pos]);
          total += 1;
        };
      };
    };
    { poll; counts; total_votes = total; votes = ?pollVotes.filter(func(v) = v.poll_id == poll.id and Nat32.toNat(v.option_index) < poll.options.size()) }
  };

  public shared ({ caller }) func get_poll_results(poll_id : Text) : async { #Ok : Types.PollResults; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    await* requirePollChatAccess(caller, poll_id);
    denyLegacyAccountQuery();
    switch (findPollIndex(poll_id)) {
      case null { #Err("Poll not found") };
      case (?i) {
        let poll = polls[i];
        if (not canAccessConversation(caller, poll.conversation_id)) return #Err("Conversation access forbidden");
        #Ok(pollResultsFor(poll))
      };
    }
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Mute preferences (storage only) =====================

  public shared ({ caller }) func set_mute_preference(conversation_id : Text, muted : Bool) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    mutePreferences := mutePreferences.filter(func(m) = not (m.user.equal(caller) and m.conversation_id == conversation_id));
    mutePreferences := mutePreferences.concat([{ user = caller; conversation_id; muted }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ---- Batched reads (same visibility as the single-id queries; capped) ----
  public query ({ caller }) func get_mute_preferences(conversation_ids : [Text]) : async { #Ok : [(Text, Bool)]; #Err : Text } {
    denyLegacyAccountQuery();
    if (conversation_ids.size() > 300) return #Err("Too many ids");
    if (caller.equal(Principal.anonymous())) return #Ok(Array.map<Text, (Text, Bool)>(conversation_ids, func(id) = (id, false)));
    #Ok(Array.map<Text, (Text, Bool)>(conversation_ids, func(id) {
      var muted = false;
      for (m in mutePreferences.values()) {
        if (m.user.equal(caller) and m.conversation_id == id) { muted := m.muted };
      };
      (id, muted)
    }))
  };

  public shared ({ caller }) func get_group_metadata_multi(conversation_ids : [Text]) : async { #Ok : [Types.GroupMetadata]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (conversation_ids.size() > 300) return #Err("Too many ids");
    var out : [Types.GroupMetadata] = [];
    for (id in conversation_ids.values()) {
      await* requireChatAccess(caller, id);
      if (canReadTeamMessages(caller, id) or canAccessConversation(caller, id)) {
        switch (getGroupMetadataForRead(id)) { case (?meta) { out := out.concat([meta]) }; case null {} };
      };
    };
    #Ok(out)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_groups_by_clubs(club_ids : [Text]) : async { #Ok : [Types.GroupSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (club_ids.size() > 200) return #Err("Too many ids");
    await* requireChatClubMembers(caller, club_ids);
    let allowed = club_ids.filter(func(c) = valid(c));
    let matches = groupMetadata.filter(func(m) =
      m.team_id == null and not m.deleted and (switch (m.club_id) { case (?c) allowed.any(func(a) = a == c); case null false })
    );
    #Ok(Array.map<Types.GroupMetadata, Types.GroupSummary>(matches, func(m) = toGroupSummary(caller, m)))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func get_mute_preference(conversation_id : Text) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return false;
    for (m in mutePreferences.values()) {
      if (m.user.equal(caller) and m.conversation_id == conversation_id) { return m.muted };
    };
    false
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Deterministic DM create/lookup =====================

  public shared ({ caller }) func get_or_create_dm(other : Principal) : async { #Ok : Types.Conversation; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (prodDm and not dmConfigured) return #Err("Encrypted DM is unavailable");
    await admitAccount(caller);
    auth(caller);
    if (other.equal(Principal.anonymous()) or other.equal(caller)) return #Err("Invalid DM target");
    if (dmPiiAuthority != null) {
      await admitAccount(other);
      if (removalReceiver.denied(caller) or removalReceiver.denied(other)) return #Err("Account access changed");
    };
    if (isBlockedPair(caller, other)) return #Err("Direct message blocked");
    switch (await* proDmDenial(caller, other)) {
      case (?reason) return #Err(reason);
      case null {};
    };
    let aText = Principal.toText(caller);
    let bText = Principal.toText(other);
    let (loP, hiP) = if (aText < bText) { (caller, other) } else { (other, caller) };
    for (link in dmLinks.values()) {
      if (link.a != loP or link.b != hiP) continue;
      if (dmConfigured) {
        if (convFenced(link.conversation_id)) return #Err("Conversation is temporarily locked");
        if (retainedProdDm(link.conversation_id)) continue;
        // Imports and older deletion paths can leave a link whose conversation
        // is no longer an eligible encrypted DM. Start a fresh scope without
        // reviving the old audience or its history.
        let ?current = dmPair(caller, link.conversation_id) else continue;
        if (current.participants.any(func p = p == other)) return #Ok(current);
      } else {
        let ?current = conversations.find(func c = c.id == link.conversation_id) else continue;
        return #Ok(current);
      }
    };
    let conversation : Types.Conversation = {
      id = allocateDirectConversationId();
      club_id = "dm"; team_id = null; participants = [loP, hiP]; next_sequence = 1;
    };
    mediaEvidenceRevision += 1;
    conversations := conversations.concat([conversation]);
    dmLinks := dmLinks.concat([{ a = loP; b = hiP; conversation_id = conversation.id }]);
    #Ok(conversation)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Forward message =====================

  public shared ({ caller }) func forward_message(message_id : Text, to_conversation_id : Text) : async { #Ok : Types.Message; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireMessageChatAccess(caller, message_id);
    if (msgFenced(message_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    await* requireChatAccess(caller, to_conversation_id);
    var original : ?Types.Message = null;
    for (m in messages.values()) { if (m.id == message_id) { original := ?m } };
    switch (original) {
      case null { #Err("Message not found") };
      case (?orig) {
        if (not canReadTeamMessages(caller, orig.conversation_id) and not canAccessConversation(caller, orig.conversation_id)) return #Err("Source conversation access forbidden");
        if (not canAccessConversation(caller, to_conversation_id)) return #Err("Target conversation access forbidden");
        switch (findConversationIndex(to_conversation_id)) {
          case null { #Err("Target conversation not found") };
          case (?ci) {
            let key = "fwd-" # message_id # "-" # to_conversation_id;
            for (m in messages.values()) {
              if (m.conversation_id == to_conversation_id and m.idempotency_key == key) { return #Ok(m) };
            };
            await* requireMessageChatAccess(caller, message_id);
            if (not canReadTeamMessages(caller, orig.conversation_id)) return #Err("Source conversation access forbidden");
            if (sealedThreadBody(orig.conversation_id, orig.body) or encryptedSharedThread(to_conversation_id)) return #Err("Forward with the encrypted client");
            let posted = switch (await* sendAs(caller, to_conversation_id, orig.body, key, orig.attachment, null, [], [])) {
              case (#Err(e)) return #Err(e); case (#Ok(m)) m;
            };
            forwardRecords := forwardRecords.concat([{ message_id = posted.id; to_conversation_id; from_conversation_id = orig.conversation_id; from_message_id = orig.id; original_sender = orig.sender }]);
            #Ok(posted)
          };
        }
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Scheduled messages & attachment metadata =====================

  transient let SCHEDULED_MESSAGE_LIMIT_PER_CONVERSATION = 200;

  public shared ({ caller }) func register_scheduled_message(conversation_id : Text, body : Text, scheduled_at_ms : Nat64) : async { #Ok : Types.ScheduledMessage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (dmPiiAuthority != null and conversations.any(func c = c.id == conversation_id and c.club_id == "dm" and c.team_id == null))
      return #Err("Encrypted DMs cannot be scheduled");
    switch (conversations.find(func c = c.id == conversation_id and inferConversationKind(c) == "direct")) {
      case (?conversation) {
        switch (await* directWriteDenial(caller, conversation)) {
          case (?reason) return #Err(reason);
          case null {};
        };
      };
      case null {};
    };
    if (encryptedSharedThread(conversation_id)) return #Err("Use the encrypted schedule workflow");
    if (not validBody(body)) return #Err("Invalid message body");
    if (scheduledMessages.filter(func(r) = r.conversation_id == conversation_id).size() >= SCHEDULED_MESSAGE_LIMIT_PER_CONVERSATION) {
      return #Err("Scheduled message limit reached: at most " # Nat.toText(SCHEDULED_MESSAGE_LIMIT_PER_CONVERSATION) # " per conversation");
    };
    let rec : Types.ScheduledMessage = {
      id = "sched-" # conversation_id # "-" # Nat.toText(scheduledMessages.size() + 1);
      conversation_id; sender = caller; body; scheduled_at_ms; replayed_at_ms = null; replayed_message_id = null;
    };
    mediaEvidenceRevision += 1;
    scheduledMessages := scheduledMessages.concat([rec]);
    #Ok(rec)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func replay_scheduled_message(id : Text) : async { #Ok : Types.ScheduledMessage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (msgFenced(id) or convFenced(id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    var found_idx : ?Nat = null;
    var idx = 0;
    for (r in scheduledMessages.values()) { if (r.id == id) { found_idx := ?idx }; idx += 1 };
    switch (found_idx) {
      case null { #Err("Scheduled message not found") };
      case (?i) {
        let captured = scheduledMessages[i];
        await admitAccount(captured.sender);
        let freshIndex = switch (scheduledMessages.findIndex(func(r) = r.id == id)) { case null return #Err("Scheduled message not found"); case (?n) n };
        let rec = scheduledMessages[freshIndex];
        if (rec != captured) return #Err("Scheduled message changed");
        await* requireChatAccess(rec.sender, rec.conversation_id);
        if (not canAccessConversation(rec.sender, rec.conversation_id)) return #Err("Conversation access forbidden");
        if (rec.replayed_at_ms != null) return #Ok(rec);
        if (not rec.sender.equal(caller) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Replay forbidden");
        switch (findConversationIndex(rec.conversation_id)) {
          case null { #Err("Conversation not found") };
          case (?ci) {
            let posted = switch (await* sendAs(rec.sender, rec.conversation_id, rec.body, "sched-" # rec.id, null, null, [], [])) {
              case (#Err(e)) return #Err(e); case (#Ok(m)) m;
            };
            let updated = { rec with replayed_at_ms = ?nowMs(); replayed_message_id = ?posted.id };
            mediaEvidenceRevision += 1;
            scheduledMessages := Array.tabulate<Types.ScheduledMessage>(scheduledMessages.size(), func(pos) = if (scheduledMessages[pos].id == id) updated else scheduledMessages[pos]);
            #Ok(updated)
          };
        }
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  transient let ATTACHMENT_METADATA_LIMIT_PER_CONVERSATION = 1000;

  public shared ({ caller }) func register_attachment_metadata(conversation_id : Text, message_id : ?Text, kind : Text, ref_id : Text, url : ?Text, size_bytes : ?Nat64) : async { #Ok : Types.AttachmentMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (not validAttachment({ kind; ref_id; url })) return #Err("Invalid attachment metadata");
    if (attachmentMetadata.filter(func(a) = a.conversation_id == conversation_id).size() >= ATTACHMENT_METADATA_LIMIT_PER_CONVERSATION) {
      return #Err("Attachment limit reached: at most " # Nat.toText(ATTACHMENT_METADATA_LIMIT_PER_CONVERSATION) # " per conversation");
    };
    let rec : Types.AttachmentMetadata = {
      id = "att-" # conversation_id # "-" # Nat.toText(attachmentMetadata.size() + 1);
      conversation_id; message_id; kind; ref_id; url; size_bytes; uploader = caller; created_at_ms = nowMs();
    };
    mediaEvidenceRevision += 1;
    attachmentMetadata := attachmentMetadata.concat([rec]);
    #Ok(rec)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Reactions & chat catch-up / recap =====================

  public shared ({ caller }) func toggle_reaction(message_id : Text, emoji : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireMessageChatAccess(caller, message_id);
    if (msgFenced(message_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    switch (messages.find(func(m) = m.id == message_id)) {
      case null return #Err("Message not found");
      case (?m) {
        if (not messageVisible(caller, m)) return #Err("Message not found");
        if (not canReadTeamMessages(caller, m.conversation_id) and not canAccessConversation(caller, m.conversation_id)) return #Err("Conversation access forbidden");
        if (encryptedSharedThread(m.conversation_id)) {
          let epoch = await* threadEpoch(caller, m.conversation_id, true, true);
          if (emoji != "ignite-thread-remove-v1" and (ThreadVetKeys.epoch(emoji) != ?epoch or emoji.size() > 900))
            return #Err("Encrypted reaction required");
          if (not messages.any(func row = row.id == message_id and row.conversation_id == m.conversation_id)) return #Err("Message moved");
          reactions := reactions.filter(func row = not (row.message_id == message_id and row.user == caller));
          if (emoji != "ignite-thread-remove-v1") {
            reactions := reactions.concat([{ message_id; user = caller; emoji }]);
            ignore notifyMessageReaction(m.conversation_id, m.id, m.id, m.sender, caller);
          };
          mediaEvidenceRevision += 1;
          ignore fanOutWsReactionPoke(message_id);
          return #Ok;
        };
      };
    };
    if (not valid(emoji)) return #Err("Invalid reaction");
    if (reactions.any(func(r) = r.message_id == message_id and r.user.equal(caller) and r.emoji == emoji)) {
      reactions := reactions.filter(func(r) = not (r.message_id == message_id and r.user.equal(caller) and r.emoji == emoji));
    } else {
      reactions := reactions.concat([{ message_id; user = caller; emoji }]);
      switch (messages.find(func(row) = row.id == message_id)) {
        case (?row) { ignore notifyMessageReaction(row.conversation_id, row.id, row.id, row.sender, caller) };
        case null {};
      };
    };
    mediaEvidenceRevision += 1;
    ignore fanOutWsReactionPoke(message_id);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Realtime pokes (IC WebSocket) =====================
  // The four standard gateway-facing methods the IC WebSocket gateway
  // requires. All state and authorization live in the SDK; the app layer
  // only ever sends poke messages (Types.WsAppMessage).

  public shared ({ caller }) func ws_open(args : IcWebSocketCdk.CanisterWsOpenArguments) : async IcWebSocketCdk.CanisterWsOpenResult {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    await ws.ws_open(caller, args);
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func ws_close(args : IcWebSocketCdk.CanisterWsCloseArguments) : async IcWebSocketCdk.CanisterWsCloseResult {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    await ws.ws_close(caller, args);
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func ws_message(args : IcWebSocketCdk.CanisterWsMessageArguments, msg_type : ?Types.WsAppMessage) : async IcWebSocketCdk.CanisterWsMessageResult {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    await ws.ws_message(caller, args, msg_type);
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  /// Location-only lookup for group routing: which club owns this chat, if
  /// it lives in this canister. Participants only; null when not held here.
  public shared ({ caller }) func read_conversation_club(conversation_id : Text) : async { #Ok : ?Text; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (Principal.isAnonymous(caller)) return #Err("Sign in required");
    switch (findConversationIndex(conversation_id)) {
      case null { #Ok(null) };
      case (?i) { if (not canAccessConversation(caller, conversation_id)) #Err("Forbidden") else #Ok(?conversations[i].club_id) };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared query ({ caller }) func ws_get_messages(args : IcWebSocketCdk.CanisterWsGetMessagesArguments) : async IcWebSocketCdk.CanisterWsGetMessagesResult {
    ws.ws_get_messages(caller, args);
  };

  func reactionsSummaryFor(message_id : Text) : [Types.ReactionSummary] {
    var summary : [Types.ReactionSummary] = [];
    for (r in reactions.values()) {
      if (r.message_id == message_id) {
        var found = false;
        summary := Array.map<Types.ReactionSummary, Types.ReactionSummary>(summary, func(s) = if (s.emoji == r.emoji) { found := true; { s with count = s.count + 1 } } else { s });
        if (not found) { summary := summary.concat([{ emoji = r.emoji; count = 1 : Nat32 }]) };
      };
    };
    summary
  };

  public shared ({ caller }) func messages_since(conversation_id : Text, since_ms : Nat64) : async { #Ok : [Types.MessageWithReactions]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    var result : [Types.MessageWithReactions] = [];
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and m.created_at_ms > since_ms and result.size() < 200) {
        result := result.concat([{ message = m; reactions = reactionsSummaryFor(m.id) }]);
      };
    };
    #Ok(result)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Per-club DM settings =====================

  // Serve only the paired membership authority. Each returned club has DMs
  // enabled, with its currently configured sender roles.
  public shared ({ caller }) func read_pro_dm_settings(clubs : [Text]) : async [(Text, [Text])] {
    if (caller.isAnonymous() or clubDomainCanister != ?caller or clubs.size() > 75)
      throw Error.reject("Trusted club authority required");
    clubs.values().filterMap(func (club : Text) : ?(Text, [Text]) {
      if (isFenced(club)) return null;
      let setting = clubDmSettings.find(func row = row.club_id == club) ?? defaultClubDmSettings(club);
      if (setting.dm_disabled) null else ?(club, setting.allowed_roles)
    }).toArray()
  };

  func defaultClubDmSettings(club_id : Text) : Types.ClubDmSettings {
    { club_id; dm_disabled = false; attachments_disabled = false; allowed_roles = ["app_admin", "club_admin", "team_admin"]; force_disable_previews = false; ai_catch_up_enabled = true }
  };

  func requireClubAdmin(caller : Principal, club_id : Text) : ?Text {
    if (not isGovernor(caller) and not hasRole(caller, "app_admin", null, null) and not hasRole(caller, "club_admin", ?club_id, null)) return ?"Club admin required";
    if (not valid(club_id)) return ?"Invalid club";
    null
  };

  // Local roles are only governor-granted; club admins live on club_domain.
  // Fall back to the authoritative club_domain admin list (fail-closed if unset).
  func requireClubAdminLive(caller : Principal, club_id : Text) : async ?Text {
    if (removalReceiver.denied(caller)) return ?"Account removal fenced";
    switch (requireClubAdmin(caller, club_id)) {
      case null { return null };
      case (?e) {
        if (not valid(club_id)) return ?e;
        switch (await clubDomainRef()) {
          case null { ?e };
          case (?cd) {
            let admins = try { await cd.list_club_admins(club_id) } catch (_) { [] };
            if (removalReceiver.denied(caller)) return ?"Account removal fenced";
            if (admins.any(func(p : Principal) : Bool = p.equal(caller))) null else {
              let appAdmin = try { if (accountAdmissionEnabled) await cd.read_account_is_app_admin(caller) else await cd.is_app_admin(caller) } catch (_) { false };
              if (removalReceiver.denied(caller)) return ?"Account removal fenced";
              if (appAdmin) null else ?e
            }
          };
        }
      };
    }
  };

  public shared ({ caller }) func set_club_dm_settings(club_id : Text, dm_disabled : Bool, attachments_disabled : Bool) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let configured = clubDomainCanister;
    switch (await requireClubAdminLive(caller, club_id)) { case (?e) return #Err(e); case null {} };
    await admitAccount(caller);
    if (configured != clubDomainCanister or isFenced(club_id)) return #Err("Club authorization changed");
    let existing = defaultClubDmSettings(club_id);
    let current = switch (clubDmSettings.find(func(s) = s.club_id == club_id)) { case (?s) s; case null existing };
    clubDmSettings := clubDmSettings.filter(func(s) = s.club_id != club_id);
    clubDmSettings := clubDmSettings.concat([{ current with club_id; dm_disabled; attachments_disabled }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func set_club_dm_allowed_roles(club_id : Text, allowed_roles : [Text]) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let configured = clubDomainCanister;
    switch (await requireClubAdminLive(caller, club_id)) { case (?e) return #Err(e); case null {} };
    await admitAccount(caller);
    if (configured != clubDomainCanister or isFenced(club_id)) return #Err("Club authorization changed");
    let current = switch (clubDmSettings.find(func(s) = s.club_id == club_id)) { case (?s) s; case null defaultClubDmSettings(club_id) };
    clubDmSettings := clubDmSettings.filter(func(s) = s.club_id != club_id);
    clubDmSettings := clubDmSettings.concat([{ current with club_id; allowed_roles }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func set_club_message_privacy(club_id : Text, force_disable_previews : Bool) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let configured = clubDomainCanister;
    switch (await requireClubAdminLive(caller, club_id)) { case (?e) return #Err(e); case null {} };
    await admitAccount(caller);
    if (configured != clubDomainCanister or isFenced(club_id)) return #Err("Club authorization changed");
    let current = switch (clubDmSettings.find(func(s) = s.club_id == club_id)) { case (?s) s; case null defaultClubDmSettings(club_id) };
    clubDmSettings := clubDmSettings.filter(func(s) = s.club_id != club_id);
    clubDmSettings := clubDmSettings.concat([{ current with club_id; force_disable_previews }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func set_club_ai_catch_up(club_id : Text, ai_catch_up_enabled : Bool) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let configured = clubDomainCanister;
    switch (await requireClubAdminLive(caller, club_id)) { case (?e) return #Err(e); case null {} };
    await admitAccount(caller);
    if (configured != clubDomainCanister or isFenced(club_id)) return #Err("Club authorization changed");
    let current = switch (clubDmSettings.find(func(s) = s.club_id == club_id)) { case (?s) s; case null defaultClubDmSettings(club_id) };
    clubDmSettings := clubDmSettings.filter(func(s) = s.club_id != club_id);
    clubDmSettings := clubDmSettings.concat([{ current with club_id; ai_catch_up_enabled }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Club-admin bulk opt-in for an explicit member list. The app reads the
  // roster from club_domain (the membership source of truth) and passes the
  // principals; every one is re-verified here through read_has_club_membership
  // before any write, so the list cannot reach people outside the club. The
  // local clubMemberships mirror is never populated, which is why
  // enable_ai_catch_up_for_all_members always reported 0.
  public shared ({ caller }) func enable_ai_catch_up_for_members(club_id : Text, users : [Principal]) : async { #Ok : Nat32; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (not valid(club_id)) return #Err("Invalid club id");
    if (users.size() > 200) return #Err("Too many members in one request");
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let configured = clubDomainCanister;
    switch (await requireClubAdminLive(caller, club_id)) { case (?e) return #Err(e); case null {} };
    let ?cd = configured else return #Err("Club membership authority unavailable; nothing was changed");
    var unique : [Principal] = [];
    for (u in users.values()) {
      if (not u.isAnonymous() and not unique.any(func(x) = x.equal(u))) unique := unique.concat([u]);
    };
    let authority : actor { read_has_club_membership : shared (Principal, Text) -> async Bool } = actor(cd.toText());
    let pending = List.empty<(Principal, async Bool)>();
    for (u in unique.values()) { List.add(pending, (u, (with timeout = 10) authority.read_has_club_membership(u, club_id))) };
    var verified : [Principal] = [];
    var unavailable = false;
    for ((u, call) in List.values(pending)) {
      let member = try { await call } catch (_) { unavailable := true; false };
      if (member) verified := verified.concat([u]);
    };
    if (unavailable) return #Err("Club membership authority unavailable; nothing was changed");
    await admitAccount(caller);
    if (configured != clubDomainCanister or isFenced(club_id) or removalReceiver.denied(caller)) return #Err("Club authorization changed");
    var count : Nat32 = 0;
    for (u in verified.values()) {
      if (not removalReceiver.denied(u)) {
        switch (userMessagingSettings.find(func(s) = s.user.equal(u))) {
          case (?s) {
            if (not s.ai_catchup_enabled) {
              userMessagingSettings := userMessagingSettings.filter(func(x) = not x.user.equal(u));
              userMessagingSettings := userMessagingSettings.concat([{ s with ai_catchup_enabled = true }]);
              count += 1;
            };
          };
          case null {
            userMessagingSettings := userMessagingSettings.concat([{ user = u; hide_message_preview = false; ai_catchup_enabled = true }]);
            count += 1;
          };
        };
      };
    };
    #Ok(count)

    } finally { removalReceiver.leave(caller) };

    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func enable_ai_catch_up_for_all_members(club_id : Text) : async { #Ok : Nat32; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (isFenced(club_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    let configured = clubDomainCanister;
    switch (await requireClubAdminLive(caller, club_id)) { case (?e) return #Err(e); case null {} };
    await admitAccount(caller);
    if (configured != clubDomainCanister or isFenced(club_id)) return #Err("Club authorization changed");
    var count : Nat32 = 0;
    for (m in clubMemberships.values()) {
      if (m.club_id == club_id) {
        let already = userMessagingSettings.find(func(s) = s.user.equal(m.user));
        switch (already) {
          case (?s) {
            if (not s.ai_catchup_enabled) {
              userMessagingSettings := userMessagingSettings.filter(func(x) = not x.user.equal(m.user));
              userMessagingSettings := userMessagingSettings.concat([{ s with ai_catchup_enabled = true }]);
              count += 1;
            };
          };
          case null {
            userMessagingSettings := userMessagingSettings.concat([{ user = m.user; hide_message_preview = false; ai_catchup_enabled = true }]);
            count += 1;
          };
        };
      };
    };
    #Ok(count)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public query func get_club_dm_settings(club_id : Text) : async Types.ClubDmSettings {
    for (s in clubDmSettings.values()) { if (s.club_id == club_id) { return s } };
    defaultClubDmSettings(club_id)
  };

  // ===================== Per-user messaging settings =====================

  public shared ({ caller }) func set_user_messaging_settings(hide_message_preview : Bool, ai_catchup_enabled : Bool) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    userMessagingSettings := userMessagingSettings.filter(func(s) = not s.user.equal(caller));
    userMessagingSettings := userMessagingSettings.concat([{ user = caller; hide_message_preview; ai_catchup_enabled }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public query ({ caller }) func get_user_messaging_settings() : async Types.UserMessagingSettings {
    denyLegacyAccountQuery();
    for (s in userMessagingSettings.values()) { if (s.user.equal(caller)) { return s } };
    { user = caller; hide_message_preview = false; ai_catchup_enabled = false }
  };

  // ===================== Per-club unread breakdown =====================

  public shared ({ caller }) func unread_count_by_club(principal : Principal) : async { #Ok : [Types.ClubUnreadSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (not caller.equal(principal) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Access forbidden");
    var result : [Types.ClubUnreadSummary] = [];
    for (conversation in conversations.values()) {
      let visible = try { await* requireChatAccess(principal, conversation.id); true } catch (_) { false };
      if (visible and conversation.participants.any(func(p) = p.equal(principal))) {
        let u = unreadFor(principal, conversation.id);
        if (u.count > 0) {
          var found = false;
          result := Array.map<Types.ClubUnreadSummary, Types.ClubUnreadSummary>(result, func(s) = if (s.club_id == conversation.club_id) { found := true; { s with count = s.count + u.count } } else { s });
          if (not found) { result := result.concat([{ club_id = conversation.club_id; count = u.count }]) };
        };
      };
    };
    #Ok(result)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Recent conversations rail =====================

  public shared ({ caller }) func recent_conversations(principal : Principal, limit : Nat16) : async { #Ok : [Types.RecentConversation]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (not caller.equal(principal) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid limit");
    var entries : [Types.RecentConversation] = [];
    for (conversation in conversations.values()) {
      let visible = try { await* requireChatAccess(principal, conversation.id); true } catch (_) { false };
      if (visible and conversationVisible(principal, conversation) and conversation.participants.any(func(p) = p.equal(principal)) and not isGroupDeleted(conversation.id)) {
        let lastSeq : Nat64 = latestVisibleSequence(principal, conversation.id);
        entries := entries.concat([{ conversation_id = conversation.id; kind = inferConversationKind(conversation); last_message_sequence = lastSeq; last_message_at_ms = null }]);
      };
    };
    let sorted = entries.sort(func(a, b) = Nat64.compare(b.last_message_sequence, a.last_message_sequence));
    let take = if (sorted.size() < Nat16.toNat(limit)) sorted.size() else Nat16.toNat(limit);
    #Ok(Array.tabulate<Types.RecentConversation>(take, func(i) = sorted[i]))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== AI chat recap (HTTPS outcall) =====================
  // The recap is generated by an external AI endpoint configured by the
  // governor. The api_key lives in canister state, which node providers can
  // read — only ever store a scoped/limited key here.

  public shared ({ caller }) func set_recap_config(config : ?Types.RecapConfig) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor only");
    switch (config) {
      case (?c) {
        if (not Text.startsWith(c.endpoint_url, #text "https://") or c.endpoint_url.size() > 2048) return #Err("Endpoint must be a public https:// URL");
        if (c.api_key == "" or c.model == "") return #Err("Invalid recap config");
      };
      case null {};
    };
    recapConfig := config;
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Transform for the recap outcall: strip all response headers. In
  // non-replicated mode a transform is not needed for consensus, but this
  // also keeps the candid-encoded output small against max_response_bytes.
  public query func recapTransform({
    context : Blob;
    response : IC.HttpRequestResult;
  }) : async IC.HttpRequestResult {
    { response with headers = [] };
  };

  func truncateText(t : Text, n : Nat) : Text {
    if (t.size() <= n) return t;
    let chars = Text.toArray(t);
    Text.fromArray(Array.tabulate<Char>(n, func(i) = chars[i]))
  };

  func jsonEscape(t : Text) : Text {
    var s = Text.replace(t, #text "\\", "\\\\");
    s := Text.replace(s, #text "\"", "\\\"");
    s := Text.replace(s, #text "\n", "\\n");
    s := Text.replace(s, #text "\r", "\\r");
    s := Text.replace(s, #text "\t", "\\t");
    s
  };

  // Minimal, tolerant extraction: returns the first JSON string value of
  // `key` ("summary" or "text"), or null if not found. Not a full parser —
  // the fallback in generate_chat_recap returns the raw body instead.
  func findJsonStringValue(body : Text, key : Text) : ?Text {
    let needle = "\"" # key # "\"";
    let parts = Text.toArray(body);
    let n = Text.toArray(needle);
    let size = parts.size();
    var i = 0;
    label search while (i + n.size() < size) {
      var matched = true;
      var j = 0;
      while (j < n.size()) {
        if (parts[i + j] != n[j]) { matched := false; j := n.size() } else { j += 1 };
      };
      if (matched) {
        // Find the opening quote of the value after the colon.
        var k = i + n.size();
        while (k < size and parts[k] != '\u{22}') {
          if (parts[k] == '}' or parts[k] == ',') { return null };
          k += 1;
        };
        if (k >= size) return null;
        k += 1;
        var value = "";
        var escaped = false;
        label read while (k < size) {
          let c = parts[k];
          if (escaped) {
            value := value # (switch (c) { case ('n') { "\n" }; case ('t') { "\t" }; case ('r') { "\r" }; case (_) { Text.fromArray([c]) } });
            escaped := false;
          } else if (c == '\\') {
            escaped := true;
          } else if (c == '\u{22}') {
            return ?value;
          } else {
            value := value # Text.fromArray([c]);
          };
          k += 1;
        };
        return null;
      };
      i += 1;
    };
    null
  };

  // Builds the transcript text for a conversation: newest messages first up
  // to ~80 messages / ~6000 chars, then reversed to chronological order for
  // the prompt (recency cap keeps the LLM call small and fast).
  func buildRecapTranscript(conversation_id : Text, since_ms : Nat64) : Text {
    let MAX_MESSAGES = 80;
    let MAX_CHARS = 6000;
    var picked : [Types.Message] = [];
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and m.created_at_ms > since_ms) {
        picked := picked.concat([m]);
      };
    };
    // Newest first, capped, then reversed back to chronological order.
    let sorted = picked.sort(func(a, b) = Nat64.compare(b.created_at_ms, a.created_at_ms));
    let cap = if (sorted.size() < MAX_MESSAGES) sorted.size() else MAX_MESSAGES;
    let newest = Array.tabulate<Types.Message>(cap, func(i) = sorted[i]);
    let chronological = Array.tabulate<Types.Message>(cap, func(i) = newest[cap - 1 - i]);
    var transcript = "";
    for (m in chronological.values()) {
      let line = Principal.toText(m.sender) # ": " # (if (sealedThreadBody(m.conversation_id, m.body)) "Encrypted message" else truncateText(m.body, 400)) # "\n";
      if (transcript.size() + line.size() <= MAX_CHARS) {
        transcript := transcript # line;
      };
    };
    transcript
  };

  // Caller must be a member of the conversation (reuses the same read-access
  // check as the rest of the messaging surface) and have AI catch-up enabled.
  func authorizeRecapCaller(caller : Principal, conversation_id : Text) : ?Text {
    if (not canReadTeamMessages(caller, conversation_id)) return ?"Conversation access forbidden";
    let settings = userMessagingSettings.find(func(s) = s.user.equal(caller));
    let catchupEnabled = switch (settings) { case (?s) { s.ai_catchup_enabled }; case null { false } };
    if (not catchupEnabled and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return ?"AI catch-up is disabled for this member";
    null
  };

  // Generates a chat recap for `scope_id` (a conversation id) from messages
  // stored on this canister since `since_ms` (defaults to 7 days back when
  // omitted). Uses DFINITY's free on-chain LLM canister — no HTTPS outcall,
  // no API key, no third-party data sharing.
  public shared ({ caller }) func generate_chat_recap(scope_id : Text, since_ms : ?Nat64) : async { #Ok : Text; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, scope_id);
    auth(caller);
    switch (authorizeRecapCaller(caller, scope_id)) {
      case (?err) { return #Err(err) };
      case null {};
    };
    if (not checkAndMarkRecapRateLimit(caller)) return #Err("Please wait a moment before requesting another recap");
    let SEVEN_DAYS_MS : Nat64 = 7 * 24 * 3600 * 1000;
    let effectiveSince = switch (since_ms) {
      case (?s) { s };
      case null { let now : Nat64 = nowMs(); if (now > SEVEN_DAYS_MS) (now - SEVEN_DAYS_MS) else (0 : Nat64) };
    };
    let transcript = buildRecapTranscript(scope_id, effectiveSince);
    if (transcript == "") return #Err("No new messages to recap");
    let result = await runRecapCompletion(transcript);
    await admitAccount(caller);
    await* requireChatAccess(caller, scope_id);
    switch (authorizeRecapCaller(caller, scope_id)) { case (?err) #Err(err); case null result }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Variant for scopes whose message bodies are client-encrypted (PII), where
  // this canister cannot read plaintext: the caller supplies an
  // already-decrypted transcript. Same membership + rate-limit gating as
  // generate_chat_recap.
  public shared ({ caller }) func summarize_transcript(scope_id : Text, transcript : Text) : async { #Ok : Text; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, scope_id);
    auth(caller);
    switch (authorizeRecapCaller(caller, scope_id)) {
      case (?err) { return #Err(err) };
      case null {};
    };
    if (transcript == "") return #Err("No new messages to recap");
    if (not checkAndMarkRecapRateLimit(caller)) return #Err("Please wait a moment before requesting another recap");
    let result = await runRecapCompletion(truncateText(transcript, 6000));
    await admitAccount(caller);
    await* requireChatAccess(caller, scope_id);
    switch (authorizeRecapCaller(caller, scope_id)) { case (?err) #Err(err); case null result }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Presence (online count) =====================

  // Record the caller's heartbeat. The frontend calls this on an interval;
  // online counts are derived at read time from last_seen_ms.
  public shared ({ caller }) func presence_heartbeat(platform : ?Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    let now = nowMs();
    presence := presence.filter(func(entry) = not entry.user.equal(caller));
    presence := presence.concat([{ user = caller; last_seen_ms = now; platform }]);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Every user with a heartbeat inside the 150-second online window. App
  // admin only — this is the OnlineUsersPage/OnlineUsersTab admin surface,
  // not something members should be able to enumerate.
  public query ({ caller }) func list_all_online_users() : async { #Ok : [Types.OnlineUser]; #Err : Text } {
    denyLegacyAccountQuery();
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("App admin required");
    let now = nowMs();
    let windowMs : Nat64 = 150_000;
    let online = presence.filter(func(entry) = entry.last_seen_ms + windowMs >= now);
    #Ok(online.map<Types.PresencePing, Types.OnlineUser>(func(entry) = { user = entry.user; last_seen_ms = entry.last_seen_ms; platform = entry.platform }))
  };

  // ===================== System messages (welcome DM) =====================

  // Governor-only: posts a message into the caller<->target DM, creating the
  // conversation if needed. Bypasses the block check — system announcements
  // (e.g. the post-signup welcome DM) must always deliver.
  public shared ({ caller }) func send_system_message(to_user : Principal, body : Text, idempotency_key : Text) : async { #Ok : Types.Message; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    if (dmPiiAuthority != null) return #Err("System notifications must use the notification queue");
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller)) return #Err("Governor required");
    if (to_user.equal(Principal.anonymous()) or to_user.equal(caller)) return #Err("Invalid DM target");
    if (body == "" or body.size() > 4000) return #Err("Invalid message body");
    if (not valid(idempotency_key)) return #Err("Invalid idempotency key");
    // Idempotent: a retried send returns the already-posted message.
    for (m in messages.values()) {
      if (m.sender.equal(caller) and m.idempotency_key == idempotency_key) {
        return #Ok(m);
      };
    };
    let aText = Principal.toText(caller);
    let bText = Principal.toText(to_user);
    let (loP, hiP) = if (aText < bText) { (caller, to_user) } else { (to_user, caller) };
    var conv_id : ?Text = null;
    for (link in dmLinks.values()) {
      if (link.a.equal(loP) and link.b.equal(hiP)) { conv_id := ?link.conversation_id };
    };
    switch (conv_id) {
      case null {
        let conversation : Types.Conversation = {
          id = allocateDirectConversationId();
          club_id = "dm"; team_id = null; participants = [loP, hiP]; next_sequence = 1;
        };
        mediaEvidenceRevision += 1;
        conversations := conversations.concat([conversation]);
        dmLinks := dmLinks.concat([{ a = loP; b = hiP; conversation_id = conversation.id }]);
        conv_id := ?conversation.id;
      };
      case (?_) {};
    };
    switch (findConversationIndex(switch (conv_id) { case (?id) id; case null return #Err("Conversation not found") })) {
      case null { #Err("Conversation not found") };
      case (?i) {
        let posted = postMessage(i, caller, body, idempotency_key, null, null);
        ignore fanOutChatNotify(posted);
        ignore fanOutWsPokeForMessage(posted);
        #Ok(posted)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Any authenticated caller may trigger their OWN post-signup welcome DM.
  // The sender is always the governor (the support identity) and the
  // idempotency key is derived from the caller, so it is safe to call on
  // every sign-in — only the first call posts a message.
  public shared ({ caller }) func send_welcome_message(body : Text) : async { #Ok : Types.Message; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (caller.equal(governor)) return #Err("Governor cannot welcome themselves");
    if (body == "" or body.size() > 4000) return #Err("Invalid message body");
    if (dmPiiAuthority != null) return #Err("Welcome messages are displayed by the client");
    let idempotency_key = "welcome:" # Principal.toText(caller);
    for (m in messages.values()) {
      if (m.idempotency_key == idempotency_key) {
        return #Ok(m);
      };
    };
    let aText = Principal.toText(governor);
    let bText = Principal.toText(caller);
    let (loP, hiP) = if (aText < bText) { (governor, caller) } else { (caller, governor) };
    var conv_id : ?Text = null;
    for (link in dmLinks.values()) {
      if (link.a.equal(loP) and link.b.equal(hiP)) { conv_id := ?link.conversation_id };
    };
    switch (conv_id) {
      case null {
        let conversation : Types.Conversation = {
          id = allocateDirectConversationId();
          club_id = "dm"; team_id = null; participants = [loP, hiP]; next_sequence = 1;
        };
        mediaEvidenceRevision += 1;
        conversations := conversations.concat([conversation]);
        dmLinks := dmLinks.concat([{ a = loP; b = hiP; conversation_id = conversation.id }]);
        conv_id := ?conversation.id;
      };
      case (?_) {};
    };
    switch (findConversationIndex(switch (conv_id) { case (?id) id; case null return #Err("Conversation not found") })) {
      case null { #Err("Conversation not found") };
      case (?i) {
        let posted = postMessage(i, governor, body, idempotency_key, null, null);
        ignore fanOutChatNotify(posted);
        ignore fanOutWsPokeForMessage(posted);
        #Ok(posted)
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Minimum app versions (force update) =====================

  // Public read: the native update prompt checks this before/without login.
  public query func get_minimum_app_versions() : async { #Ok : [(Text, Text)]; #Err : Text } {
    #Ok(minimumAppVersions)
  };

  public shared ({ caller }) func set_minimum_app_versions(versions : [(Text, Text)]) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not isGovernor(caller)) {
      switch (await clubDomainRef()) {
        case null { return #Err("club_domain canister not configured") };
        case (?cd) {
          let allowed = try { if (accountAdmissionEnabled) await cd.read_account_is_app_admin(caller) else await cd.is_app_admin(caller) } catch (_) { false };
          if (not allowed) return #Err("App admin required");
        };
      };
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    if (versions.size() > 16) return #Err("Too many platforms");
    for ((platform, version) in versions.values()) {
      if (not valid(platform) or not valid(version)) return #Err("Invalid version entry");
    };
    minimumAppVersions := versions;
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Link preview (HTTPS outcall) =====================

  // Extract the content attribute of <meta property="..."> / <title> from a
  // HTML page. Tolerant substring search, not a parser — misses just mean a
  // null field and the frontend falls back to a plain host card.
  func findMetaContent(body : Text, property : Text) : ?Text {
    let chars = Text.toArray(body);
    let needles = [
      Text.toArray("property=\"" # property # "\" content=\""),
      Text.toArray("name=\"" # property # "\" content=\""),
      Text.toArray("content=\""), // only used after a property/name hit below
    ];
    ignore needles;
    // Try both attribute orders: property-then-content and content-then-property.
    let pNeedles = [Text.toArray("property=\"" # property # "\""), Text.toArray("name=\"" # property # "\"")];
    let size = chars.size();
    for (pn in pNeedles.values()) {
      var i = 0;
      label outer while (i + pn.size() < size and i < 8192) {
        var matched = true;
        var j = 0;
        while (j < pn.size()) {
          if (chars[i + j] != pn[j]) { matched := false; j := pn.size() } else { j += 1 };
        };
        if (matched) {
          // Find the nearest content=" within this tag (bounded look-ahead).
          let cNeedle = Text.toArray("content=\"");
          var k = i + pn.size();
          let limit = if (i + 512 < size) { i + 512 } else { size };
          while (k + cNeedle.size() < limit) {
            var cMatched = true;
            var m = 0;
            while (m < cNeedle.size()) {
              if (chars[k + m] != cNeedle[m]) { cMatched := false; m := cNeedle.size() } else { m += 1 };
            };
            if (chars[k] == '>') { k := limit }; // left the tag without a hit
            if (cMatched) {
              var value = "";
              var p = k + cNeedle.size();
              label read while (p < size and value.size() < 500) {
                let c = chars[p];
                if (c == '\u{22}') { return ?value };
                value := value # Text.fromArray([c]);
                p += 1;
              };
              return null;
            };
            k += 1;
          };
        };
        i += 1;
      };
    };
    null
  };

  func findTitleTag(body : Text) : ?Text {
    let chars = Text.toArray(body);
    let open = Text.toArray("<title>");
    let close = Text.toArray("</title>");
    let size = chars.size();
    var i = 0;
    while (i + open.size() < size and i < 8192) {
      var matched = true;
      var j = 0;
      while (j < open.size()) {
        if (chars[i + j] != open[j]) { matched := false; j := open.size() } else { j += 1 };
      };
      if (matched) {
        var value = "";
        var p = i + open.size();
        label read while (p + close.size() <= size and value.size() < 500) {
          var isClose = true;
          var m = 0;
          while (m < close.size()) {
            if (chars[p + m] != close[m]) { isClose := false; m := close.size() } else { m += 1 };
          };
          if (isClose) { return ?value };
          value := value # Text.fromArray([chars[p]]);
          p += 1;
        };
        return null;
      };
      i += 1;
    };
    null
  };

  // Fetch a page and extract preview metadata. Any authenticated user may
  // call (chat link previews are a member feature); the URL must be a public
  // https:// address. Replicated GET: reads are idempotent, so consensus
  // mode is safe and the cheaper default.
  // Link previews serve every app user (secure sign-in and email accounts —
  // the latter call anonymously, replacing the old Netlify endpoint). Results
  // are cached per URL for 24h so repeat links cost no outcall; anonymous
  // callers share an hourly outcall budget to cap cycle spend from abuse.
  transient let PREVIEW_CACHE_MS : Nat64 = 86_400_000;
  transient let PREVIEW_CACHE_MAX = 2_000;
  transient let ANON_PREVIEW_PER_HOUR = 300;
  transient var previewCache : [(Text, Nat64, Types.LinkPreview)] = [];
  transient var anonPreviewWindowStart : Nat64 = 0;
  transient var anonPreviewCount = 0;

  func cachedPreview(url : Text) : ?Types.LinkPreview {
    let now = nowMs();
    switch (Array.find<(Text, Nat64, Types.LinkPreview)>(previewCache, func((u, t, _)) { u == url and now - t < PREVIEW_CACHE_MS })) {
      case (?(_, _, p)) { ?p };
      case null { null };
    };
  };

  func rememberPreview(url : Text, p : Types.LinkPreview) {
    let now = nowMs();
    let kept = Array.filter<(Text, Nat64, Types.LinkPreview)>(previewCache, func((u, t, _)) { u != url and now - t < PREVIEW_CACHE_MS });
    let trimmed = if (kept.size() >= PREVIEW_CACHE_MAX) Array.sliceToArray(kept, kept.size() - PREVIEW_CACHE_MAX + 1, kept.size()) else kept;
    previewCache := trimmed.concat([(url, now, p)]);
  };

  public shared ({ caller }) func fetch_link_preview(url : Text) : async { #Ok : Types.LinkPreview; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not Text.startsWith(url, #text "https://") or url.size() > 2048) return #Err("URL must be a public https:// address");
    switch (cachedPreview(url)) { case (?p) { return #Ok(p) }; case null {} };
    if (caller.equal(Principal.anonymous())) {
      let now = nowMs();
      if (now - anonPreviewWindowStart >= 3_600_000) { anonPreviewWindowStart := now; anonPreviewCount := 0 };
      if (anonPreviewCount >= ANON_PREVIEW_PER_HOUR) return #Err("Preview limit reached, try again later");
      anonPreviewCount += 1;
    };
    let request : IC.HttpRequestArgs = {
      url;
      max_response_bytes = ?(64_000 : Nat64);
      headers = [
        { name = "User-Agent"; value = "IgniteLinkPreview/1.0" },
        { name = "Accept"; value = "text/html" },
      ];
      body = null;
      method = #get;
      transform = ?{
        function = recapTransform;
        context = Blob.fromArray([]);
      };
      is_replicated = ?true;
    };
    try {
      let response = await Call.httpRequest(request);
      if (response.status < 200 or response.status >= 300) {
        return #Err("Preview fetch returned status " # Nat.toText(response.status));
      };
      let bodyText = switch (Text.decodeUtf8(response.body)) {
        case (?t) { t };
        case null { return #Err("Preview response was not valid UTF-8") };
      };
      let title = switch (findMetaContent(bodyText, "og:title")) {
        case (?t) { ?t };
        case null { findTitleTag(bodyText) };
      };
      let description = switch (findMetaContent(bodyText, "og:description")) {
        case (?d) { ?d };
        case null { findMetaContent(bodyText, "description") };
      };
      let preview : Types.LinkPreview = {
        title = switch (title) { case (?t) { ?truncateText(t, 300) }; case null { null } };
        description = switch (description) { case (?d) { ?truncateText(d, 500) }; case null { null } };
        image = findMetaContent(bodyText, "og:image");
        site_name = findMetaContent(bodyText, "og:site_name");
      };
      rememberPreview(url, preview);
      #Ok(preview)
    } catch (e) {
      #Err("Preview fetch failed: " # Error.message(e))
    }
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // How many participants of the conversation (excluding the caller) sent a
  // heartbeat within the last 150 seconds. Mirrors the Supabase presence
  // window so both backends report comparable numbers.
  public shared ({ caller }) func online_count(conversation_id : Text) : async { #Ok : Nat64; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    let now = nowMs();
    let windowMs : Nat64 = 150_000;
    var count : Nat64 = 0;
    for (c in conversations.values()) {
      if (c.id == conversation_id) {
        for (p in c.participants.values()) {
          if (not p.equal(caller)) {
            let online = presence.any(func(entry) =
              entry.user.equal(p) and entry.last_seen_ms + windowMs >= now
            );
            if (online) { count += 1 };
          };
        };
      };
    };
    #Ok(count)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Private conversation reads: never expose the app-admin global presence list.
  // Delegated name authorization, not a participant directory. Only the pinned
  // identity service may ask for <=2 exact DM subjects; club/admin roles never
  // substitute for conversation participation. No persistent reader grants.
  public shared ({ caller }) func read_profile_direct_batch(requester : Principal, conversation_id : Text, subjects : [Principal], expected : ?Nat) : async { #Ok : PrivateDirectNames.Batch; #Err : Text } {
    if (Runtime.envVar<system>("IGNITE_PRIVATE_PROFILE_READS_REHEARSAL") != ?"1") return #Err("Private direct names are not released");
    let authority = accountAdmissionAuthority;
    if (caller.isAnonymous() or authority != ?caller) return #Err("Configured identity authority required");
    if (conversation_id == "" or conversation_id.size() > 128 or subjects.size() > 2) return #Err("Exact bounded direct conversation required");
    let ?opening = conversations.find(func c = c.id == conversation_id) else return #Err("Direct conversation not found");
    let revision = mediaEvidenceRevision;
    switch (expected) { case (?r) if (r != revision) return #Err("Direct name revision changed"); case null {} };
    func permitted(c : Types.Conversation) : Bool {
      PrivateDirectNames.permitted(requester, subjects, c.club_id, c.participants,
        c.participants.any(func p = isBlockedPair(requester, p)))
        // create_conversation/get_or_create_dm can name an arbitrary peer.
        // Only that peer's own authenticated message establishes disclosure;
        // a caller-created conversation must never become full-person search.
        and subjects.all(func p = p == requester or messages.any(func m = m.conversation_id == conversation_id and m.sender == p))
        and not convFenced(conversation_id) and not removalReceiver.denied(requester)
        and not subjects.any(func p = removalReceiver.denied(p))
    };
    if (not permitted(opening)) return #Err("Direct name audience denied");
    if (not removalReceiver.enter(requester)) return #Err("Account removal fenced");
    try {
      await admitAccount(requester);
      for (subject in subjects.values()) { await admitAccount(subject) };
      let ?closing = conversations.find(func c = c.id == conversation_id) else return #Err("Direct conversation removed");
      if (authority != accountAdmissionAuthority or revision != mediaEvidenceRevision or closing.participants != opening.participants
        or closing.club_id != opening.club_id or not permitted(closing)) return #Err("Direct name audience changed");
      #Ok({ revision; requester; club = conversation_id; subjects; members = subjects.map(func _ = true) })
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(requester) }
  };

  public shared ({ caller }) func get_direct_conversation(conversation_id : Text) : async { #Ok : Types.Conversation; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await admitAccount(caller);
      if (dmConfigured) {
        return switch (dmPair(caller, conversation_id)) {
          case (?conversation) #Ok(conversation);
          case null #Err("Conversation access forbidden");
        };
      };
      await* requireChatAccess(caller, conversation_id);
      if (not canAccessConversation(caller, conversation_id) or convFenced(conversation_id)) return #Err("Conversation access forbidden");
      switch (conversations.find(func(c) = c.id == conversation_id and c.club_id == "dm" and c.participants.any(func(p) = p.equal(caller)))) {
        case (?conversation) #Ok(conversation);
        case null #Err("Direct conversation not found");
      }
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Delete only the caller's view. The other participant retains the complete
  // thread; messages strictly newer than this cutoff become visible normally.
  public shared ({ caller }) func delete_direct_conversation_for_me(conversation_id : Text) : async { #Ok : Nat64; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {
      if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
      try {
        await admitAccount(caller);
        await* requireChatAccess(caller, conversation_id);
        auth(caller);
        if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
        let ?conversation = conversations.find(func c = c.id == conversation_id) else return #Err("Direct conversation not found");
        let deletedAt = switch (vetkeys_dm_threads.get(conversation_id)) {
          case (?thread) {
            switch (VetKeysDmStore.latest(thread)) {
              case (?latest) Nat64.max(nowMs(), latest.created_at_ms);
              case null nowMs();
            }
          };
          case null nowMs();
        };
        switch (DirectConversationDeletion.mark(direct_conversation_deletions, caller, conversation, deletedAt)) {
          case (#Err(reason)) #Err(reason);
          case (#Ok(next)) {
            direct_conversation_deletions := next;
            receipts := receipts.filter(func r = not (r.conversation_id == conversation_id and r.user == caller));
            unread := unread.filter(func u = not (u.conversation_id == conversation_id and u.user == caller));
            mutePreferences := mutePreferences.filter(func m = not (m.conversation_id == conversation_id and m.user == caller));
            typingPings := typingPings.filter(func t = not (t.conversation_id == conversation_id and t.user == caller));
            scheduledMessages := scheduledMessages.filter(func s = not (s.conversation_id == conversation_id and s.sender == caller));
            if (dmPiiAuthority != null) ignore privateChatWsPoke(conversation_id, 0, [caller]);
            #Ok(deletedAt)
          };
        }
      } finally { removalReceiver.leave(caller) };
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // App-admin deletion is deliberately separate and permanent for both members.
  public shared ({ caller }) func delete_direct_conversation_for_everyone(conversation_id : Text) : async { #Ok : Nat64; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {
      if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
      try {
        await admitAccount(caller);
        await* requireChatAccess(caller, conversation_id);
        auth(caller);
        if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
        let ?conversation = conversations.find(func c = c.id == conversation_id) else return #Err("Direct conversation not found");
        // App-admin status lives on club_domain; the local roles mirror is
        // empty for secure-sign-in accounts and must not decide this.
        if (conversation.club_id != "dm" or conversation.team_id != null or not conversation.participants.any(func p = p == caller)) return #Err("Exact participant-only DM required");
        // The live authority is mandatory: stale local mirrors/governor status
        // are not a substitute for a participant's current global admin grant.
        let cd = (await clubDomainRef()) ?? return #Err("App-admin authority unavailable; nothing was changed");
        let appAdmin = try { if (accountAdmissionEnabled) await cd.read_account_is_app_admin(caller) else await cd.is_app_admin(caller) }
          catch (_) { return #Err("App-admin authority unavailable; nothing was changed") };
        if (removalReceiver.denied(caller) or convFenced(conversation_id)) return #Err("Conversation authorization changed; nothing was changed");
        let ?current = conversations.find(func c = c.id == conversation_id) else return #Err("Direct conversation not found");
        if (not DirectConversationDeletion.canDeleteEveryone(caller, current, appAdmin)) return #Err("Participant app admin required");
        let deletedAt = nowMs();
        let removed = purgeConversations(func c = c.id == conversation_id, null);
        if (removed != 1) return #Err("Direct conversation not found");
        if (dmPiiAuthority != null) ignore privateChatWsPoke(conversation_id, 0, current.participants);
        #Ok(deletedAt)
      } finally { removalReceiver.leave(caller) };
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Both the displayed message and recorded frontier must still exist in the
  // exact broadcast conversation. IDs/timestamps from a browser prove nothing.
  func broadcastReceiptCovers(receipt : Types.Receipt, target : Types.Message) : Bool {
    if (not receipt.read or receipt.conversation_id != BROADCAST_CONVERSATION_ID or target.conversation_id != BROADCAST_CONVERSATION_ID) return false;
    let ?frontier = messages.find(func m = m.id == receipt.message_id and m.conversation_id == BROADCAST_CONVERSATION_ID) else return false;
    if (messages.filter(func m = m.id == receipt.message_id and m.conversation_id == BROADCAST_CONVERSATION_ID).size() != 1) return false;
    BroadcastReadPolicy.covers(target.sequence, frontier.sequence, target.id == frontier.id)
  };

  // Bounded exact-message reader rows, not a global account/presence directory.
  public shared ({ caller }) func list_broadcast_message_readers(message_ids : [Text]) : async { #Ok : [Types.Receipt]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (caller.isAnonymous() or message_ids.size() == 0 or message_ids.size() > 100
      or message_ids.any(func id = id == "" or id.size() > 128 or message_ids.filter(func other = other == id).size() != 1)) return #Err("Exact bounded broadcast messages required");
    if (not removalReceiver.enter(caller)) return #Err("Account removal fenced");
    try {
      await admitAccount(caller);
      await* requireChatAccess(caller, BROADCAST_CONVERSATION_ID);
      if (convFenced(BROADCAST_CONVERSATION_ID) or removalReceiver.denied(caller) or not canAccessConversation(caller, BROADCAST_CONVERSATION_ID)) return #Err("Broadcast access forbidden");
      var result : [Types.Receipt] = [];
      for (id in message_ids.values()) {
        let targets = messages.filter(func m = m.id == id and m.conversation_id == BROADCAST_CONVERSATION_ID);
        if (targets.size() != 1) return #Err("Broadcast message missing or ambiguous");
        for (receipt in receipts.values()) {
          if (broadcastReceiptCovers(receipt, targets[0]) and not removalReceiver.denied(receipt.user) and not isBlockedPair(caller, receipt.user)) {
            if (not BroadcastReadPolicy.canAppend(result.size())) return #Err("Broadcast reader response exceeds 2500 rows; narrow message selection");
            result := result.concat([{ receipt with message_id = id }]);
          };
        };
      };
      #Ok(result)
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(caller) }
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Broadcast author is the fixed Announcements label. Only independently
  // recorded readers/reactors can disclose a personal name in those drawers;
  // a caller-supplied principal is never a global person-search selector.
  public shared ({ caller }) func read_profile_broadcast_batch(requester : Principal, message_id : Text, subjects : [Principal], expected : ?Nat) : async { #Ok : PrivateDirectNames.Batch; #Err : Text } {
    if (Runtime.envVar<system>("IGNITE_PRIVATE_PROFILE_READS_REHEARSAL") != ?"1") return #Err("Private broadcast names are not released");
    let authority = accountAdmissionAuthority;
    if (caller.isAnonymous() or authority != ?caller) return #Err("Configured identity authority required");
    let conversation_id = BROADCAST_CONVERSATION_ID;
    if (message_id == "" or message_id.size() > 128 or requester.isAnonymous() or requester.toText() == "aaaaa-aa" or subjects.size() == 0 or subjects.size() > 25
      or subjects.any(func p = p.isAnonymous() or p.toText() == "aaaaa-aa")
      or subjects.any(func p = subjects.filter(func q = q == p).size() != 1)) return #Err("Exact bounded broadcast participants required");
    let revision = mediaEvidenceRevision;
    switch (expected) { case (?r) if (r != revision) return #Err("Broadcast name revision changed"); case null {} };
    func participant(p : Principal) : Bool {
      let targets = messages.filter(func m = m.id == message_id and m.conversation_id == conversation_id);
      if (targets.size() != 1) return false;
      receipts.any(func r = r.user == p and broadcastReceiptCovers(r, targets[0]))
      or reactions.any(func r = r.user == p and r.message_id == message_id)
    };
    func active() : Bool {
      authority == accountAdmissionAuthority and revision == mediaEvidenceRevision
      and conversations.any(func c = c.id == conversation_id and c.club_id == "broadcast")
      and messages.any(func m = m.id == message_id and m.conversation_id == conversation_id)
      and not convFenced(conversation_id) and not removalReceiver.denied(requester)
      and subjects.all(func p = participant(p) and not isBlockedPair(requester, p) and not removalReceiver.denied(p))
    };
    if (not active()) return #Err("Broadcast name audience denied");
    if (not removalReceiver.enter(requester)) return #Err("Account removal fenced");
    try {
      await admitAccount(requester);
      if (not active()) return #Err("Broadcast name audience changed");
      for (subject in subjects.values()) { await admitAccount(subject); if (not active()) return #Err("Broadcast name audience changed") };
      #Ok({ revision; requester; club = message_id; subjects; members = subjects.map(func _ = true) })
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(requester) }
  };

  public shared ({ caller }) func read_profile_competition_admin_batch(requester : Principal, conversation_id : Text, subjects : [Principal], expected : ?Nat) : async { #Ok : PrivateDirectNames.Batch; #Err : Text } {
    if (Runtime.envVar<system>("IGNITE_PRIVATE_PROFILE_READS_REHEARSAL") != ?"1" or caller.isAnonymous() or accountAdmissionAuthority != ?caller) return #Err("Configured identity authority required");
    if (subjects.size() == 0 or subjects.size() > 25 or conversation_id == "" or conversation_id.size() > 128) return #Err("Exact bounded admin thread required");
    let binding = privateAdminThreads.find(func t = t.conversation == conversation_id) ?? return #Err("Verified admin thread mapping required");
    if (privateAdminThreads.filter(func t = t.conversation == conversation_id).size() != 1) return #Err("Ambiguous admin thread mapping");
    let configured = competitionDomainCanister ?? return #Err("Competition authority missing");
    let revision = mediaEvidenceRevision;
    func active() : Bool = accountAdmissionAuthority == ?caller and competitionDomainCanister == ?configured and mediaEvidenceRevision == revision
      and privateAdminThreads.any(func t = t == binding) and not convFenced(conversation_id) and not removalReceiver.denied(requester)
      and not subjects.any(func p = removalReceiver.denied(p) or isBlockedPair(requester, p))
      and conversations.any(func c = c.id == conversation_id and c.participants.any(func p = p == requester) and c.participants.any(func p = p == binding.member))
      and (switch (getGroupMetadataFor(conversation_id)) { case (?m) m.kind == "competition_admin" and not m.deleted; case null false });
    if (not active()) return #Err("Admin thread access denied");
    if (not removalReceiver.enter(requester)) return #Err("Account removal fenced");
    try {
      let service : actor { read_profile_admin_thread_batch : shared (Principal, Text, Principal, [Principal], ?Nat) -> async { #Ok : PrivateDirectNames.Batch; #Err : Text } } = actor(configured.toText());
      let first = switch (await (with timeout = 10) service.read_profile_admin_thread_batch(requester, binding.competition, binding.member, subjects, null)) { case (#Err(e)) return #Err(e); case (#Ok(r)) r };
      if (not active() or first.requester != requester or first.club != binding.competition or first.subjects != subjects or first.members != subjects.map(func _ = true)) return #Err("Admin thread audience changed");
      let combined = PrivateProfileAudience.snapshotRevision(debug_show((revision, configured, binding, first.revision)));
      switch (expected) { case (?r) if (r != combined) return #Err("Admin thread revision changed"); case null {} };
      let closing = switch (await (with timeout = 10) service.read_profile_admin_thread_batch(requester, binding.competition, binding.member, subjects, ?first.revision)) { case (#Err(e)) return #Err(e); case (#Ok(r)) r };
      if (not active() or first != closing) return #Err("Admin thread closing audience changed");
      #Ok({ revision = combined; requester; club = conversation_id; subjects; members = first.members })
    } catch (e) { #Err(Error.message(e)) } finally { removalReceiver.leave(requester) }
  };

  public shared ({ caller }) func get_message_window(conversation_id : Text, message_id : Text) : async { #Ok : Types.MessagePage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await admitAccount(caller);
      await* requireChatAccess(caller, conversation_id);
      if (not canReadTeamMessages(caller, conversation_id) or convFenced(conversation_id)) return #Err("Conversation access forbidden");
      switch (messages.find(func(m) = m.conversation_id == conversation_id and m.id == message_id and messageVisible(caller, m))) {
        case null #Err("Message not found");
        case (?target) {
          let lower : Nat64 = if (target.sequence > 12) target.sequence - 12 else 0;
          let rows = messages.filter(func(m) = m.conversation_id == conversation_id and m.sequence >= lower and m.sequence <= target.sequence + 24 and messageVisible(caller, m));
          #Ok({ messages = rows; next_sequence = if (lower > 1) ?lower else null; latest_sequence = latestVisibleSequence(caller, conversation_id) })
        };
      }
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_conversation_online_users(conversation_id : Text) : async { #Ok : [Principal]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await admitAccount(caller);
      await* requireChatAccess(caller, conversation_id);
      if (not canAccessConversation(caller, conversation_id) or convFenced(conversation_id)) return #Err("Conversation access forbidden");
      let now = nowMs();
      switch (conversations.find(func(c) = c.id == conversation_id)) {
        case null #Err("Conversation not found");
        case (?conversation) #Ok(conversation.participants.filter(func(p) =
          not removalReceiver.denied(p) and presence.any(func(entry) = entry.user.equal(p) and entry.last_seen_ms + 150_000 >= now)));
      }
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Typing indicators (ephemeral) =====================

  // TTL window: a typing ping older than this is treated as stale and
  // filtered out at read time (mirrors the old Supabase presence-track
  // auto-expiry). The frontend also auto-clears after 3s of no keystrokes.
  transient let TYPING_TTL_MS : Nat64 = 6_000;

  public shared ({ caller }) func set_typing(conversation_id : Text, is_typing : Bool, name : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    typingPings := typingPings.filter(func(p) = not (p.user.equal(caller) and p.conversation_id == conversation_id));
    if (is_typing) {
      typingPings := typingPings.concat([{ user = caller; conversation_id; name; last_typed_ms = nowMs() }]);
    };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Live typing users for a conversation, excluding the caller and any ping
  // older than TYPING_TTL_MS. Polled by the frontend on a short interval.
  public shared ({ caller }) func list_typing(conversation_id : Text) : async { #Ok : [Types.TypingUser]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    let now = nowMs();
    let active = typingPings.filter(func(p) =
      p.conversation_id == conversation_id and
      not p.user.equal(caller) and
      p.last_typed_ms + TYPING_TTL_MS >= now
    );
    #Ok(active.map<Types.TypingPing, Types.TypingUser>(func(p) = { user = p.user; name = p.name }))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Pinned messages =====================

  transient let PIN_LIMIT = 3;

  public shared ({ caller }) func pin_message(conversation_id : Text, message_id : Text) : async { #Ok : Types.PinnedMessage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (not messages.any(func(m) = m.id == message_id and m.conversation_id == conversation_id and messageVisible(caller, m))) return #Err("Message not found");
    if (pinnedMessages.any(func(p) = p.conversation_id == conversation_id and p.message_id == message_id)) {
      return #Err("Message already pinned");
    };
    if (visiblePins(caller, conversation_id).size() >= PIN_LIMIT) {
      return #Err("Pin limit reached: at most 3 pinned messages per conversation");
    };
    let pin : Types.PinnedMessage = {
      id = "pin-" # conversation_id # "-" # message_id;
      conversation_id;
      message_id;
      pinned_by = caller;
      created_at_ms = nowMs();
    };
    pinnedMessages := pinnedMessages.concat([pin]);
    #Ok(pin)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func unpin_message(conversation_id : Text, message_id : Text) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (convFenced(conversation_id)) return #Err("Club is temporarily locked for a transfer");
    auth(caller);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    pinnedMessages := pinnedMessages.filter(func(p) = not (p.conversation_id == conversation_id and p.message_id == message_id));
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func list_pinned_messages(conversation_id : Text) : async { #Ok : [Types.PinnedMessage]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    denyLegacyAccountQuery();
    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    #Ok(visiblePins(caller, conversation_id))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== Content reports (moderation) =====================
  // Generic report store backing ReportContentDialog for any reportable
  // surface (chat message, user, club, photo, ...). subject_kind/subject_id
  // are opaque to this canister; admins resolve them client-side. Listing and
  // resolution are app_admin/governor only — reporters cannot read others'
  // reports.

  public shared ({ caller }) func submit_content_report(
    subject_kind : Text,
    subject_id : Text,
    conversation_id : ?Text,
    reason : Text,
    details : ?Text,
  ) : async { #Ok : Types.ContentReport; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (subject_kind.size() == 0 or subject_id.size() == 0 or reason.size() == 0) return #Err("Missing required fields");
    if (reason.size() > 200) return #Err("Reason too long");
    switch (details) {
      case (?d) { if (d.size() > 1000) return #Err("Details too long") };
      case null {};
    };
    let report : Types.ContentReport = {
      id = "report-" # Nat64.toText(Nat64.fromIntWrap(Time.now())) # "-" # Nat.toText(contentReports.size());
      reporter = caller;
      subject_kind;
      subject_id;
      conversation_id;
      reason;
      details;
      created_at_ms = nowMs();
      status = "open";
    };
    contentReports := contentReports.concat([report]);
    #Ok(report)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public query ({ caller }) func list_content_reports(status : ?Text) : async { #Ok : [Types.ContentReport]; #Err : Text } {
    denyLegacyAccountQuery();
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    switch (status) {
      case null { #Ok(contentReports) };
      case (?s) { #Ok(contentReports.filter(func(r) = r.status == s)) };
    }
  };

  public shared ({ caller }) func resolve_content_report(id : Text, status : Text) : async { #Ok : Types.ContentReport; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (msgFenced(id) or convFenced(id)) return #Err("Club is temporarily locked for a transfer");
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    if (status != "open" and status != "reviewed" and status != "dismissed") return #Err("Invalid status");
    var found : ?Types.ContentReport = null;
    contentReports := contentReports.map(func(r) {
      if (r.id == id) { let updated = { r with status }; found := ?updated; updated } else { r }
    });
    switch (found) {
      case (?r) { #Ok(r) };
      case null { #Err("Report not found") };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // ===================== User blocking =====================

  public shared ({ caller }) func block_user(user : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (user.equal(Principal.anonymous()) or user.equal(caller)) return #Err("Invalid block target");
    let exists = blockedUsers.any(func(entry) = entry.blocker.equal(caller) and entry.blocked.equal(user));
    if (not exists) {
      mediaEvidenceRevision += 1;
      blockedUsers := blockedUsers.concat([{ blocker = caller; blocked = user; created_at_ms = nowMs() }]);
      ignore pokeDmAccessChange(caller, user);
    };
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func unblock_user(user : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (blockedUsers.any(func entry = entry.blocker == caller and entry.blocked == user)) mediaEvidenceRevision += 1;
    blockedUsers := blockedUsers.filter(func(entry) = not (entry.blocker.equal(caller) and entry.blocked.equal(user)));
    ignore pokeDmAccessChange(caller, user);
    #Ok
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Principals the caller has blocked (one direction — what the block list UI shows).
  public query ({ caller }) func list_blocked_users() : async [Principal] {
    denyLegacyAccountQuery();
    if (caller.equal(Principal.anonymous())) return [];
    let mine = blockedUsers.filter(func(entry) = entry.blocker.equal(caller));
    Array.map<Types.BlockedUser, Principal>(mine, func(entry) = entry.blocked)
  };

  // Whether the caller has blocked this user (their own setting only).
  public query ({ caller }) func has_blocked(user : Principal) : async Bool {
    denyLegacyAccountQuery();
    blockedUsers.any(func(entry) = entry.blocker.equal(caller) and entry.blocked.equal(user))
  };
  // Governor-only: moves every stored reference of one user's sign-in ID (old) to a new one.
  // Any NEW stored principal / principal-text field added to this canister must be added here.
  public shared ({ caller }) func rekey_principal(old : Principal, new_principal : Principal, dry_run : Bool) : async { #ok : Nat; #err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    rekeyImpl(caller, old, new_principal, dry_run, false)
  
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
    if (not isGovernor(caller)) return #err("Forbidden");
    if (removalReceiver.denied(old) or removalReceiver.denied(new)) return #err("Removed identity cannot be rekeyed or merged");
    if (old.equal(Principal.anonymous()) or new.equal(Principal.anonymous())) return #err("Invalid principal");
    if (old.equal(new)) return #err("old and new must differ");
    if (old.equal(governor)) return #err("Cannot rekey the governor");
    if (conversations.any(func c = vetkeys_dm_audiences.get(c.id) != null and c.participants.any(func p = p == old or p == new)))
      return #err("Encrypted conversations cannot transfer to a different principal");

    // Conflict guard: count NON-EPHEMERAL records that already reference `new`.
    // Ephemeral/excluded: presence (online pings), typingPings (typing indicators).
    var conflicts = 0;
    conflicts += roles.filter(func(r) = r.user.equal(new)).size();
    conflicts += conversations.filter(func(c) = c.participants.any(func(p) = p.equal(new))).size();
    conflicts += messages.filter(func(m) = m.sender.equal(new)).size();
    conflicts += receipts.filter(func(r) = r.user.equal(new)).size();
    conflicts += unread.filter(func(u) = u.user.equal(new)).size();
    conflicts += (if (bulkAccessPrincipals.any(func(p) = p.equal(new))) 1 else 0);
    conflicts += groupMetadata.filter(func(g) = g.members.any(func(p) = p.equal(new)) or (switch (g.deleted_by) { case (?p) p.equal(new); case null false })).size();
    conflicts += clubMemberships.filter(func(m) = m.user.equal(new)).size();
    conflicts += competitionAdmins.filter(func(c) = c.user.equal(new)).size();
    conflicts += (if (dmAttachmentsDisabled.any(func(p) = p.equal(new))) 1 else 0);
    conflicts += groupRoles.filter(func(g) = g.user.equal(new)).size();
    conflicts += joinRequests.filter(func(j) = j.user.equal(new)).size();
    conflicts += polls.filter(func(p) = p.creator.equal(new)).size();
    conflicts += pollVotes.filter(func(v) = v.user.equal(new)).size();
    conflicts += mutePreferences.filter(func(m) = m.user.equal(new)).size();
    conflicts += dmLinks.filter(func(d) = d.a.equal(new) or d.b.equal(new)).size();
    conflicts += forwardRecords.filter(func(f) = f.original_sender.equal(new)).size();
    conflicts += scheduledMessages.filter(func(s) = s.sender.equal(new)).size();
    conflicts += attachmentMetadata.filter(func(a) = a.uploader.equal(new)).size();
    conflicts += reactions.filter(func(r) = r.user.equal(new)).size();
    conflicts += userMessagingSettings.filter(func(u) = u.user.equal(new)).size();
    conflicts += blockedUsers.filter(func(b) = b.blocker.equal(new) or b.blocked.equal(new)).size();
    conflicts += pinnedMessages.filter(func(p) = p.pinned_by.equal(new)).size();
    conflicts += contentReports.filter(func(r) = r.reporter.equal(new)).size();
    if (conflicts > 0 and not allowMerge) return #err("New sign-in ID already has " # Nat.toText(conflicts) # " record(s) in messaging_domain");

    var changed = 0;

    let rolesOld = roles.filter(func(r) = r.user.equal(old)).size();
    changed += rolesOld;
    let convOld = conversations.filter(func(c) = c.participants.any(func(p) = p.equal(old))).size();
    changed += convOld;
    let msgOld = messages.filter(func(m) = m.sender.equal(old)).size();
    changed += msgOld;
    let receiptOld = receipts.filter(func(r) = r.user.equal(old)).size();
    changed += receiptOld;
    let unreadOld = unread.filter(func(u) = u.user.equal(old)).size();
    changed += unreadOld;
    let bulkOld = bulkAccessPrincipals.any(func(p) = p.equal(old));
    if (bulkOld) changed += 1;
    let groupMetaOld = groupMetadata.filter(func(g) = g.members.any(func(p) = p.equal(old)) or (switch (g.deleted_by) { case (?p) p.equal(old); case null false })).size();
    changed += groupMetaOld;
    let clubMemOld = clubMemberships.filter(func(m) = m.user.equal(old)).size();
    changed += clubMemOld;
    let compAdminOld = competitionAdmins.filter(func(c) = c.user.equal(old)).size();
    changed += compAdminOld;
    let dmAttachOld = dmAttachmentsDisabled.any(func(p) = p.equal(old));
    if (dmAttachOld) changed += 1;
    let groupRoleOld = groupRoles.filter(func(g) = g.user.equal(old)).size();
    changed += groupRoleOld;
    let joinReqOld = joinRequests.filter(func(j) = j.user.equal(old)).size();
    changed += joinReqOld;
    let pollOld = polls.filter(func(p) = p.creator.equal(old)).size();
    changed += pollOld;
    let pollVoteOld = pollVotes.filter(func(v) = v.user.equal(old)).size();
    changed += pollVoteOld;
    let muteOld = mutePreferences.filter(func(m) = m.user.equal(old)).size();
    changed += muteOld;
    let dmLinkOld = dmLinks.filter(func(d) = d.a.equal(old) or d.b.equal(old)).size();
    changed += dmLinkOld;
    let forwardOld = forwardRecords.filter(func(f) = f.original_sender.equal(old)).size();
    changed += forwardOld;
    let schedOld = scheduledMessages.filter(func(s) = s.sender.equal(old)).size();
    changed += schedOld;
    let attachOld = attachmentMetadata.filter(func(a) = a.uploader.equal(old)).size();
    changed += attachOld;
    let reactOld = reactions.filter(func(r) = r.user.equal(old)).size();
    changed += reactOld;
    let settingsOld = userMessagingSettings.filter(func(u) = u.user.equal(old)).size();
    changed += settingsOld;
    let blockOld = blockedUsers.filter(func(b) = b.blocker.equal(old) or b.blocked.equal(old)).size();
    changed += blockOld;
    let pinOld = pinnedMessages.filter(func(p) = p.pinned_by.equal(old)).size();
    changed += pinOld;

    // Merge: drop OLD keyed rows that collide with an existing NEW row (keep new).
    if (allowMerge and not dry_run) {
      receipts := receipts.filter(func(r) = not (r.user.equal(old) and receipts.any(func(x) = x.user.equal(new) and x.conversation_id == r.conversation_id and x.message_id == r.message_id)));
      unread := unread.filter(func(r) = not (r.user.equal(old) and unread.any(func(x) = x.user.equal(new) and x.conversation_id == r.conversation_id)));
      clubMemberships := clubMemberships.filter(func(r) = not (r.user.equal(old) and clubMemberships.any(func(x) = x.user.equal(new) and x.club_id == r.club_id)));
      groupRoles := groupRoles.filter(func(r) = not (r.user.equal(old) and groupRoles.any(func(x) = x.user.equal(new) and x.conversation_id == r.conversation_id)));
      pollVotes := pollVotes.filter(func(r) = not (r.user.equal(old) and pollVotes.any(func(x) = x.user.equal(new) and x.poll_id == r.poll_id)));
      mutePreferences := mutePreferences.filter(func(r) = not (r.user.equal(old) and mutePreferences.any(func(x) = x.user.equal(new) and x.conversation_id == r.conversation_id)));
      reactions := reactions.filter(func(r) = not (r.user.equal(old) and reactions.any(func(x) = x.user.equal(new) and x.message_id == r.message_id and x.emoji == r.emoji)));
      if (userMessagingSettings.any(func(x) = x.user.equal(new))) userMessagingSettings := userMessagingSettings.filter(func(r) = not r.user.equal(old));
    };

    // Ephemeral: presence pings — keep NEW row on conflict, drop OLD.
    let presenceOldHas = presence.any(func(p) = p.user.equal(old));
    if (presenceOldHas) changed += 1;
    // Ephemeral: typing pings — keep NEW (conversation_id, user) row on conflict, drop OLD.
    let typingOldCount = typingPings.filter(func(t) = t.user.equal(old)).size();
    if (typingOldCount > 0) changed += typingOldCount;

    if (not dry_run) {
      if (rolesOld > 0) roles := roles.map(func(r) = if (r.user.equal(old)) ({ r with user = new }) else r);
      mediaEvidenceRevision += 1;
      if (convOld > 0) conversations := conversations.map(func(c) = if (c.participants.any(func(p) = p.equal(old))) ({ c with participants = Array.filterMap<Principal, Principal>(c.participants, func(p) = if (p.equal(old)) null else ?p).concat(if (c.participants.any(func(p) = p.equal(new))) [] else [new]) }) else c);
      privateAdminThreads := privateAdminThreads.map(func t = if (t.member == old) ({ t with member = new }) else t);
      mediaEvidenceRevision += 1;
      if (msgOld > 0) replaceMessages(messages.map(func(m) = if (m.sender.equal(old)) ({ m with sender = new }) else m));
      if (receiptOld > 0) receipts := receipts.map(func(r) = if (r.user.equal(old)) ({ r with user = new }) else r);
      if (unreadOld > 0) unread := unread.map(func(u) = if (u.user.equal(old)) ({ u with user = new }) else u);
      if (bulkOld) bulkAccessPrincipals := bulkAccessPrincipals.filter(func(p) = not p.equal(old)).concat([new]);
      if (groupMetaOld > 0) groupMetadata := groupMetadata.map(func(g) {
        let members2 = if (g.members.any(func(p) = p.equal(old))) {
          Array.filterMap<Principal, Principal>(g.members, func(p) = if (p.equal(old)) null else ?p).concat(if (g.members.any(func(p) = p.equal(new))) [] else [new])
        } else g.members;
        let deletedBy2 = switch (g.deleted_by) { case (?p) if (p.equal(old)) ?new else ?p; case null null };
        { g with members = members2; deleted_by = deletedBy2 }
      });
      if (clubMemOld > 0) clubMemberships := clubMemberships.map(func(m) = if (m.user.equal(old)) ({ m with user = new }) else m);
      if (compAdminOld > 0) competitionAdmins := competitionAdmins.map(func(c) = if (c.user.equal(old)) ({ c with user = new }) else c);
      if (dmAttachOld) dmAttachmentsDisabled := dmAttachmentsDisabled.filter(func(p) = not p.equal(old)).concat([new]);
      if (groupRoleOld > 0) groupRoles := groupRoles.map(func(g) = if (g.user.equal(old)) ({ g with user = new }) else g);
      if (joinReqOld > 0) joinRequests := joinRequests.map(func(j) = if (j.user.equal(old)) ({ j with user = new }) else j);
      if (pollOld > 0) polls := polls.map(func(p) = if (p.creator.equal(old)) ({ p with creator = new }) else p);
      if (pollVoteOld > 0) pollVotes := pollVotes.map(func(v) = if (v.user.equal(old)) ({ v with user = new }) else v);
      if (muteOld > 0) mutePreferences := mutePreferences.map(func(m) = if (m.user.equal(old)) ({ m with user = new }) else m);
      if (dmLinkOld > 0) dmLinks := dmLinks.map(func(d) = { d with a = (if (d.a.equal(old)) new else d.a); b = (if (d.b.equal(old)) new else d.b) });
      if (forwardOld > 0) forwardRecords := forwardRecords.map(func(f) = if (f.original_sender.equal(old)) ({ f with original_sender = new }) else f);
      mediaEvidenceRevision += 1;
      if (schedOld > 0) scheduledMessages := scheduledMessages.map(func(s) = if (s.sender.equal(old)) ({ s with sender = new }) else s);
      mediaEvidenceRevision += 1;
      if (attachOld > 0) attachmentMetadata := attachmentMetadata.map(func(a) = if (a.uploader.equal(old)) ({ a with uploader = new }) else a);
      if (reactOld > 0) reactions := reactions.map(func(r) = if (r.user.equal(old)) ({ r with user = new }) else r);
      if (settingsOld > 0) userMessagingSettings := userMessagingSettings.map(func(u) = if (u.user.equal(old)) ({ u with user = new }) else u);
      if (blockOld > 0) blockedUsers := blockedUsers.map(func(b) = { b with blocker = (if (b.blocker.equal(old)) new else b.blocker); blocked = (if (b.blocked.equal(old)) new else b.blocked) });
      if (pinOld > 0) pinnedMessages := pinnedMessages.map(func(p) = if (p.pinned_by.equal(old)) ({ p with pinned_by = new }) else p);

      if (presenceOldHas) {
        let newHas = presence.any(func(p) = p.user.equal(new));
        if (newHas) {
          presence := presence.filter(func(p) = not p.user.equal(old));
        } else {
          presence := presence.map(func(p) = if (p.user.equal(old)) ({ p with user = new }) else p);
        };
      };
      if (typingOldCount > 0) {
        typingPings := typingPings.filter(func(t) = not (t.user.equal(old) and typingPings.any(func(u) = u.conversation_id == t.conversation_id and u.user.equal(new))))
          .map(func(t) = if (t.user.equal(old)) ({ t with user = new }) else t);
      };
    };

    #ok(changed)
  };

  public shared ({ caller }) func read_club_media_references(club : Text, offset : Nat, expected : ?Nat) : async { #Ok : MediaEvidence.Page; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not isGovernor(caller)) return #Err("Governor required");
    if (not isFenced(club)) return #Err("Club must be fenced before media inventory");
    switch (expected) { case (?r) { if (r != mediaEvidenceRevision) return #Err("Media inventory revision changed") }; case null { if (offset != 0) return #Err("Revision required after first page") } };
    let total = messages.size() + attachmentMetadata.size() + scheduledMessages.size();
    let (start, end) = MediaEvidence.bounds(offset, total);
    var refs : [MediaEvidence.Reference] = [];
    for (i in Nat.range(start, end)) {
      if (i < messages.size()) {
        let m = messages[i]; if (conversations.any(func(c) = c.id == m.conversation_id and c.club_id == club)) {
          switch (m.attachment) { case (?a) { switch (a.url) { case (?url) { refs := refs.concat([{ resource_id = m.id; url; store = null; path = null; content_hash = null }]) }; case null {} } }; case null {} };
        };
      } else if (i < messages.size() + attachmentMetadata.size()) {
        let a = attachmentMetadata[i - messages.size()];
        if (conversations.any(func(c) = c.id == a.conversation_id and c.club_id == club)) {
          switch (a.url) { case (?url) { refs := refs.concat([{ resource_id = "attachment:" # a.id; url; store = null; path = null; content_hash = null }]) }; case null {} };
        };
      } else {
        let s = scheduledMessages[i - messages.size() - attachmentMetadata.size()];
        if (conversations.any(func(c) = c.id == s.conversation_id and c.club_id == club) and s.replayed_at_ms == null and (Text.contains(s.body, #text "icp0.io") or Text.contains(s.body, #text "clubs/")))
          return #Err("Scheduled media body needs explicit provenance before inventory");
      };
    };
    #Ok({ revision = mediaEvidenceRevision; scanned = end - start; next = if (end < total) ?end else null; references = refs })
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Protected consensus reads for the opt-in local account-removal rehearsal.
  public shared ({ caller }) func read_account_list_messages(conversation_id : Text, after : ?Nat64) : async [Types.Message] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) throw Error.reject("Conversation access forbidden");
    var filtered : [Types.Message] = [];
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m)) {
        let keep = switch (after) {
          case (?seq) { m.sequence > seq };
          case null { true };
        };
        if (keep and filtered.size() < 100) { filtered := filtered.concat([m]) };
      };
    };
    filtered
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_messages_page(conversation_id : Text, after : ?Nat64, limit : Nat16) : async { #Ok : Types.MessagePage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let latest = latestVisibleSequence(caller, conversation_id);
    switch (after) {
      case (?cursor) { if (cursor > latest) return #Err("Stale cursor") };
      case null {};
    };
    var page_messages : [Types.Message] = [];
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and messageVisible(caller, m)) {
        let keep = switch (after) { case (?seq) { m.sequence > seq }; case null { true } };
        if (keep and page_messages.size() < Nat16.toNat(limit)) { page_messages := page_messages.concat([m]) };
      };
    };
    let next_seq : ?Nat64 = if (page_messages.size() == 0) {
      null
    } else {
      let last_msg = page_messages[page_messages.size() - 1];
      if (last_msg.sequence < latest) ?last_msg.sequence else null
    };
    #Ok({ messages = page_messages; next_sequence = next_seq; latest_sequence = latest })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  func authorizeInboxPreview(subject : Principal, thread : Types.Conversation) : async Bool {
    try {
      await* requireBatchedReadChatAccess(subject, thread.id);
      canReadTeamMessages(subject, thread.id)
    } catch (_) { false }
  };

  func latestInboxPreviewRows(caller : Principal, conversation_ids : [Text]) : async* {
    #Ok : [(Text, ?Types.Message)]; #Err : Text
  } {
    let authority = clubDomainCanister;
    let encryption = threadEncryptionEnabled;
    let requested = Map.empty<Text, Bool>();
    let checks = List.empty<(Types.Conversation, Text, async Bool)>();
    for (id in conversation_ids.values()) {
      if (not requested.containsKey(id)) {
        requested.add(id, true);
        switch (conversations.find(func(c) = c.id == id)) {
          case (?thread) {
            let kind = inferConversationKind(thread);
            if (kind == "club" or kind == "team" or kind == "group" or kind == "club_admin") {
              List.add(checks, (thread, kind, authorizeInboxPreview(caller, thread)))
            }
          };
          case null {};
        }
      }
    };
    let approved = List.empty<(Types.Conversation, Text)>();
    for ((thread, kind, result) in List.values(checks)) {
      if (try { await result } catch (_) { false }) List.add(approved, (thread, kind))
    };
    if (removalReceiver.denied(caller) or authority != clubDomainCanister or encryption != threadEncryptionEnabled)
      return #Err("Inbox preview authorization changed");
    let rows = List.empty<(Text, ?Types.Message)>();
    if (List.isEmpty(approved)) return #Ok([]);
    let index = latestInboxIndex();
    for ((captured, kind) in List.values(approved)) {
      // The preceding checks can await remote authority. Recheck the exact
      // local scope and participant snapshot before reading any payload.
      switch (conversations.find(func(c) = c.id == captured.id)) {
        case (?current) {
          if (current.club_id == captured.club_id and current.team_id == captured.team_id and
              current.participants == captured.participants and inferConversationKind(current) == kind and
              not convFenced(current.id) and not isGroupDeleted(current.id) and canReadTeamMessages(caller, current.id)) {
            let latest = switch (index.get(current.id)) {
              case (?thread) {
                let message = thread.latest;
                if (messageVisible(caller, message)) ?message
                else {
                  // Visibility cutoffs normally apply only to DMs. Preserve
                  // existing behavior if a migrated shared thread has one.
                  var best : ?Types.Message = null;
                  for (candidate in messages.values()) {
                    if (candidate.conversation_id == current.id and messageVisible(caller, candidate)) switch (best) {
                      case (?previous) { if (candidate.sequence >= previous.sequence) best := ?candidate };
                      case null { best := ?candidate };
                    }
                  };
                  best
                }
              };
              case null null;
            };
            List.add(rows, (current.id, latest))
          }
        };
        case null {};
      }
    };
    #Ok(List.toArray(rows))
  };

  public shared ({ caller }) func read_account_latest_inbox_messages(conversation_ids : [Text]) : async {
    #Ok : [(Text, ?Types.Message)]; #Err : Text
  } {
    if (conversation_ids.size() > 20) return #Err("Inbox preview batch exceeds 20");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) return #Err(reason) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account removal fenced or operation capacity reached");
      try {
        await admitAccount(caller);
        await* latestInboxPreviewRows(caller, conversation_ids)
      } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Reauthorize a native device snapshot without returning message bodies.
  public shared ({ caller }) func read_account_inbox_snapshot_versions(scopes : [(Text, Text, Text)]) : async {
    #Ok : [(Text, ?{ id : Text; sequence : Nat64; edited_at_ms : ?Nat64 })]; #Err : Text
  } {
    if (scopes.size() > 20) return #Err("Inbox snapshot batch exceeds 20");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) return #Err(reason) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account removal fenced or operation capacity reached");
      try {
        await admitAccount(caller);
        let ids = scopes.map(func((id, _, _)) = id);
        switch (await* latestInboxPreviewRows(caller, ids)) {
          case (#Err(reason)) { #Err(reason) };
          case (#Ok(previews)) {
            let versions = List.empty<(Text, ?{ id : Text; sequence : Nat64; edited_at_ms : ?Nat64 })>();
            for ((id, club, kind) in scopes.values()) {
              if (kind != "club" and kind != "team" and kind != "group") return #Err("Invalid inbox snapshot kind");
              let ?current = conversations.find(func(c) = c.id == id) else continue;
              if (current.club_id != club or inferConversationKind(current) != kind) continue;
              let ?(_, latest) = previews.find(func((conversation, _)) = conversation == id) else continue;
              let revision = latest.map(func(message) = {
                id = message.id; sequence = message.sequence; edited_at_ms = message.edited_at_ms
              });
              versions.add((id, revision));
            };
            #Ok(versions.toArray())
          };
        }
      } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Only member groups belong in the personal inbox. A larger club uses
  // the existing directory and bounded preview requests without truncating.
  public shared ({ caller }) func read_account_group_inbox(club_id : Text, repair_staff : ?Bool) : async {
    #Ok : ?[(Types.GroupSummary, ?Types.Message)]; #Err : Text
  } {
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) return #Err(reason) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account removal fenced or operation capacity reached");
      try {
        await admitAccount(caller);
        await* requireChatClubMembers(caller, [club_id]);
        if (repair_staff == ?true) {
          let staff = conversations.filter(func c = c.club_id == club_id and boundStaffKey(c) != null);
          await* repairManagedChatMembers(caller, club_id, null, staff);
        };
        func memberGroups() : [Types.GroupSummary] {
          let groups = List.empty<Types.GroupSummary>();
          for (meta in groupMetadata.values()) {
            if (meta.club_id == ?club_id and meta.team_id == null and meta.kind == "group" and
                meta.conversation_id != club_id and not meta.deleted) {
              let summary = toGroupSummary(caller, meta);
              if (summary.is_member) groups.add(summary);
            };
          };
          groups.toArray()
        };
        let groups = memberGroups();
        if (groups.size() > 20) return #Ok(null);
        let ids = groups.map(func(group) = group.conversation_id);
        switch (await* latestInboxPreviewRows(caller, ids)) {
          case (#Err(reason)) { #Err(reason) };
          case (#Ok(previews)) {
            let current = memberGroups();
            // Use the established path if the audience changed or if any
            // group could not produce a separately authorized preview row.
            if (current != groups or previews.size() != groups.size()) return #Ok(null);
            let rows = List.empty<(Types.GroupSummary, ?Types.Message)>();
            for (group in groups.values()) {
              let ?(_, latest) = previews.find(func((id, _)) = id == group.conversation_id) else return #Ok(null);
              rows.add((group, latest));
            };
            #Ok(?rows.toArray())
          };
        }
      } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  public shared ({ caller }) func read_account_list_latest_messages_page(conversation_id : Text, before : ?Nat64, limit : Nat16) : async { #Ok : Types.MessagePage; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireBatchedReadChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let latest = latestVisibleSequence(caller, conversation_id);
    switch (before) {
      case (?cursor) { if (cursor > latest) return #Err("Stale cursor") };
      case null {};
    };
    let cap : Nat64 = switch (before) { case (?cursor) { cursor }; case null { latest + 1 } };
    // Append-only messages remain in send order. Read backwards and stop after
    // the latest (limit + 1) matching entries, then reverse only the bounded
    // page. The extra entry proves an older page exists without scanning the
    // full log twice. No permission checks or cursor semantics are changed.
    let limit_n = Nat16.toNat(limit);
    var newest : [Types.Message] = [];
    var index = messages.size();
    while (index > 0 and newest.size() <= limit_n) {
      index -= 1;
      let m = messages[index];
      if (m.conversation_id == conversation_id and m.sequence < cap and messageVisible(caller, m)) {
        newest := newest.concat([m]);
      };
    };
    let has_older = newest.size() > limit_n;
    let page_size = if (has_older) limit_n else newest.size();
    let page_messages = Array.tabulate<Types.Message>(page_size, func(i) = newest[page_size - 1 - i]);
    let next_seq : ?Nat64 = if (has_older and page_size > 0) ?page_messages[0].sequence else null;
    #Ok({ messages = page_messages; next_sequence = next_seq; latest_sequence = latest })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_search_messages(conversation_id : Text, needle : Text, limit : Nat16) : async { #Ok : [Types.Message]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let lower_needle = Text.toLower(needle);
    var matches : [Types.Message] = [];
    var i = messages.size();
    while (i > 0 and matches.size() < Nat16.toNat(limit)) {
      i -= 1;
      let m = messages[i];
      if (m.conversation_id == conversation_id and messageVisible(caller, m) and not sealedThreadBody(conversation_id, m.body) and Text.contains(Text.toLower(m.body), #text lower_needle)) {
        matches := matches.concat([m]);
      };
    };
    #Ok(matches)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_reactions(conversation_id : Text) : async { #Ok : [Types.Reaction]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    // One pass each over messages and reactions (was messages x reactions with array rebuilds).
    let inChat = Map.empty<Text, ()>();
    for (m in messages.values()) { if (m.conversation_id == conversation_id) inChat.add(Text.compare, m.id, ()) };
    let collected = List.empty<Types.Reaction>();
    for (r in reactions.values()) { if (inChat.containsKey(Text.compare, r.message_id)) collected.add(r) };
    let result = collected.toArray();
    #Ok(result)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_open_conversation(conversation_id : Text, limit : Nat16) : async {
    #Ok : { page : Types.MessagePage; reactions : [Types.Reaction]; pins : ?[Types.PinnedMessage]; polls : [Types.PollResults]; sender_audience : ?Types.ChatSenderAudience };
    #Err : Text;
  } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireBatchedReadChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    if (limit == 0 or limit > 100) return #Err("Invalid page size");
    let cutoff = dmCutoff(caller, conversation_id);
    func visible(message : Types.Message) : Bool {
      switch (cutoff) { case (?at) message.created_at_ms > at; case null true }
    };
    let thread = latestInboxIndex().get(conversation_id);
    let newest = List.empty<Types.Message>();
    var latest : Nat64 = 0;
    let limit_n = Nat16.toNat(limit);
    switch (thread) {
      case (?entry) {
        if (cutoff == null) latest := entry.latest.sequence;
        var offset = List.size(entry.positions);
        // Retain storage order and the existing oldest-sequence cursor.
        // A legacy deletion cutoff needs a complete scan of this conversation
        // to find its highest visible sequence, never the service's whole log.
        while (offset > 0 and (cutoff != null or List.size(newest) <= limit_n)) {
          offset -= 1;
          let message = messages[List.at(entry.positions, offset)];
          if (visible(message)) {
            if (cutoff != null and message.sequence > latest) latest := message.sequence;
            if (List.size(newest) <= limit_n) List.add(newest, message);
          }
        }
      };
      case null {};
    };
    if (vetkeys_dm_threads.containsKey(conversation_id)) {
      latest := latestVisibleSequence(caller, conversation_id);
    };
    let pageSize = Nat.min(limit_n, List.size(newest));
    let page_messages = Array.tabulate<Types.Message>(pageSize, func(i) = List.at(newest, pageSize - 1 - i));
    let pageIds = Map.empty<Text, Bool>();
    var oldest : ?Nat64 = null;
    for (m in page_messages.values()) {
      pageIds.add(m.id, true);
      oldest := switch (oldest) { case (?previous) ?Nat64.min(previous, m.sequence); case null ?m.sequence };
    };
    let page_reactions = List.empty<Types.Reaction>();
    if (pageSize > 0) for (r in reactions.values()) {
      if (pageIds.containsKey(r.message_id)) List.add(page_reactions, r)
    };
    let pins : ?[Types.PinnedMessage] = if (caller.equal(Principal.anonymous()) or not canAccessConversation(caller, conversation_id)) {
      null
    } else {
      ?pinnedMessages.filter(func(p) {
        if (p.conversation_id != conversation_id) return false;
        let ?entry = thread else return false;
        entry.positions.values().any(func(position) {
          let message = messages[position];
          message.id == p.message_id and visible(message)
        })
      })
    };
    let next_seq = if (List.size(newest) > limit_n) oldest else null;
    // Use the already authorized conversation only for club-backed name routing.
    let sender_audience : ?Types.ChatSenderAudience = switch (getGroupMetadataForRead(conversation_id)) {
      case (?meta) {
        if (not meta.deleted and meta.club_id != null and
            (meta.kind == "team" or meta.kind == "club" or meta.kind == "group" or meta.kind == "club_admin")) {
          ?{
            conversation_id = meta.conversation_id;
            kind = meta.kind;
            club_id = meta.club_id;
            team_id = meta.team_id;
            members = meta.members;
          }
        } else null
      };
      case null { null };
    };
    #Ok({
      sender_audience;
      page = { messages = page_messages; next_sequence = next_seq; latest_sequence = latest };
      reactions = List.toArray(page_reactions);
      pins;
      polls = conversationPagePolls(conversation_id, page_messages);
    })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_unread_count(conversation_id : Text) : async { #Ok : Types.Unread; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    #Ok(unreadFor(caller, conversation_id))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_export_state() : async { #Ok : Types.State; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (not isGovernor(caller) and not hasBulkAccess(caller)) return #Err("Governor only");
    #Ok({ schema = 4; governor; roles; conversations; messages; receipts; unread; groupMetadata; clubMemberships; competitionAdmins; dmAttachmentsDisabled; groupRoles; joinRequests; polls; pollVotes; mutePreferences; dmLinks; forwardRecords; scheduledMessages; attachmentMetadata; reactions; clubDmSettings; userMessagingSettings; typingPings; pinnedMessages; contentReports })
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_group_metadata(conversation_id : Text) : async { #Ok : Types.GroupMetadata; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id) and not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    switch (getGroupMetadataForRead(conversation_id)) {
      case (?meta) { #Ok(meta) };
      case null { #Err("Group metadata not found") };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_can_dm_user(other : Principal) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (caller.equal(Principal.anonymous()) or other.equal(Principal.anonymous())) return false;
    if (caller.equal(other)) return false;
    if (isBlockedPair(caller, other)) return false;
    sharesClub(caller, other)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_dm_attachments_disabled(user : Principal) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    dmAttachmentsDisabled.any(func(p) = p.equal(user))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_is_competition_admin(conversation_id : Text) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    isCompetitionAdminFor(caller, conversation_id)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_mini_league_chat(club_id : Text, league_id : Text) : async { #Ok : ?Types.GroupSummary; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatClubMember(caller, club_id);
    if (caller.equal(Principal.anonymous())) return #Err("Forbidden");
    let matches = groupMetadata.filter(func(m) = not m.deleted and m.club_id == ?club_id and m.kind == "mini_league:" # league_id and m.members.any(func(p) = p.equal(caller)));
    if (matches.size() > 1) return #Err("Conflicting league chats");
    #Ok(if (matches.size() == 0) null else ?toGroupSummary(caller, matches[0]))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_groups_by_club(club_id : Text) : async { #Ok : [Types.GroupSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatClubMember(caller, club_id);
    if (not valid(club_id)) return #Err("Invalid club id");
    let privileged = isGovernor(caller) or hasRole(caller, "app_admin", null, null) or hasRole(caller, "club_admin", ?club_id, null);
    // Authoritative club membership was checked above. Ordinary members see
    // only groups they actually joined or that are explicitly discoverable;
    // invite-only coach/committee groups remain private.
    let matches = groupMetadata.filter(func(m) =
      m.club_id == ?club_id and m.team_id == null and not m.deleted and
      (privileged or m.members.any(func(p) = p.equal(caller)) or
       joinPolicyOf(m.conversation_id).join_policy != "invite_only")
    );
    let listed = Array.map<Types.GroupMetadata, Types.GroupSummary>(matches, func(m) = toGroupSummary(caller, m));
    // The standard club chat can exist without a GroupMetadata record.
    let canonical = conversations.filter(func(c) =
      c.id == club_id and c.club_id == club_id and c.team_id == null and
      c.participants.any(func(p) = p.equal(caller)) and
      not isGroupDeleted(c.id) and
      not matches.any(func(meta) = meta.conversation_id == c.id)
    ).map<Types.Conversation, Types.GroupSummary>(func(c) = {
      conversation_id = c.id; name = "Club chat"; kind = "group";
      club_id = ?club_id; team_id = null; avatar = null; description = null;
      member_count = Nat32.fromNat(c.participants.size()); is_member = true;
    });
    if (removalReceiver.denied(caller) or isFenced(club_id)) return #Err("Club access changed");
    #Ok(listed.concat(canonical))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_groups_by_team(team_id : Text) : async { #Ok : [Types.GroupSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (not valid(team_id)) return #Err("Invalid team id");
    var club_of_team = "";
    // Canonical team chats need not have a GroupMetadata row. Locate their
    // club from the original conversation before checking current membership.
    for (c in conversations.values()) {
      if (c.team_id == ?team_id and c.club_id != "dm") {
        if (club_of_team != "" and club_of_team != c.club_id) return #Err("Conflicting team chat owners");
        club_of_team := c.club_id;
      };
    };
    for (meta in groupMetadata.values()) {
      if (meta.team_id == ?team_id) {
        let candidate = Option.get(meta.club_id, "");
        if (candidate == "" or (club_of_team != "" and club_of_team != candidate)) return #Err("Conflicting team chat owners");
        club_of_team := candidate;
      };
    };
    if (club_of_team == "") return #Ok([]);
    await* requireChatClubMember(caller, club_of_team);
    let privileged = isGovernor(caller) or hasRole(caller, "app_admin", null, null) or
      hasRole(caller, "club_admin", ?club_of_team, null) or
      hasRole(caller, "team_admin", ?club_of_team, ?team_id) or
      hasRole(caller, "coach", ?club_of_team, ?team_id);
    let matches = groupMetadata.filter(func(meta) =
      meta.team_id == ?team_id and meta.club_id == ?club_of_team and not meta.deleted and
      (privileged or meta.members.any(func(p) = p.equal(caller)))
    );
    let listed = Array.map<Types.GroupMetadata, Types.GroupSummary>(matches, func(meta) = toGroupSummary(caller, meta));
    let canonical = conversations.filter(func(c) =
      c.team_id == ?team_id and c.club_id == club_of_team and
      c.participants.any(func(p) = p.equal(caller)) and
      not isGroupDeleted(c.id) and
      not matches.any(func(meta) = meta.conversation_id == c.id)
    ).map<Types.Conversation, Types.GroupSummary>(func(c) = {
      conversation_id = c.id; name = "Team chat"; kind = "team";
      club_id = ?club_of_team; team_id = ?team_id; avatar = null; description = null;
      member_count = Nat32.fromNat(c.participants.size()); is_member = true;
    });
    if (removalReceiver.denied(caller) or isFenced(club_of_team)) return #Err("Team access changed");
    #Ok(listed.concat(canonical))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_read_receipts(conversation_id : Text) : async { #Ok : [Types.Receipt]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canAccessConversation(caller, conversation_id) and not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    switch (vetkeys_dm_threads.get(conversation_id)) {
      case (?thread) {
        if (dmPair(caller, conversation_id) == null) return #Err("DM access denied");
        return #Ok(receipts.filter(func r = r.conversation_id == conversation_id and
          (switch (VetKeysDmStore.byId(thread, r.message_id)) {
            case (?message) encryptedMessageVisible(caller, conversation_id, message.created_at_ms);
            case null false;
          })));
      };
      case null {};
    };
    #Ok(receipts.filter(func(r) = r.conversation_id == conversation_id and messages.any(func(m) = m.id == r.message_id and messageVisible(caller, m))))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_my_unread_counts() : async [Types.UnreadSummary] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (caller.equal(Principal.anonymous())) return [];
    // Collect unread-positive participating conversations before asking the
    // live authority. Other users' chats and fully-read threads never trigger
    // external membership checks or enter the result.
    var candidates : [Types.Conversation] = [];
    var clubs : [Text] = [];
    var teams : [(Text, Text)] = [];
    for (conversation in conversations.values()) {
      if (conversation.participants.any(func(p) = p.equal(caller))) {
        let candidate = unreadFor(caller, conversation.id);
        if (candidate.count > 0) {
          candidates := candidates.concat([conversation]);
          if (requiresClubMembership(conversation)) {
            if (not clubs.any(func(id) = id == conversation.club_id))
              clubs := clubs.concat([conversation.club_id]);
            switch (conversation.team_id) {
              case (?team) {
                if (not teams.any(func((club, id)) = club == conversation.club_id and id == team))
                  teams := teams.concat([(conversation.club_id, team)]);
              };
              case null {};
            };
          };
        };
      };
    };
    // One bounded first-party club/team proof per batch instead of sequential
    // club then team admissions for each unread conversation. Missing, stale
    // or malformed authority fails closed, not as a misleading "all read".
    let ?proofs = await* readRecentChatScopeProofs(caller, clubs, teams)
      else throw Error.reject("Unread authorization unavailable; retry");
    var result : [Types.UnreadSummary] = [];
    for (conversation in candidates.vals()) {
      // Local roles, participants, team ownership and metadata can change
      // while the authority is awaited: only use the current matching scope.
      switch (conversations.find(func(c) = c.id == conversation.id)) {
        case null {};
        case (?current) {
          let visible = recentChatScopeAllowed(caller, conversation, proofs) and
            current.participants.any(func(p) = p.equal(caller)) and
            current.club_id == conversation.club_id and
            current.team_id == conversation.team_id and
            requiresClubMembership(current) == requiresClubMembership(conversation) and
            not isGroupDeleted(current.id);
          if (visible) {
            let u = unreadFor(caller, conversation.id);
            if (u.count > 0) {
              result := result.concat([{
                conversation_id = current.id;
                kind = inferConversationKind(current);
                count = u.count;
              }]);
            };
          };
        };
      };
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    result
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_deleted_groups() : async { #Ok : [Types.GroupMetadata]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (isGovernor(caller) or hasRole(caller, "app_admin", null, null)) {
      return #Ok(groupMetadata.filter(func(m) = m.deleted));
    };
    if (hasRole(caller, "club_admin", null, null)) {
      return #Ok(groupMetadata.filter(func(m) = m.deleted and (switch (m.club_id) { case (?c) { hasRole(caller, "club_admin", ?c, null) }; case null { false } })));
    };
    #Err("Admin access required")
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_dm_attachments_disabled() : async { #Ok : [Principal]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    #Ok(dmAttachmentsDisabled)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_club_dm_settings() : async { #Ok : [Types.ClubDmSettings]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    auth(caller);
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    #Ok(clubDmSettings)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_group_join_policy(conversation_id : Text) : async { join_policy : Text; category : ?Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    joinPolicyOf(conversation_id)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_open_groups(club_id : Text) : async { #Ok : [{ summary : Types.GroupSummary; join_policy : Text; category : ?Text; requested : Bool }]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatClubMember(caller, club_id);
    if (not valid(club_id)) return #Err("Invalid club id");
    var out : [{ summary : Types.GroupSummary; join_policy : Text; category : ?Text; requested : Bool }] = [];
    for (m in groupMetadata.values()) {
      if (m.club_id == ?club_id and m.team_id == null and not m.deleted) {
        let p = joinPolicyOf(m.conversation_id);
        if (p.join_policy != "invite_only") {
          let requested = joinRequests.any(func(r) = r.conversation_id == m.conversation_id and r.user.equal(caller) and r.status == "pending");
          out := out.concat([{ summary = toGroupSummary(caller, m); join_policy = p.join_policy; category = p.category; requested }]);
        };
      };
    };
    #Ok(out)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_join_requests(conversation_id : Text) : async { #Ok : [Types.JoinRequest]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not isGroupAdmin(caller, conversation_id)) return #Err("Group admin required");
    #Ok(joinRequests.filter(func(r) = r.conversation_id == conversation_id))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_poll_results(poll_id : Text) : async { #Ok : Types.PollResults; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requirePollChatAccess(caller, poll_id);
    switch (findPollIndex(poll_id)) {
      case null { #Err("Poll not found") };
      case (?i) {
        let poll = polls[i];
        if (not canAccessConversation(caller, poll.conversation_id)) return #Err("Conversation access forbidden");
        var counts = Array.repeat<Nat32>(0, poll.options.size());
        var total : Nat32 = 0;
        for (v in pollVotes.values()) {
          if (v.poll_id == poll_id) {
            let idx = Nat32.toNat(v.option_index);
            if (idx < counts.size()) {
              counts := Array.tabulate<Nat32>(counts.size(), func(pos) = if (pos == idx) counts[pos] + 1 else counts[pos]);
              total += 1;
            };
          };
        };
        #Ok({ poll; counts; total_votes = total; votes = ?pollVotes.filter(func(v) = v.poll_id == poll_id and Nat32.toNat(v.option_index) < poll.options.size()) })
      };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_mute_preferences(conversation_ids : [Text]) : async { #Ok : [(Text, Bool)]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (conversation_ids.size() > 300) return #Err("Too many ids");
    if (caller.equal(Principal.anonymous())) return #Ok(Array.map<Text, (Text, Bool)>(conversation_ids, func(id) = (id, false)));
    #Ok(Array.map<Text, (Text, Bool)>(conversation_ids, func(id) {
      var muted = false;
      for (m in mutePreferences.values()) {
        if (m.user.equal(caller) and m.conversation_id == id) { muted := m.muted };
      };
      (id, muted)
    }))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_group_metadata_multi(conversation_ids : [Text]) : async { #Ok : [Types.GroupMetadata]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (conversation_ids.size() > 300) return #Err("Too many ids");
    var out : [Types.GroupMetadata] = [];
    for (id in conversation_ids.values()) {
      await* requireChatAccess(caller, id);
      if (canReadTeamMessages(caller, id) or canAccessConversation(caller, id)) {
        switch (getGroupMetadataForRead(id)) { case (?meta) { out := out.concat([meta]) }; case null {} };
      };
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    #Ok(out)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_groups_by_clubs(club_ids : [Text]) : async { #Ok : [Types.GroupSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (club_ids.size() > 200) return #Err("Too many ids");
    await* requireChatClubMembers(caller, club_ids);
    let allowed = club_ids.filter(func(c) = valid(c));
    let matches = groupMetadata.filter(func(m) =
      m.team_id == null and not m.deleted and (switch (m.club_id) {
        case (?club) {
          allowed.any(func a = a == club) and (isGovernor(caller) or hasRole(caller, "app_admin", null, null) or
            hasRole(caller, "club_admin", ?club, null) or m.members.any(func p = p == caller) or
            joinPolicyOf(m.conversation_id).join_policy != "invite_only")
        };
        case null false;
      })
    );
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    #Ok(Array.map<Types.GroupMetadata, Types.GroupSummary>(matches, func(m) = toGroupSummary(caller, m)))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_mute_preference(conversation_id : Text) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return false;
    for (m in mutePreferences.values()) {
      if (m.user.equal(caller) and m.conversation_id == conversation_id) { return m.muted };
    };
    false
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_read_conversation_club(conversation_id : Text) : async { #Ok : ?Text; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (Principal.isAnonymous(caller)) return #Err("Sign in required");
    switch (findConversationIndex(conversation_id)) {
      case null { #Ok(null) };
      case (?i) { if (not canAccessConversation(caller, conversation_id)) #Err("Forbidden") else #Ok(?conversations[i].club_id) };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_messages_since(conversation_id : Text, since_ms : Nat64) : async { #Ok : [Types.MessageWithReactions]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (not canReadTeamMessages(caller, conversation_id)) return #Err("Conversation access forbidden");
    var result : [Types.MessageWithReactions] = [];
    for (m in messages.values()) {
      if (m.conversation_id == conversation_id and m.created_at_ms > since_ms and result.size() < 200) {
        result := result.concat([{ message = m; reactions = reactionsSummaryFor(m.id) }]);
      };
    };
    #Ok(result)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_get_user_messaging_settings() : async Types.UserMessagingSettings {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    for (s in userMessagingSettings.values()) { if (s.user.equal(caller)) { return s } };
    { user = caller; hide_message_preview = false; ai_catchup_enabled = false }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_unread_count_by_club(principal : Principal) : async { #Ok : [Types.ClubUnreadSummary]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (not caller.equal(principal) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Access forbidden");
    if (not removalReceiver.enter(principal)) return #Err("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(principal);
    var result : [Types.ClubUnreadSummary] = [];
    for (conversation in conversations.values()) {
      let visible = try { await* requireChatAccess(principal, conversation.id); true } catch (_) { false };
      if (visible and conversation.participants.any(func(p) = p.equal(principal))) {
        let u = unreadFor(principal, conversation.id);
        if (u.count > 0) {
          var found = false;
          result := Array.map<Types.ClubUnreadSummary, Types.ClubUnreadSummary>(result, func(s) = if (s.club_id == conversation.club_id) { found := true; { s with count = s.count + u.count } } else { s });
          if (not found) { result := result.concat([{ club_id = conversation.club_id; count = u.count }]) };
        };
      };
    };
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    if (removalReceiver.denied(principal)) throw Error.reject("Account removal fenced");
    #Ok(result)
    } finally { removalReceiver.leave(principal) };
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Live, exact-scope, per-request club/team evidence. One external account
  // admission covers up to 64 clubs and 64 (club,team) scopes per consensus
  // message. Larger legitimate inboxes are chunked, never silently truncated.
  // No result or membership proof is retained between requests.
  type ChatScopeProofs = {
    clubs : [(Text, Bool)];
    teams : [(Text, Text, Bool)];
  };

  func readRecentChatScopeProofs(
    user : Principal, clubIds : [Text], teamIds : [(Text, Text)]
  ) : async* ?ChatScopeProofs {
    if (clubIds.size() == 0 and teamIds.size() == 0)
      return ?{ clubs = []; teams = [] };
    let configured = clubDomainCanister;
    let ?cd = configured else return null;
    let authority : actor {
      read_chat_scope_access_batch : shared (
        Principal, [Text], [(Text, Text)]
      ) -> async { #Ok : ChatScopeProofs; #Err : Text };
    } = actor(cd.toText());

    var clubs : [(Text, Bool)] = [];
    var teams : [(Text, Text, Bool)] = [];
    var clubOffset : Nat = 0;
    var teamOffset : Nat = 0;
    while (clubOffset < clubIds.size() or teamOffset < teamIds.size()) {
      let clubCount = Nat.min(64, clubIds.size() - clubOffset);
      let teamCount = Nat.min(64, teamIds.size() - teamOffset);
      let clubChunk = Array.tabulate<Text>(clubCount, func(i) = clubIds[clubOffset + i]);
      let teamChunk = Array.tabulate<(Text, Text)>(teamCount, func(i) = teamIds[teamOffset + i]);
      let result = try {
        ?(await (with timeout = 15) authority.read_chat_scope_access_batch(user, clubChunk, teamChunk))
      } catch (_) { null };
      let ?(#Ok(proofs)) = result else return null;
      if (proofs.clubs.size() != clubCount or proofs.teams.size() != teamCount)
        return null;
      // The trusted service must echo only the exact requested scopes. A
      // mismatched or stale authority never becomes an authorisation grant.
      var i : Nat = 0;
      while (i < clubCount) {
        if (proofs.clubs[i].0 != clubChunk[i]) return null;
        i += 1;
      };
      i := 0;
      while (i < teamCount) {
        if (proofs.teams[i].0 != teamChunk[i].0 or proofs.teams[i].1 != teamChunk[i].1)
          return null;
        i += 1;
      };
      if (configured != clubDomainCanister or removalReceiver.denied(user))
        return null;
      clubs := clubs.concat(proofs.clubs);
      teams := teams.concat(proofs.teams);
      clubOffset += clubCount;
      teamOffset += teamCount;
    };
    ?{ clubs; teams }
  };

  // This mirrors requireChatAccess's split scope rules. The caller has
  // already established local participant candidacy, and will repeat the
  // participant/deleted/scope comparison immediately before return.
  func recentChatScopeAllowed(
    user : Principal, c : Types.Conversation, proofs : ChatScopeProofs
  ) : Bool {
    if (not requiresClubMembership(c)) return true;
    // Governor bypass applies only to club membership in the legacy path;
    // exact current team access is still mandatory.
    let clubAllowed = isGovernor(user) or
      proofs.clubs.any(func((club, allowed)) = club == c.club_id and allowed);
    if (not clubAllowed or isFenced(c.club_id)) return false;
    switch (c.team_id) {
      case null true;
      case (?team) proofs.teams.any(func((club, id, allowed)) =
        club == c.club_id and id == team and allowed
      );
    }
  };

  // Read-only chat page fast path: reuse the pinned first-party club authority
  // to check the exact club and team together, with one current admission.
  // DMs, broadcasts, competition chats and governor operations keep their
  // original independent access logic. No cross-call proof is cached.
  func requireBatchedReadChatAccess(subject : Principal, conversation_id : Text) : async* () {
    if (removalReceiver.denied(subject)) throw Error.reject("Account removal fenced");
    if (threadEncryptionEnabled and encryptedSharedThread(conversation_id)) {
      ignore await* threadEpoch(subject, conversation_id, true, true);
      return;
    };
    let captured = conversations.find(func(c) = c.id == conversation_id);
    let ?c = captured else {
      await* requireChatAccess(subject, conversation_id);
      return;
    };
    if (not requiresClubMembership(c) or isGovernor(subject)) {
      await* requireChatAccess(subject, conversation_id);
      return;
    };
    auth(subject);
    let teams : [(Text, Text)] = switch (c.team_id) {
      case (?team) [(c.club_id, team)];
      case null [];
    };
    let ?proofs = await* readRecentChatScopeProofs(subject, [c.club_id], teams)
      else throw Error.reject("Chat authority unavailable; retry");
    if (not recentChatScopeAllowed(subject, c, proofs))
      throw Error.reject("Chat access forbidden or team revoked");
    await* repairManagedChatMembers(subject, c.club_id, c.team_id, [c]);
    let ?fresh = conversations.find(func(current) = current.id == conversation_id)
      else throw Error.reject("Conversation no longer exists");
    if (fresh.club_id != c.club_id or fresh.team_id != c.team_id or
        not requiresClubMembership(fresh) or removalReceiver.denied(subject) or
        isFenced(c.club_id))
      throw Error.reject("Conversation authorization changed");
  };

  public shared ({ caller }) func read_account_recent_conversations(principal : Principal, limit : Nat16) : async { #Ok : [Types.RecentConversation]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (not caller.equal(principal) and not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("Access forbidden");
    if (not removalReceiver.enter(principal)) return #Err("Account removal fenced or operation capacity reached");
    try {
    // Self-reads have already admitted this exact subject above, with no
    // intervening await. Do not repeat the expensive identity-service call.
    // Elevated cross-principal requests must still admit their subject.
    if (not caller.equal(principal)) { await admitAccount(principal) };
    if (limit == 0 or limit > 100) return #Err("Invalid limit");
    // Participants and non-deleted group state are local prefilters, never
    // authority grants. Collect every distinct exact club/team scope first.
    let candidates = conversations.filter(func(c) =
      c.participants.any(func(p) = p.equal(principal)) and not isGroupDeleted(c.id) and conversationVisible(principal, c)
    );
    var clubs : [Text] = [];
    var teams : [(Text, Text)] = [];
    for (c in candidates.vals()) {
      if (requiresClubMembership(c)) {
        if (not clubs.any(func(id) = id == c.club_id))
          clubs := clubs.concat([c.club_id]);
        switch (c.team_id) {
          case (?team) {
            if (not teams.any(func((club, id)) = club == c.club_id and id == team))
              teams := teams.concat([(c.club_id, team)]);
          };
          case null {};
        };
      };
    };
    // A missing, old or drifting club authority fails CLOSED. It returns an
    // explicit retryable Err rather than a misleading empty inbox.
    let ?initial = await* readRecentChatScopeProofs(principal, clubs, teams)
      else return #Err("Chat authorization temporarily unavailable");
    var entries : [Types.Conversation] = [];
    for (c in candidates.vals()) {
      let current = conversations.find(func(item) = item.id == c.id);
      switch (current) {
        case (?item) {
          if (recentChatScopeAllowed(principal, c, initial)
            and item.participants.any(func(p) = p.equal(principal))
            and not isGroupDeleted(c.id)
            and item.club_id == c.club_id and item.team_id == c.team_id
            and requiresClubMembership(item) == requiresClubMembership(c)) {
            entries := entries.concat([c]);
          };
        };
        case null {};
      };
    };

    // Second live authority snapshot: a revoked club, team, linked identity,
    // deletion or changed service binding cannot carry a prior proof into the
    // returned inbox. Do not persist snapshots between ChatGPT tool calls.
    let ?freshProofs = await* readRecentChatScopeProofs(principal, clubs, teams)
      else return #Err("Chat authorization changed; retry");
    var authorized : [Types.RecentConversation] = [];
    for (candidate in entries.vals()) {
      let fresh = conversations.find(func(item) = item.id == candidate.id);
      switch (fresh) {
        case (?current) {
          if (recentChatScopeAllowed(principal, candidate, freshProofs)
            and current.participants.any(func(p) = p.equal(principal))
            and conversationVisible(principal, current)
            and not isGroupDeleted(candidate.id)
            and current.club_id == candidate.club_id
            and current.team_id == candidate.team_id
            and requiresClubMembership(current) == requiresClubMembership(candidate)) {
            let lastSeq : Nat64 = latestVisibleSequence(principal, current.id);
            authorized := authorized.concat([{
              conversation_id = current.id;
              kind = inferConversationKind(current);
              last_message_sequence = lastSeq;
              last_message_at_ms = null;
            }]);
          };
        };
        case null {};
      };
    };
    let sorted = authorized.sort(func(a, b) = Nat64.compare(b.last_message_sequence, a.last_message_sequence));
    let take = if (sorted.size() < Nat16.toNat(limit)) sorted.size() else Nat16.toNat(limit);
    if (removalReceiver.denied(caller)) throw Error.reject("Account removal fenced");
    if (removalReceiver.denied(principal)) throw Error.reject("Account removal fenced");
    #Ok(Array.tabulate<Types.RecentConversation>(take, func(i) = sorted[i]))
    } finally { removalReceiver.leave(principal) };
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_all_online_users() : async { #Ok : [Types.OnlineUser]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not isGovernor(caller) and not hasRole(caller, "app_admin", null, null)) return #Err("App admin required");
    let now = nowMs();
    let windowMs : Nat64 = 150_000;
    let online = presence.filter(func(entry) = entry.last_seen_ms + windowMs >= now);
    #Ok(online.map<Types.PresencePing, Types.OnlineUser>(func(entry) = { user = entry.user; last_seen_ms = entry.last_seen_ms; platform = entry.platform }))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_online_count(conversation_id : Text) : async { #Ok : Nat64; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    let now = nowMs();
    let windowMs : Nat64 = 150_000;
    var count : Nat64 = 0;
    for (c in conversations.values()) {
      if (c.id == conversation_id) {
        for (p in c.participants.values()) {
          if (not p.equal(caller)) {
            let online = presence.any(func(entry) =
              entry.user.equal(p) and entry.last_seen_ms + windowMs >= now
            );
            if (online) { count += 1 };
          };
        };
      };
    };
    #Ok(count)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_typing(conversation_id : Text) : async { #Ok : [Types.TypingUser]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    let now = nowMs();
    let active = typingPings.filter(func(p) =
      p.conversation_id == conversation_id and
      not p.user.equal(caller) and
      p.last_typed_ms + TYPING_TTL_MS >= now
    );
    #Ok(active.map<Types.TypingPing, Types.TypingUser>(func(p) = { user = p.user; name = p.name }))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_pinned_messages(conversation_id : Text) : async { #Ok : [Types.PinnedMessage]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    await* requireChatAccess(caller, conversation_id);
    if (caller.equal(Principal.anonymous())) return #Err("Authenticated caller required");
    if (not canAccessConversation(caller, conversation_id)) return #Err("Conversation access forbidden");
    #Ok(visiblePins(caller, conversation_id))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_content_reports(status : ?Text) : async { #Ok : [Types.ContentReport]; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (not (isGovernor(caller) or hasRole(caller, "app_admin", null, null))) return #Err("App admin required");
    switch (status) {
      case null { #Ok(contentReports) };
      case (?s) { #Ok(contentReports.filter(func(r) = r.status == s)) };
    }
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_list_blocked_users() : async [Principal] {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    if (caller.equal(Principal.anonymous())) return [];
    let mine = blockedUsers.filter(func(entry) = entry.blocker.equal(caller));
    Array.map<Types.BlockedUser, Principal>(mine, func(entry) = entry.blocked)
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func read_account_has_blocked(user : Principal) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not removalReceiver.enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
    await admitAccount(caller);
    blockedUsers.any(func(entry) = entry.blocker.equal(caller) and entry.blocked.equal(user))
  
    } finally { removalReceiver.leave(caller) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Trusted delegation checks the original human, never the queue's identity.
  public shared ({ caller }) func read_native_push_access(subject : Principal, conversation_id : Text) : async Bool {
    let configured = notificationQueueCanister;
    if (configured != ?caller) return false;
    if (not removalReceiver.enter(subject)) return false;
    try {
      if (dmConfigured and (Text.startsWith(conversation_id, #text "dm-v2-") or vetkeys_dm_threads.containsKey(conversation_id))) {
        try { ignore await* authorizeVetKeysDm(subject, conversation_id) } catch (_) { return false };
        let ?thread = vetkeys_dm_threads.get(conversation_id) else return false;
        let ?latest = VetKeysDmStore.latest(thread) else return false;
        return configured == notificationQueueCanister and encryptedMessageVisible(subject, conversation_id, latest.created_at_ms) and
          not mutePreferences.any(func m = m.user == subject and m.conversation_id == conversation_id and m.muted);
      };
      await admitAccount(subject);
      try { await* requireChatAccess(subject, conversation_id) } catch (_) { return false };
      configured == notificationQueueCanister and not removalReceiver.denied(subject) and not convFenced(conversation_id) and
        canReadTeamMessages(subject, conversation_id) and
        not mutePreferences.any(func m = m.user == subject and m.conversation_id == conversation_id and m.muted)
    } finally { removalReceiver.leave(subject) }
  };

  public shared ({ caller }) func read_native_dm_notice_access(subject : Principal, conversation_id : Text, key : Text) : async Bool {
    if (notificationQueueCanister != ?caller) return false;
    let ?messageId = Text.stripStart(key, #text ("encrypted-" # conversation_id # "-")) else return false;
    if (messageId == "" or messageId.size() > 128 or not removalReceiver.enter(subject)) return false;
    try {
      try { ignore await* authorizeVetKeysDm(subject, conversation_id) } catch (_) { return false };
      let ?thread = vetkeys_dm_threads.get(conversation_id) else return false;
      let ?message = VetKeysDmStore.byId(thread, messageId) else return false;
      notificationQueueCanister == ?caller and encryptedMessageVisible(subject, conversation_id, message.created_at_ms) and
      not mutePreferences.any(func m = m.user == subject and m.conversation_id == conversation_id and m.muted)
    } finally { removalReceiver.leave(subject) }
  };

  public shared ({ caller }) func read_account_can_read_digest(subject : Principal, conversation_id : Text) : async Bool {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    let configured = notificationQueueCanister;
    if (configured != ?caller) return false;
    if (not removalReceiver.enter(subject)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {

    await admitAccount(subject);
    try { await* requireChatAccess(subject, conversation_id) } catch (_) { return false };
    configured == notificationQueueCanister and not convFenced(conversation_id) and canReadTeamMessages(subject, conversation_id)
  
    } finally { removalReceiver.leave(subject) };
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  // Resource-specific delegation; this returns no message bodies or participants.
  public shared ({ caller }) func read_vault_chat_access(subject : Principal, chat_type : Text, chat_id : Text) : async { #Ok : { club : Text; team : ?Text; can_manage : Bool }; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (vaultDomainCanister != ?caller) return #Err("Vault authority required");
    if (not removalReceiver.enter(subject)) return #Err("Account fenced");
    try {
      await admitAccount(subject);
      let conversation = conversations.find(func c =
        (chat_type == "team" and c.team_id == ?chat_id) or
        (chat_type == "club" and c.club_id == chat_id and c.team_id == null and inferConversationKind(c) == "club") or
        (chat_type == "group" and c.id == chat_id)) ?? return #Err("Conversation not found");
      try { await* requireChatAccess(subject, conversation.id) } catch (_) { return #Err("Conversation access forbidden") };
      if (vaultDomainCanister != ?caller or conversations.find(func c = c.id == conversation.id) != ?conversation or not canAccessConversation(subject, conversation.id) or convFenced(conversation.id)) return #Err("Conversation access forbidden");
      let manager = isGovernor(subject) or isGroupAdmin(subject, conversation.id) or hasRole(subject, "club_admin", ?conversation.club_id, null) or
        (conversation.team_id != null and (hasRole(subject, "team_admin", ?conversation.club_id, conversation.team_id) or hasRole(subject, "coach", ?conversation.club_id, conversation.team_id)));
      #Ok({ club = conversation.club_id; team = conversation.team_id; can_manage = manager })
    } finally { removalReceiver.leave(subject) }
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  public shared ({ caller }) func set_vault_domain_canister(id : Principal) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    if (not isGovernor(caller) or id.equal(Principal.anonymous())) return #Err("Governor required");
    vaultDomainCanister := ?id; #Ok
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func prepare_account_removal(request : RemovalReceiver.Request) : async { #Ok; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    switch (removalReceiver.prepare(caller, request)) {
      case (#Err(e)) #Err(e);
      case (#Ok) {
        if (threadEncryptionEnabled) encrypted_broadcast_floor := broadcastEpoch() + 1;
        if (dmPiiAuthority != null) {
          for (link in dmLinks.values()) {
            if (request.subjects.any(func p = p == link.a or p == link.b)) {
              ignore privateChatWsPoke(link.conversation_id, 0, [link.a, link.b]);
            };
          };
        };
        // Cancel only unfinished local schedules; preserve historical messages.
        scheduledMessages := scheduledMessages.filter(func(s) = s.replayed_at_ms != null or not request.subjects.any(func(p) = p.equal(s.sender)));
        removeChatNoticeParticipants(removalReceiver.denied);
        #Ok
      }
    }
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  public shared ({ caller }) func read_account_removal_drain(request : RemovalReceiver.Request) : async { #Ok : RemovalReceiver.Receipt; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    // Timer-originated sweeps remain conservative pending work; each outgoing
    // reminder also has an original-subject hold through its queue reply.
    removalReceiver.receipt(caller, request, Principal.fromActor(this), if (photoReminderSweepRunning) 1 else 0)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };

  public shared ({ caller }) func seal_account_removal(request : RemovalReceiver.Request) : async { #Ok : RemovalReceiver.Receipt; #Err : Text } {
    let privateWriterLease = switch (privateNameWriterGate.enter()) { case (#Ok(key)) key; case (#Err(reason)) throw Error.reject(reason) };
    try {

    // Timer-originated sweeps remain conservative pending work; each outgoing
    // reminder also has an original-subject hold through its queue reply.
    removalReceiver.seal(caller, request, Principal.fromActor(this), if (photoReminderSweepRunning) 1 else 0)
  
    } finally { privateNameWriterGate.leave(privateWriterLease) };
  };
  func dmPair(subject : Principal, id : Text) : ?Types.Conversation {
    if (not valid(id) or Text.contains(id, #char '\u{1f}')) return null;
    let ?conversation = conversations.find(func c = c.id == id) else return null;
    if (not VetKeysDmPolicy.permitted(subject, conversation.club_id, conversation.team_id, conversation.participants,
      conversation.participants.any(func p = isBlockedPair(subject, p)),
      convFenced(id) or conversation.participants.any(func p = removalReceiver.denied(p)))) return null;
    if (not dmLinks.any(func link = link.conversation_id == id
      and conversation.participants.any(func p = p == link.a)
      and conversation.participants.any(func p = p == link.b)
      and link.a != link.b)) return null;
    switch (vetkeys_dm_audiences.get(id)) {
      case (?audience) { if (conversation.participants != audience) return null };
      case null {};
    };
    switch (getGroupMetadataFor(id)) {
      case (?m) { if (m.deleted or m.kind != "direct" or m.admin_only_posting) return null };
      case null {};
    };
    ?conversation
  };

  func authorizeVetKeysDm(subject : Principal, id : Text) : async* Types.Conversation {
    if (not nativeDmReady() or not AccountProtection.valid(accountProtectionMode))
      throw Error.reject("Encrypted DM is unavailable");
    if (retainedProdDm(id)) throw Error.reject("Start a new encrypted DM to continue");
    let opening = dmPair(subject, id) ?? throw Error.reject("Exact participant-only DM required");
    let peer = opening.participants.find(func p = p != subject) ?? throw Error.reject("DM peer unavailable");
    if (not removalReceiver.enter(peer)) throw Error.reject("Account fenced");
    try {
      // One consensus snapshot from the same pinned admission authority.
      let identity : actor {
        read_principal_eligibilities : shared ([Principal]) -> async { #Ok : [AccountAdmission.Evidence]; #Err : Text }
      } = actor(dmIdentity.toText());
      let proof = await (with timeout = 10) identity.read_principal_eligibilities([subject, peer]);
      let #Ok(evidence) = proof else throw Error.reject("Account admission denied or unavailable");
      if (evidence.size() != 2 or not AccountAdmission.matches(subject, evidence[0]) or not AccountAdmission.matches(peer, evidence[1]))
        throw Error.reject("Account admission denied or unavailable");
      let closing = dmPair(subject, id) ?? throw Error.reject("DM access changed");
      if (closing.participants != opening.participants) throw Error.reject("DM participants changed");
      closing
    } finally { removalReceiver.leave(peer) }
  };

  public shared ({ caller }) func authorize_dm_vetkey(subject : Principal, id : Text) : async Bool {
    if (not dmConfigured or dmPiiAuthority != ?caller or subject.isAnonymous()) return false;
    if (not removalReceiver.enter(subject)) return false;
    try {
      let conversation = await* authorizeVetKeysDm(subject, id);
      vetkeys_dm_audiences.add(id, conversation.participants);
      true
    } catch (_) { false } finally { removalReceiver.leave(subject) }
  };

  // A device may reuse a previously verified key only after the exact same
  // live participant, block, account and retained-conversation checks.
  public shared ({ caller }) func read_dm_vetkey_access(id : Text) : async Bool {
    if (caller.isAnonymous() or not removalReceiver.enter(caller)) return false;
    try {
      ignore await* authorizeVetKeysDm(caller, id);
      true
    } catch (_) { false } finally { removalReceiver.leave(caller) }
  };

  // DEV DM ids cannot include the separator. Keep sign-in and trusted-device
  // wraps disjoint while preserving existing stable keys and history.
  func dmAudienceKey(id : Text, signIn : Bool) : Text = if (signIn) "\u{1f}" # id else id;

  func purgeDmAudiences(id : Text) {
    if (Text.contains(id, #char '\u{1f}')) return;
    dm_account_audiences.remove(id);
    dm_account_audiences.remove(dmAudienceKey(id, true));
  };

  func dmAccountRecipients(caller : Principal, id : Text, pair : Types.Conversation, signIn : Bool) : async* ?[DmAccountAudience.Recipient] {
    let identity : actor {
      read_dev_dm_encryption_recipients : shared (Principal, Principal) -> async { #Ok : ?[DmAccountAudience.Recipient]; #Err : Text }
    } = actor(DevDmAuthorities.identity().toText());
    let a = pair.participants[0];
    let b = pair.participants[1];
    let reply = await (with timeout = 15) identity.read_dev_dm_encryption_recipients(a, b);
    let #Ok(result) = reply else throw Error.reject("DM participant eligibility unavailable");
    let closing = dmPair(caller, id) ?? throw Error.reject("DM access changed");
    if (closing.participants != pair.participants) throw Error.reject("DM participants changed");
    let ?rows = result else return null;
    if (rows.size() != 2 or rows[0].principal != a or rows[1].principal != b or rows[0].account == rows[1].account or
        rows.any(func r = r.account == "" or r.account.size() > 128 or r.generation == 0)) throw Error.reject("Invalid DM encryption roster");
    if (signIn) ?rows.map(func r : DmAccountAudience.Recipient = {
      principal = r.principal;
      account = r.principal.toText();
      generation = 1;
    }) else ?rows
  };

  type DmAudiencePlanResult = { #Ok : ?DmAccountAudience.Plan; #Err : Text };
  type DmAudienceWrapResult = { #Ok : DmAccountAudience.PersonalWrap; #Err : Text };

  public shared ({ caller }) func plan_dm_account_audience(id : Text) : async DmAudiencePlanResult {
    await* planDmAudience(caller, id, false)
  };

  public shared ({ caller }) func plan_dm_sign_in_audience(id : Text) : async DmAudiencePlanResult {
    await* planDmAudience(caller, id, true)
  };

  func planDmAudience(caller : Principal, id : Text, signIn : Bool) : async* DmAudiencePlanResult {
    if (not dmAccountEncryption) return #Ok(null);
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      let pair = await* authorizeVetKeysDm(caller, id);
      let ?recipients = await* dmAccountRecipients(caller, id, pair, signIn) else return #Err("DM audience unavailable");
      #Ok(?DmAccountAudience.plan(dm_account_audiences.get(dmAudienceKey(id, signIn)), recipients))
    } catch (_) { #Err("DM audience is unavailable") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func publish_dm_account_audience(id : Text, previous : Nat64, wrapped : [DmAccountAudience.Wrap]) : async DmAudienceWrapResult {
    await* publishDmAudience(caller, id, previous, wrapped, false)
  };

  public shared ({ caller }) func publish_dm_sign_in_audience(id : Text, previous : Nat64, wrapped : [DmAccountAudience.Wrap]) : async DmAudienceWrapResult {
    await* publishDmAudience(caller, id, previous, wrapped, true)
  };

  func publishDmAudience(caller : Principal, id : Text, previous : Nat64, wrapped : [DmAccountAudience.Wrap], signIn : Bool) : async* DmAudienceWrapResult {
    if (not dmAccountEncryption or wrapped.size() != 2 or not removalReceiver.enter(caller)) return #Err("DM audience is unavailable");
    try {
      let pair = await* authorizeVetKeysDm(caller, id);
      let ?recipients = await* dmAccountRecipients(caller, id, pair, signIn) else return #Err("DM audience unavailable");
      let key = dmAudienceKey(id, signIn);
      let thread = dm_account_audiences.get(key) ?? DmAccountAudience.empty();
      let ?epoch = DmAccountAudience.publish(thread, previous, recipients, wrapped) else return #Err("DM audience changed; reload before sending");
      dm_account_audiences.add(key, thread);
      let ?me = recipients.find(func row = row.principal == caller) else return #Err("DM audience access denied");
      let ?personal = DmAccountAudience.personal(epoch, caller, me.account) else return #Err("DM audience access denied");
      #Ok(personal)
    } catch (_) { #Err("DM audience access denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_dm_account_audience(id : Text, epoch : Nat64, message_id : ?Text) : async DmAudienceWrapResult {
    await* readDmAudience(caller, id, epoch, message_id, false)
  };

  public shared ({ caller }) func read_dm_sign_in_audience(id : Text, epoch : Nat64, message_id : ?Text) : async DmAudienceWrapResult {
    await* readDmAudience(caller, id, epoch, message_id, true)
  };

  func readDmAudience(caller : Principal, id : Text, epoch : Nat64, message_id : ?Text, signIn : Bool) : async* DmAudienceWrapResult {
    if (not dmAccountEncryption or not removalReceiver.enter(caller)) return #Err("DM audience is unavailable");
    try {
      let pair = await* authorizeVetKeysDm(caller, id);
      let ?recipients = await* dmAccountRecipients(caller, id, pair, signIn) else return #Err("DM audience unavailable");
      let ?state = dm_account_audiences.get(dmAudienceKey(id, signIn)) else return #Err("DM audience unavailable");
      let ?entry = state.epochs.get(epoch) else return #Err("DM audience unavailable");
      switch (message_id) {
        case null {
          if (state.current != epoch or not DmAccountAudience.matches(entry, recipients)) return #Err("DM audience changed");
        };
        case (?mid) {
          if (mid.size() > 128) return #Err("DM history access denied");
          let ?history = vetkeys_dm_threads.get(id) else return #Err("DM history access denied");
          let ?message = VetKeysDmStore.byId(history, mid) else return #Err("DM history access denied");
          if (not encryptedMessageVisible(caller, id, message.created_at_ms)) return #Err("DM history access denied");
          let version : Nat = if (signIn) 4 else 3;
          let reactionEpoch = if (signIn) DmAccountAudience.signInEpoch else DmAccountAudience.messageEpoch;
          let messageInEpoch = message.envelope.version == version and VetKeysDmEnvelope.accountEpoch(message.envelope) == ?epoch;
          let reactionInEpoch = switch (vetkeys_dm_reactions.get(id)) {
            case (?reactions) (reactions.get(mid) ?? []).any(func row = reactionEpoch(row.ciphertext) == ?epoch);
            case null false;
          };
          if (not messageInEpoch and not reactionInEpoch) return #Err("DM history access denied");
        };
      };
      let ?me = recipients.find(func row = row.principal == caller) else return #Err("DM audience access denied");
      let ?wrap = DmAccountAudience.personal(entry, caller, me.account) else return #Err("DM audience access denied");
      #Ok(wrap)
    } catch (_) { #Err("DM audience access denied") } finally { removalReceiver.leave(caller) }
  };

  // Called explicitly by the DEV governor after upgrading. The account, plain
  // conversation metadata, non-MLS history and PII stores are untouched.
  public shared ({ caller }) func retire_dev_dm_mls() : async { #Ok; #Err : Text } {
    if (prodDm or not dmConfigured or not isGovernor(caller)) return #Err("Pinned DEV messaging authority and governor required");
    if (dm_legacy_retired) return #Ok;
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(k)) k; case (#Err(e)) return #Err(e) };
    try {
      let legacy = private_chat_ciphertext;
      let archives = private_chat_archives;
      let legacyIds = Map.empty<Text, Bool>();
      for ((id, _) in legacy.entries()) { legacyIds.add(id, true) };
      for ((_, row) in archives.entries()) { legacyIds.add(row.conversation_id, true) };
      receipts := receipts.filter(func r = legacyIds.get(r.conversation_id) == null);
      unread := unread.filter(func r = legacyIds.get(r.conversation_id) == null);
      private_chat_ciphertext := Map.empty();
      private_chat_archives := Map.empty();
      private_chat_devices := Map.empty();
      private_chat_replacement_confirmations := Map.empty();
      private_chat_packages := Map.empty();
      private_chat_spares := Map.empty();
      private_chat_claims := Map.empty();
      private_chat_backups := Map.empty();
      dm_legacy_retired := true;
      #Ok
    } finally { privateNameWriterGate.leave(lease) }
  };

  public shared ({ caller }) func send_dm_vetkeys(id : Text, envelope : VetKeysDmEnvelope.Envelope) : async { #Ok : VetKeysDmEnvelope.Receipt; #Err : Text } {
    await* sendDmEnvelope(caller, id, envelope, null, [])
  };

  public shared ({ caller }) func send_dm_vetkeys_with_reply(id : Text, envelope : VetKeysDmEnvelope.Envelope, reply_id : Text) : async { #Ok : VetKeysDmEnvelope.Receipt; #Err : Text } {
    await* sendDmEnvelope(caller, id, envelope, ?reply_id, [])
  };

  public shared ({ caller }) func send_dm_vetkeys_with_previews(id : Text, envelope : VetKeysDmEnvelope.Envelope, native_previews : [NativeChatPreview.Sealed], reply_id : ?Text) : async { #Ok : VetKeysDmEnvelope.Receipt; #Err : Text } {
    await* sendDmEnvelope(caller, id, envelope, reply_id, native_previews)
  };

  func sendDmEnvelope(caller : Principal, id : Text, envelope : VetKeysDmEnvelope.Envelope, reply_id : ?Text, previews : [NativeChatPreview.Sealed]) : async* { #Ok : VetKeysDmEnvelope.Receipt; #Err : Text } {
    switch (dm_account_jobs.get(id)) {
      case (?thread) {
        switch (thread.get(DmAccountSchedule.key(caller, envelope.message_id))) {
          case (?job) { if (job.author == caller and job.status != #Sent) return #Err("Message identifier reserved for a schedule") };
          case null {};
        };
      };
      case null {};
    };
    await* storeDmEnvelope(caller, id, envelope, func() = true, reply_id, previews)
  };

  func storeDmEnvelope(caller : Principal, id : Text, envelope : VetKeysDmEnvelope.Envelope, mayCommit : () -> Bool, reply_id : ?Text, previews : [NativeChatPreview.Sealed]) : async* { #Ok : VetKeysDmEnvelope.Receipt; #Err : Text } {
    if (not VetKeysDmEnvelope.valid(envelope)) return #Err("Invalid ciphertext envelope");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(k)) k; case (#Err(e)) return #Err(e) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account fenced");
      try {
        let conversation = await* authorizeVetKeysDm(caller, id);
        switch (vetkeys_dm_threads.get(id)) {
          case (?existing) {
            switch (VetKeysDmStore.byId(existing, envelope.message_id)) {
              case (?row) { if (VetKeysDmEnvelope.matches(row, caller, envelope)) return #Ok(row); return #Err("Message ID already bound") };
              case null {};
            };
          };
          case null {};
        };
        let audience = if (envelope.version >= 3) {
          if (not dmAccountEncryption) return #Err("DM account encryption is disabled");
          let signIn = envelope.version == 4;
          let ?recipients = await* dmAccountRecipients(caller, id, conversation, signIn) else return #Err("DM audience unavailable");
          ?(signIn, recipients)
        } else {
          if (dmAccountEncryption) return #Err("Account-encrypted DM required");
          null
        };
        switch (await* directWriteDenial(caller, conversation)) {
          case (?reason) return #Err(reason);
          case null {};
        };
        switch (audience) {
          case (?(signIn, recipients)) {
            if (not dmAccountEncryption) return #Err("DM account encryption is disabled");
            let ?state = dm_account_audiences.get(dmAudienceKey(id, signIn)) else return #Err("DM audience unavailable");
            let plan = DmAccountAudience.plan(?state, recipients);
            if (plan.current == null or VetKeysDmEnvelope.accountEpoch(envelope) != plan.current) return #Err("DM audience changed; encrypt again");
          };
          case null { if (dmAccountEncryption) return #Err("Account-encrypted DM required") };
        };
        if (not mayCommit()) return #Err("Scheduled DM was cancelled");
        let replyAuthor = switch (reply_id) {
          case null "";
          case (?target) {
            let ?existing = vetkeys_dm_threads.get(id) else return #Err("Reply target is unavailable");
            let ?prior = VetKeysDmStore.byId(existing, target) else return #Err("Reply target is unavailable");
            if (not encryptedMessageVisible(caller, id, prior.created_at_ms)) return #Err("Reply target is unavailable");
            prior.sender.toText()
          };
        };
        vetkeys_dm_audiences.add(id, conversation.participants);
        let thread = switch (vetkeys_dm_threads.get(id)) {
          case (?thread) thread;
          case null {
            let thread = VetKeysDmStore.empty();
            // Ordinary history uses a different sequence. Reset its read
            // frontier on the first native message without removing history.
            unread := unread.filter(func row = row.conversation_id != id);
            receipts := receipts.filter(func row = row.conversation_id != id);
            vetkeys_dm_threads.add(id, thread);
            thread
          };
        };
        switch (VetKeysDmStore.byId(thread, envelope.message_id)) {
          case (?r) { if (VetKeysDmEnvelope.matches(r, caller, envelope)) return #Ok(r); return #Err("Message ID already bound") };
          case null {};
        };
        var at = nowMs();
        for (participant in conversation.participants.values()) {
          switch (dmCutoff(participant, id)) {
            case (?cutoff) { at := Nat64.max(at, cutoff + 1) };
            case null {};
          };
        };
        switch (VetKeysDmStore.latest(thread)) {
          case (?latest) { at := Nat64.max(at, latest.created_at_ms) };
          case null {};
        };
        let receipt = VetKeysDmStore.append(thread, envelope, caller, at);
        ignore privateChatNotify(id, envelope.message_id, caller, replyAuthor, if (previews.size() <= NativeChatPreview.maxTargets) previews else []);
        ignore privateChatWsPoke(id, receipt.sequence, conversation.participants);
        #Ok(receipt)
      } catch (_) { #Err("DM access denied") } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  transient var dmScheduleTimer : ?Nat = null;
  transient var dmScheduleBusy = false;
  type DmScheduledPreview = { author : Principal; peer : Principal; at : Nat64; sealed : [NativeChatPreview.Sealed] };
  let dmScheduledPreviews : Map.Map<Text, DmScheduledPreview>;

  func dmScheduledPreviewKey(conversation : Text, jobKey : Text) : Text = conversation # "\u{1F}" # jobKey;

  func removeDmScheduleReferences(at : Nat64, remove : (DmAccountSchedule.Reference) -> Bool) {
    let ?queued = dm_account_due.get(at) else return;
    let rest = queued.filter(func reference = not remove(reference));
    if (rest.size() == 0) dm_account_due.remove(at) else dm_account_due.add(at, rest)
  };

  func purgeDmSchedules(conversation : Text) {
    let ?thread = dm_account_jobs.get(conversation) else return;
    for ((key, job) in thread.entries()) {
      if (job.status == #Pending) removeDmScheduleReferences(job.at, func reference = reference.conversation == conversation);
      ignore dmScheduledPreviews.remove(dmScheduledPreviewKey(conversation, key));
    };
    dm_account_jobs.remove(conversation);
  };

  func armDmSchedule<system>() {
    if (not dmAccountEncryption or dmScheduleBusy) return;
    switch (dmScheduleTimer) { case (?timer) Timer.cancelTimer(timer); case null {} };
    dmScheduleTimer := null;
    let ?(when, _) = dm_account_due.entries().next() else return;
    let now = nowMs();
    let delay = if (when > now) Nat64.toNat(when - now) * 1_000_000 else 0;
    dmScheduleTimer := ?Timer.setTimer<system>(#nanoseconds delay, func() : async () {
      dmScheduleTimer := null;
      dmScheduleBusy := true;
      try { await* drainDmSchedule() } catch (_) {};
      dmScheduleBusy := false;
      armDmSchedule<system>()
    });
  };

  func drainDmSchedule() : async* () {
    let ?(at, bucket) = dm_account_due.entries().next() else return;
    if (at > nowMs()) return;
    let batch = Iter.toArray(bucket.values().take(8));
    for (reference in batch.values()) {
      let ?thread = dm_account_jobs.get(reference.conversation) else continue;
      let ?job = thread.get(reference.job_key) else continue;
      if (job.status != #Pending) continue;
      let stillPending = func() : Bool {
        switch (dm_account_jobs.get(reference.conversation)) { case (?current) current.get(reference.job_key) == ?job; case null false }
      };
      let previewKey = dmScheduledPreviewKey(reference.conversation, reference.job_key);
      let previews = switch (dmScheduledPreviews.get(previewKey)) {
        case (?preview) if (preview.at == job.at and nowMs() < job.at + 300_000) preview.sealed else [];
        case null [];
      };
      let result = await* storeDmEnvelope(job.author, reference.conversation, job.envelope, stillPending, null, previews);
      if (stillPending()) {
        ignore dmScheduledPreviews.remove(previewKey);
        thread.add(reference.job_key, { job with status = switch (result) { case (#Ok(_)) #Sent; case (#Err(_)) #Reencrypt } });
      };
    };
    removeDmScheduleReferences(at, func reference = batch.any(func sent = sent == reference))
  };

  public shared ({ caller }) func schedule_account_dm(id : Text, at : Nat64, envelope : VetKeysDmEnvelope.Envelope, previews : ?[NativeChatPreview.Sealed]) : async { #Ok : DmAccountSchedule.Receipt; #Err : Text } {
    if (not dmAccountEncryption or envelope.version < 3 or not VetKeysDmEnvelope.valid(envelope) or not removalReceiver.enter(caller)) return #Err("Account-encrypted scheduling unavailable");
    try {
      let conversation = await* authorizeVetKeysDm(caller, id);
      let signIn = envelope.version == 4;
      let ?recipients = await* dmAccountRecipients(caller, id, conversation, signIn) else return #Err("DM audience unavailable");
      switch (await* directWriteDenial(caller, conversation)) {
        case (?reason) return #Err(reason);
        case null {};
      };
      let planned = DmAccountAudience.plan(dm_account_audiences.get(dmAudienceKey(id, signIn)), recipients);
      let thread = dm_account_jobs.get(id) ?? Map.empty<Text, DmAccountSchedule.Job>();
      let job_key = DmAccountSchedule.key(caller, envelope.message_id);
      switch (thread.get(job_key)) {
        case (?old) {
          if (old.author == caller and old.at == at and old.envelope == envelope) return #Ok(DmAccountSchedule.receipt(old));
          return #Err("Schedule identifier already bound");
        };
        case null {};
      };
      if (at <= nowMs()) return #Err("Schedule a future time");
      if (planned.current == null or planned.current != VetKeysDmEnvelope.accountEpoch(envelope)) return #Err("DM audience changed; encrypt again");
      let job = { author = caller; envelope; at; status = #Pending };
      thread.add(job_key, job);
      dm_account_jobs.add(id, thread);
      if (dmScheduledPreviews.size() < 2048) switch (conversation.participants.find(func p = p != caller)) {
        case (?peer) {
          let sealed = (previews ?? []).values().take(NativeChatPreview.maxTargets).filter(func row =
            NativeChatPreview.valid(row) and peer.toText() == row.recipient).toArray();
          if (sealed.size() > 0) dmScheduledPreviews.add(dmScheduledPreviewKey(id, job_key), { author = caller; peer; at; sealed });
        };
        case null {};
      };
      dm_account_due.add(at, (dm_account_due.get(at) ?? []).concat([{ conversation = id; job_key }]));
      armDmSchedule<system>();
      #Ok(DmAccountSchedule.receipt(job))
    } catch (_) { #Err("Account-encrypted scheduling denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func cancel_account_dm_schedule(id : Text, message : Text) : async { #Ok; #Err : Text } {
    if (not dmConfigured or caller.isAnonymous() or not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let ?thread = dm_account_jobs.get(id) else return #Err("Unknown scheduled DM");
      let key = DmAccountSchedule.key(caller, message);
      let ?job = thread.get(key) else return #Err("Unknown scheduled DM");
      if (job.author != caller) return #Err("Unknown scheduled DM");
      if (job.status == #Cancelled) return #Ok;
      if (job.status != #Pending) return #Err("Scheduled DM already settled");
      thread.add(key, { job with status = #Cancelled });
      ignore dmScheduledPreviews.remove(dmScheduledPreviewKey(id, key));
      removeDmScheduleReferences(job.at, func reference = reference.conversation == id and reference.job_key == key);
      armDmSchedule<system>();
      #Ok
    } catch (_) { #Err("Account-encrypted scheduling denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_my_account_dm_schedule(id : Text, message : Text) : async { #Ok : DmAccountSchedule.Receipt; #Err : Text } {
    if (not dmConfigured or caller.isAnonymous() or not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let ?thread = dm_account_jobs.get(id) else return #Err("Unknown scheduled DM");
      let ?job = thread.get(DmAccountSchedule.key(caller, message)) else return #Err("Unknown scheduled DM");
      if (job.author != caller) return #Err("Unknown scheduled DM");
      #Ok(DmAccountSchedule.receipt(job))
    } catch (_) { #Err("Account-encrypted scheduling denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func list_my_account_dm_schedules(id : Text, after : ?Text) : async {
    #Ok : { rows : [DmAccountSchedule.Receipt]; next : ?Text }; #Err : Text
  } {
    if (not dmConfigured or caller.isAnonymous() or not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let cursor = after ?? "";
      if (cursor.size() > 128) return #Err("Invalid schedule cursor");
      let ?thread = dm_account_jobs.get(id) else return #Ok({ rows = []; next = null });
      let prefix = DmAccountSchedule.prefix(caller);
      let start = DmAccountSchedule.key(caller, cursor);
      let rows = Iter.toArray(thread.entriesFrom(start).filter(func((key, _)) = key != start)
        .take(21).filter(func((key, _)) = key.startsWith(#text prefix)).map(func((_, job)) = DmAccountSchedule.receipt(job)));
      let next = if (rows.size() == 21) ?rows[19].message_id else null;
      #Ok({ rows = Iter.toArray(rows.values().take(20)); next })
    } catch (_) { #Err("Account-encrypted scheduling denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_dm_vetkeys(id : Text, cursor : VetKeysDmStore.Cursor, limit : Nat) : async { #Ok : VetKeysDmStore.Page; #Err : Text } {
    if (limit == 0 or limit > 32) return #Err("Invalid page size");
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      ignore await* authorizeVetKeysDm(caller, id);
      let ?thread = vetkeys_dm_threads.get(id) else return #Ok({ records = []; next_sequence = null; reactions = null });
      let cutoff = dmCutoff(caller, id);
      let page = VetKeysDmStore.page(thread, cutoff, cursor, limit);
      // Inbox previews read ciphertext only.
      let reactions = if (limit == 1) null else do ? {
        let byMessage = vetkeys_dm_reactions.get(id)!;
        let visibleRows = switch (cursor) {
          case (#after(_)) {
            if (page.records.size() == 0) VetKeysDmStore.page(thread, cutoff, #latest, limit).records else page.records
          };
          case (_) page.records;
        };
        let rows = List.empty<VetKeysDmReactions.Row>();
        for (message in visibleRows.values()) {
          for (row in (byMessage.get(message.envelope.message_id) ?? []).values()) { rows.add(row) };
        };
        rows.toArray()
      };
      #Ok({ page with reactions })
    } catch (_) { #Err("DM access denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_dm_vetkeys_message(id : Text, message_id : Text) : async { #Ok : ?VetKeysDmEnvelope.Receipt; #Err : Text } {
    if (message_id.size() > 128 or not removalReceiver.enter(caller)) return #Err("DM access denied");
    try {
      ignore await* authorizeVetKeysDm(caller, id);
      let ?thread = vetkeys_dm_threads.get(id) else return #Ok(null);
      let ?row = VetKeysDmStore.byId(thread, message_id) else return #Ok(null);
      #Ok(if (encryptedMessageVisible(caller, id, row.created_at_ms)) ?row else null)
    } catch (_) { #Err("DM access denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_dm_vetkeys_reactions(id : Text, message_id : Text) : async {
    #Ok : [VetKeysDmReactions.Row]; #Err : Text
  } {
    if (message_id.size() > 128 or not removalReceiver.enter(caller)) return #Err("DM access denied");
    try {
      ignore await* authorizeVetKeysDm(caller, id);
      let ?thread = vetkeys_dm_threads.get(id) else return #Ok([]);
      let ?message = VetKeysDmStore.byId(thread, message_id) else return #Ok([]);
      if (not encryptedMessageVisible(caller, id, message.created_at_ms)) return #Ok([]);
      let ?byMessage = vetkeys_dm_reactions.get(id) else return #Ok([]);
      #Ok(byMessage.get(message_id) ?? [])
    } catch (_) { #Err("DM access denied") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func set_dm_vetkeys_reaction(id : Text, message_id : Text, revision : Nat64, ciphertext : Blob) : async {
    #Ok : VetKeysDmReactions.Row; #Conflict; #Err : Text
  } {
    await* saveDmReaction(caller, id, message_id, revision, ciphertext, false)
  };

  public shared ({ caller }) func set_dm_vetkeys_reaction_with_notice(id : Text, message_id : Text, revision : Nat64, ciphertext : Blob) : async {
    #Ok : VetKeysDmReactions.Row; #Conflict; #Err : Text
  } {
    await* saveDmReaction(caller, id, message_id, revision, ciphertext, true)
  };

  func saveDmReaction(caller : Principal, id : Text, message_id : Text, revision : Nat64, ciphertext : Blob, notify : Bool) : async* {
    #Ok : VetKeysDmReactions.Row; #Conflict; #Err : Text
  } {
    let signInEpoch = DmAccountAudience.signInEpoch(ciphertext);
    let signIn = signInEpoch != null;
    let newEpoch = if (signIn) signInEpoch else DmAccountAudience.messageEpoch(ciphertext);
    if (message_id.size() > 128 or revision == 0 or
        (if (newEpoch == null) not VetKeysDmReactions.valid(ciphertext) else ciphertext.size() > 300)) return #Err("Invalid encrypted reaction");
    let lease = switch (privateNameWriterGate.enter()) { case (#Ok(k)) k; case (#Err(e)) return #Err(e) };
    try {
      if (not removalReceiver.enter(caller)) return #Err("Account fenced");
      try {
        let conversation = await* authorizeVetKeysDm(caller, id);
        let immediate = switch (vetkeys_dm_reactions.get(id)) {
          case (?store) (store.get(message_id) ?? []).find(func row = row.sender == caller and row.revision == revision and row.ciphertext == ciphertext);
          case null null;
        };
        if (newEpoch != null and immediate == null) {
          if (not dmAccountEncryption) return #Err("DM account encryption is disabled");
          let ?recipients = await* dmAccountRecipients(caller, id, conversation, signIn) else return #Err("DM audience unavailable");
          let plan = DmAccountAudience.plan(dm_account_audiences.get(dmAudienceKey(id, signIn)), recipients);
          if (plan.current != newEpoch) return #Err("DM audience changed; encrypt again");
        } else if (newEpoch == null and dmAccountEncryption and immediate == null) return #Err("Account-encrypted DM reaction required");
        let ?thread = vetkeys_dm_threads.get(id) else return #Err("Message not found");
        let ?message = VetKeysDmStore.byId(thread, message_id) else return #Err("Message not found");
        if (not encryptedMessageVisible(caller, id, message.created_at_ms)) return #Err("Message not found");
        let byMessage = switch (vetkeys_dm_reactions.get(id)) {
          case (?store) store;
          case null {
            let store = Map.empty<Text, [VetKeysDmReactions.Row]>();
            vetkeys_dm_reactions.add(id, store);
            store
          };
        };
        let row = { message_id; sender = caller; revision; ciphertext };
        if ((byMessage.get(message_id) ?? []).any(func previous = previous == row)) return #Ok(row);
        switch (VetKeysDmReactions.put(byMessage, row)) {
          case (#Ok(saved)) {
            ignore privateChatWsPoke(id, message.sequence, conversation.participants);
            if (notify) ignore notifyMessageReaction(id, message_id, "encrypted-" # id # "-" # message_id, message.sender, caller);
            #Ok(saved)
          };
          case (#Conflict) #Conflict;
        }
      } catch (_) { #Err("DM access denied") } finally { removalReceiver.leave(caller) }
    } finally { privateNameWriterGate.leave(lease) }
  };

  // Personal DMs have their own newest-first inventory. A new one-message
  // thread must not compete with the sequence numbers of club and team chats.
  public shared ({ caller }) func read_my_vetkeys_dm_inbox(limit : Nat16) : async {
    #Ok : [{ conversation_id : Text; peer : Principal; message_count : Nat; last_message_at_ms : Nat64 }]; #Err : Text
  } {
    if (not nativeDmReady() or caller.isAnonymous()) return #Err("Encrypted DM is unavailable");
    if (limit == 0 or limit > 100) return #Err("Invalid DM inbox size");
    if (not removalReceiver.enter(caller)) return #Err("Account fenced");
    try {
      await admitAccount(caller);
      let rows = List.empty<{ conversation_id : Text; peer : Principal; message_count : Nat; last_message_at_ms : Nat64 }>();
      for (conversation in conversations.values()) {
        if (conversation.participants.any(func p = p == caller)) {
          let id = conversation.id;
          let ?thread = vetkeys_dm_threads.get(id) else continue;
          let ?latest = VetKeysDmStore.latest(thread) else continue;
          let cutoff = dmCutoff(caller, id);
          if (not encryptedMessageVisible(caller, id, latest.created_at_ms) or dmPair(caller, id) == null) continue;
          let ?peer = conversation.participants.find(func p = p != caller) else continue;
          rows.add({ conversation_id = id; peer; message_count = VetKeysDmStore.visibleCount(thread, cutoff); last_message_at_ms = latest.created_at_ms });
        };
      };
      let sorted = rows.toArray().sort(func(a, b) {
        switch (Nat64.compare(b.last_message_at_ms, a.last_message_at_ms)) {
          case (#equal) Text.compare(a.conversation_id, b.conversation_id);
          case (order) order;
        }
      });
      #Ok(sorted.sliceToArray(0, Nat.min(sorted.size(), Nat16.toNat(limit))))
    } catch (_) { #Err("DM inbox unavailable") } finally { removalReceiver.leave(caller) }
  };

  public shared ({ caller }) func read_dm_vetkeys_activity(ids : [Text]) : async [{ conversation_id : Text; message_count : Nat; last_message_at_ms : ?Nat64 }] {
    if (not nativeDmReady() or ids.size() > 100 or caller.isAnonymous() or not removalReceiver.enter(caller)) return [];
    try {
      await admitAccount(caller);
      let activity = List.empty<{ conversation_id : Text; message_count : Nat; last_message_at_ms : ?Nat64 }>();
      for (id in ids.values()) {
        if (dmPair(caller, id) != null) {
          switch (vetkeys_dm_threads.get(id)) {
            case (?thread) {
              let count = VetKeysDmStore.visibleCount(thread, dmCutoff(caller, id));
              if (count > 0) {
                activity.add({ conversation_id = id; message_count = count; last_message_at_ms = Option.map(VetKeysDmStore.latest(thread), func (r : VetKeysDmEnvelope.Receipt) : Nat64 = r.created_at_ms) });
              };
            };
            case null {};
          };
        };
      };
      activity.toArray()
    } catch (_) { [] } finally { removalReceiver.leave(caller) }
  };

  func pokeDmAccessChange(a : Principal, b : Principal) : async () {
    if (dmPiiAuthority == null) return;
    for (link in dmLinks.values()) {
      if ((link.a == a and link.b == b) or (link.a == b and link.b == a)) {
        ignore privateChatWsPoke(link.conversation_id, 0, [a, b]);
      };
    };
  };
  func privateChatWsPoke(id : Text, sequence : Nat64, audience : [Principal]) : async () {
    let payload = to_candid (#chat_poke({ conversation_id = id; sequence }) : Types.WsAppMessage);
    for (owner in audience.values()) { try { ignore await ws.send(owner, payload) } catch (_) {} };
  };
  func privateChatNotify(id : Text, message_id : Text, sender : Principal, replyAuthor : Text, previews : [NativeChatPreview.Sealed]) : async () {
    let ?conversation = dmPair(sender, id) else return;
    let recipients = conversation.participants.filter(func p = p != sender and
      not mutePreferences.any(func m = m.user == p and m.conversation_id == id and m.muted));
    await* queueChatNotice("encrypted-" # id # "-" # message_id, id, sender, recipients,
      "\u{1F}New encrypted message\u{1F}" # replyAuthor, message_id, previews, ?message_id);
  };
  transient var drainingChatNotices = false;
  transient let _chatNoticeRetry = Timer.recurringTimer<system>(#seconds(15), func() : async () {
    if (drainingChatNotices) return;
    drainingChatNotices := true;
    try {
      let now = nowMs();
      for ((key, preview) in dmScheduledPreviews.entries().toArray().values()) {
        if (preview.at + 300_000 <= now) ignore dmScheduledPreviews.remove(key);
      };
      let due = pendingChatNotices.entries().filter(func (_, row) = row.nextAttempt <= now).take(16).toArray();
      for ((key, _) in due.values()) await deliverChatNotice(key);
    } finally { drainingChatNotices := false };
  });

  transient let _dmScheduleResume = armDmSchedule<system>();
}
