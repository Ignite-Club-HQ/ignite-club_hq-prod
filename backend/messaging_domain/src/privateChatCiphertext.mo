import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Map "mo:core/Map";
import Nat "mo:core/Nat";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Devices "privateChatDevices";

// Pure bounded storage policy; endpoint admission is deliberately separate.
// No plaintext, ratchets, signing secrets or administrator decryption keys.
module {
  public type Member = { owner : Principal; device_id : Text; signing_key : Blob; registry_revision : Nat64 };
  public type Header = { conversation : Text; revision : Nat64; epoch : Nat64;
    sender : Principal; sender_device_id : Text; message_id : Text };
  public type Envelope = { header : Header; ciphertext : Blob };
  public type Receipt = { envelope : Envelope; sequence : Nat64; created_at_ms : Nat64 };
  public type Session = { conversation_id : Text; revision : Nat64; epoch : Nat64;
    members : [Member]; accepted : [Principal]; welcome : ?Blob;
    records : [Receipt]; next_sequence : Nat64 };
  public type Registry = Map.Map<Text, Session>;
  public type Page = { records : [Receipt]; next_sequence : ?Nat64 };
  public type Result<T> = Devices.Result<T>;
  public let MAX_SESSIONS = 128;
  public let MAX_MESSAGES = 256;
  public let MAX_CIPHERTEXT_BYTES = 20_480;
  public let MAX_WELCOME_BYTES = 16_384;
  public let MAX_PAGE = 32;
  public func released() : Bool { false };

  public func wireScope(authority : Principal, conversation_id : Text) : Text {
    // IDs are ASCII and cannot contain JSON escape characters.
    let a = authority.toText();
    let prod = a == "e4jpf-qqaaa-aaac5-aaegq-cai" or a == "hz5uo-nyaaa-aaac5-aaena-cai";
    let env = if prod "opencloud-prod" else "opencloud-dev";
    let identity = if prod "fyeax-jqaaa-aaac5-aaeaq-cai" else "h5lly-yyaaa-aaac5-aadqq-cai";
    "[\"ignite-private-conversation\",1,\"" # env # "\",\"https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net\",\"" # identity # "\",\"" # a # "\",\"" # conversation_id # "\"]"
  };
  public func generationWireScope(authority : Principal, conversation_id : Text, revision : Nat64) : Text {
    let original = wireScope(authority, conversation_id);
    if (revision == 1) original else Text.trimEnd(original, #text("]")) # ",\"" # revision.toText() # "\"]"
  };
  public func current(devices : Devices.Registry, member : Member) : Bool {
    let state = Devices.account(devices, member.owner);
    switch (Devices.active(state, member.device_id)) {
      case null false;
      // IDs and signing keys can never be reused. A pending challenge or
      // additive enrollment must not revoke an immutable live credential.
      case (?d) member.registry_revision > 0 and member.registry_revision <= state.revision and d.signing_key == member.signing_key;
    }
  };
  public func permitted(session : Session, devices : Devices.Registry, caller : Principal, device_id : Text) : Bool {
    not caller.isAnonymous() and session.members.any(func m = m.owner == caller and m.device_id == device_id)
      and session.members.all(func m = current(devices, m))
  };
  public func ready(session : Session) : Bool {
    session.members.all(func m = session.accepted.any(func p = p == m.owner)) and session.welcome != null
  };
  public func sameAudience(session : Session, participants : [Principal]) : Bool {
    participants.size() == 2 and participants[0] != participants[1] and
    session.members.all(func m = participants.any(func p = p == m.owner))
  };
  public func metadata(session : Session) : Session { { session with records = [] } };
  public func sameRoster(session : Session, members : [Member]) : Bool {
    session.members.size() == members.size() and session.members.all(func old = members.any(func m =
      m.owner == old.owner and m.device_id == old.device_id and m.signing_key == old.signing_key))
  };
  public func validMembers(devices : Devices.Registry, participants : [Principal], members : [Member]) : Bool {
    members.size() >= 2 and members.size() <= 6 and participants.size() == 2 and participants[0] != participants[1] and
    participants.all(func p = members.any(func m = m.owner == p)) and
    members.all(func m = participants.any(func p = p == m.owner) and Devices.validId(m.device_id) and current(devices, m) and
      members.filter(func other = other.signing_key == m.signing_key or (other.owner == m.owner and other.device_id == m.device_id)).size() == 1)
  };
  public func create(registry : Registry, devices : Devices.Registry, caller : Principal,
    conversation_id : Text, participants : [Principal], members : [Member], empty : Bool) : Result<Session> {
    if (caller.isAnonymous() or not Devices.validId(conversation_id) or participants.size() != 2 or members.size() < 2 or members.size() > 6 or
      participants[0] == participants[1] or not participants.any(func p = p == caller)) return #Err("Exact participant-only DM required");
    if (not validMembers(devices, participants, members))
      return #Err("Current enrolled devices required");
    switch (registry.get(conversation_id)) {
      case (?existing) {
        if (existing.members.size() == 0 and existing.revision > 1) {
          let updated = { existing with members; accepted = [caller] };
          registry.add(conversation_id, updated); return #Ok(updated)
        };
        if (existing.members == members and permitted(existing, devices, caller,
          (members.find(func m = m.owner == caller) ?? members[0]).device_id)) return #Ok(existing);
        return #Err("Encrypted conversation already bound");
      };
      case null {};
    };
    if (not empty) return #Err("Only an empty new DM may enable encryption");
    if (registry.size() >= MAX_SESSIONS) return #Err("DEV encrypted conversation capacity reached");
    let session : Session = { conversation_id; revision = 1; epoch = 1; members;
      accepted = [caller]; welcome = null; records = []; next_sequence = 1 };
    registry.add(conversation_id, session);
    #Ok(session)
  };
  // A generation transition is possible only after actual credential revocation.
  // Preserve every historical receipt and global sequence; never reset the DM.
  public func renew(registry : Registry, archives : Registry, devices : Devices.Registry,
    caller : Principal, id : Text, participants : [Principal], device_id : Text, expected : Nat64) : Result<Session> {
    let existing = registry.get(id) ?? return #Err("Encrypted conversation not found");
    if (not sameAudience(existing, participants) or not participants.any(func p = p == caller) or
      Devices.active(Devices.account(devices, caller), device_id) == null) return #Err("Current participant device required");
    if (existing.revision != expected) return #Err("Encrypted generation changed; read setup again");
    if (existing.members.size() != 2 or existing.members.all(func m = current(devices, m))) return #Err("Encrypted session renewal not required");
    if (existing.revision >= 32) return #Err("Encrypted session renewal capacity reached");
    archives.add(id # ":" # existing.revision.toText(), metadata(existing));
    let updated = { existing with revision = existing.revision + 1; members = []; accepted = []; welcome = null };
    registry.add(id, updated); #Ok(updated)
  };
  public func accept(registry : Registry, devices : Devices.Registry, caller : Principal,
    conversation_id : Text, device_id : Text, expected : Nat64) : Result<Session> {
    let session = registry.get(conversation_id) ?? return #Err("Encrypted conversation not found");
    if (not permitted(session, devices, caller, device_id) or session.revision != expected) return #Err("Encrypted conversation changed or device revoked");
    if (session.accepted.any(func p = p == caller)) return #Ok(session);
    let updated = { session with accepted = session.accepted.concat([caller]) };
    registry.add(conversation_id, updated);
    #Ok(updated)
  };
  // Online coordinated device linking uses the existing generation transition.
  // Callers must first supply the exact complete live roster and its packages.
  public func renewRoster(registry : Registry, archives : Registry, devices : Devices.Registry,
    caller : Principal, id : Text, participants : [Principal], device_id : Text, expected : Nat64, members : [Member]) : Result<Session> {
    let existing = registry.get(id) ?? return #Err("Encrypted conversation not found");
    if (not sameAudience(existing, participants) or not participants.any(func p = p == caller) or
      not members.any(func m = m.owner == caller and m.device_id == device_id) or not validMembers(devices, participants, members))
      return #Err("Exact approved participant devices required");
    if (existing.revision != expected) return #Err("Encrypted generation changed; read setup again");
    if (sameRoster(existing, members)) return #Err("Encrypted session renewal not required");
    if (existing.revision >= 32) return #Err("Encrypted session renewal capacity reached");
    archives.add(id # ":" # existing.revision.toText(), metadata(existing));
    let updated = { existing with revision = existing.revision + 1; members = []; accepted = []; welcome = null };
    registry.add(id, updated); #Ok(updated)
  };
  // A participant whose claimed spare package is a session member consented
  // in advance; never applies to a session that has already been welcomed.
  public func presume(registry : Registry, conversation_id : Text, owner : Principal) : ?Session {
    let session = registry.get(conversation_id) ?? return null;
    if (session.welcome != null or session.accepted.any(func p = p == owner) or
      not session.members.any(func m = m.owner == owner)) return ?session;
    let updated = { session with accepted = session.accepted.concat([owner]) };
    registry.add(conversation_id, updated); ?updated
  };
  public func welcome(registry : Registry, devices : Devices.Registry, caller : Principal,
    conversation_id : Text, device_id : Text, expected : Nat64, ciphertext : Blob) : Result<Session> {
    let session = registry.get(conversation_id) ?? return #Err("Encrypted conversation not found");
    if (not permitted(session, devices, caller, device_id) or session.revision != expected or
      session.accepted[0] != caller or (session.members.find(func m = m.owner == caller) ?? return #Err("Initiating device required")).device_id != device_id or
      not session.members.all(func m = session.accepted.any(func p = p == m.owner)))
      return #Err("Both participants must accept before encrypted setup");
    if (ciphertext.size() == 0 or ciphertext.size() > MAX_WELCOME_BYTES) return #Err("Invalid encrypted setup size");
    switch (session.welcome) {
      case (?existing) { if (existing == ciphertext) return #Ok(session); return #Err("Encrypted setup is already bound") };
      case null {};
    };
    let updated = { session with welcome = ?ciphertext };
    registry.add(conversation_id, updated);
    #Ok(updated)
  };
  public func append(registry : Registry, devices : Devices.Registry, authority : Principal, caller : Principal,
    conversation_id : Text, envelope : Envelope, now : Nat64) : Result<Receipt> {
    let session = registry.get(conversation_id) ?? return #Err("Encrypted conversation not found");
    let h = envelope.header;
    if (h.sender != caller or not permitted(session, devices, caller, h.sender_device_id) or not ready(session))
      return #Err("Encrypted message access denied");
    if (h.conversation != generationWireScope(authority, conversation_id, session.revision) or h.revision != session.revision or h.epoch != session.epoch or
      not Devices.validId(h.message_id) or envelope.ciphertext.size() == 0 or envelope.ciphertext.size() > MAX_CIPHERTEXT_BYTES)
      return #Err("Invalid encrypted message scope or size");
    switch (session.records.find(func r = r.envelope.header.message_id == h.message_id)) {
      case (?r) { if (r.envelope == envelope) return #Ok(r); return #Err("Message ID already bound to different ciphertext") };
      case null {};
    };
    if (session.records.size() >= MAX_MESSAGES or session.next_sequence == Nat64.maxValue)
      return #Err("DEV encrypted message capacity reached");
    let receipt : Receipt = { envelope; sequence = session.next_sequence; created_at_ms = now };
    registry.add(conversation_id, { session with records = session.records.concat([receipt]); next_sequence = session.next_sequence + 1 });
    #Ok(receipt)
  };
  public func page(session : Session, after : Nat64, limit : Nat) : Result<Page> {
    if (limit == 0 or limit > MAX_PAGE) return #Err("Bounded encrypted message page required");
    // Receipts are appended in ascending sequence order. Find the first
    // receipt after the cursor without allocating a copy of the remaining history.
    var lo : Nat = 0;
    var hi : Nat = session.records.size();
    while (lo < hi) {
      let mid = lo + (hi - lo) / 2;
      if (session.records[mid].sequence <= after) lo := mid + 1 else hi := mid;
    };
    let end = Nat.min(lo + limit, session.records.size());
    let records = session.records.sliceToArray(lo, end);
    let next_sequence = if (end < session.records.size()) ?records[records.size() - 1].sequence else null;
    #Ok({ records; next_sequence })
  };
}
