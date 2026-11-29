import Blob "mo:core/Blob";
import Array "mo:core/Array";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Runtime "mo:core/Runtime";
import Option "mo:core/Option";
import Writer "../../shared/PrivateNameWriterWindow";
import Devices "privateChatDevices";
import Cipher "privateChatCiphertext";

// Every read is consensus and checks the original human and both current devices.
mixin (registry : Cipher.Registry, devices : Devices.Registry, authority : Principal,
  allowedTarget : () -> Bool, allowedPair : (Principal, Text) -> Bool, authorize : (Principal, Text) -> async (),
  participants : Text -> [Principal], empty : Text -> Bool, nowMs : () -> Nat64,
  enter : Principal -> Bool, leave : Principal -> (), writer : Writer.Gate,
  notify : (Text, Nat64, [Principal]) -> async ()) {
  func requireCipherPilot(caller : Principal) {
    if (caller.isAnonymous() or not allowedTarget())
      Runtime.trap("DEV private-chat ciphertext delivery is not released");
  };
  func requirePair(caller : Principal, conversation_id : Text) {
    if (not allowedPair(caller, conversation_id)) Runtime.trap("This conversation is not in the two-account DEV encryption test");
  };
  // Authorized mode discovery returns no history and grants no write permission.
  public shared ({ caller }) func read_private_chat_setup(conversation_id : Text) : async Cipher.Result<{
    enabled : Bool; empty : Bool; session : ?Cipher.Session;
    packages : [{ owner : Principal; device_id : Text; key_package_digest : Blob }]
  }> {
    if (caller.isAnonymous()) Runtime.trap("Authenticated account required");
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCurrentAudience(conversation_id);
      let enabled = allowedTarget() and allowedPair(caller, conversation_id);
      let session = registry.get(conversation_id);
      let packages = switch (session) {
        case null [];
        case (?s) {
          if (not s.members.all(func m = Cipher.current(devices, m))) Runtime.trap("Encrypted conversation device revoked or changed");
          s.members.map<Cipher.Member, { owner : Principal; device_id : Text; key_package_digest : Blob }>(func m = {
            owner = m.owner; device_id = m.device_id;
            key_package_digest = (Devices.active(Devices.account(devices, m.owner), m.device_id) ?? Runtime.trap("Current device required")).key_package_digest;
          })
        };
      };
      #Ok({ enabled; empty = empty(conversation_id); session = session.map(Cipher.metadata); packages })
    } finally { leave(caller) }
  };
  func owned(conversation_id : Text, caller : Principal, device_id : Text) : Cipher.Result<Cipher.Session> {
    let session = registry.get(conversation_id) ?? return #Err("Encrypted conversation not found");
    if (not Cipher.permitted(session, devices, caller, device_id)) return #Err("Encrypted conversation changed or device revoked");
    #Ok(session)
  };
  func requireCurrentAudience(conversation_id : Text) {
    switch (registry.get(conversation_id)) {
      case (?session) {
        if (not Cipher.sameAudience(session, participants(conversation_id))) Runtime.trap("Encrypted conversation audience changed");
      };
      case null {};
    }
  };
  func metadata(result : Cipher.Result<Cipher.Session>) : Cipher.Result<Cipher.Session> {
    switch (result) {
      case (#Err(reason)) #Err(reason);
      case (#Ok(session)) #Ok(Cipher.metadata(session));
    }
  };
  public shared ({ caller }) func prepare_private_chat(conversation_id : Text, members : [Cipher.Member]) : async Cipher.Result<Cipher.Session> {
    requireCipherPilot(caller);
    requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      // One immutable enrollment package is reserved to exactly one DM.
      for ((id, session) in registry.entries()) {
        if (id != conversation_id and session.members.any(func old = members.any(func m = m.owner == old.owner and m.device_id == old.device_id)))
          Runtime.trap("This device setup is already reserved to another encrypted conversation");
      };
      metadata(Cipher.create(registry, devices, caller, conversation_id, participants(conversation_id), members, empty(conversation_id)))
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func accept_private_chat(conversation_id : Text, device_id : Text, expected : Nat64) : async Cipher.Result<Cipher.Session> {
    requireCipherPilot(caller);
    requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      metadata(Cipher.accept(registry, devices, caller, conversation_id, device_id, expected))
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func publish_private_chat_welcome(conversation_id : Text, device_id : Text, expected : Nat64, ciphertext : Blob) : async Cipher.Result<Cipher.Session> {
    requireCipherPilot(caller);
    requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      metadata(Cipher.welcome(registry, devices, caller, conversation_id, device_id, expected, ciphertext))
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func read_private_chat_state(conversation_id : Text, device_id : Text) : async Cipher.Result<Cipher.Session> {
    requireCipherPilot(caller);
    requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      // Do not return history from the metadata read; page it explicitly.
      switch (owned(conversation_id, caller, device_id)) {
        case (#Err(reason)) #Err(reason);
        case (#Ok(session)) #Ok(Cipher.metadata(session));
      }
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func send_private_chat_ciphertext(conversation_id : Text, envelope : Cipher.Envelope) : async Cipher.Result<Cipher.Receipt> {
    requireCipherPilot(caller);
    requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      let before = registry.get(conversation_id);
      let result = Cipher.append(registry, devices, authority, caller, conversation_id, envelope, nowMs());
      switch (result, before) {
        case (#Ok(receipt), ?session) {
          if (receipt.sequence == session.next_sequence)
            ignore notify(conversation_id, receipt.sequence, session.members.map<Cipher.Member, Principal>(func m = m.owner));
        };
        case (_, _) {};
      };
      result
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func read_private_chat_ciphertext(conversation_id : Text, device_id : Text, message_id : Text) : async Cipher.Result<?Cipher.Receipt> {
    requireCipherPilot(caller);
    requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      switch (owned(conversation_id, caller, device_id)) {
        case (#Err(reason)) #Err(reason);
        case (#Ok(session)) {
          if (not Cipher.ready(session) or not Devices.validId(message_id)) return #Err("Encrypted conversation is not ready");
          #Ok(session.records.find(func r = r.envelope.header.message_id == message_id))
        };
      }
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func read_private_chat_ciphertext_page(conversation_id : Text, device_id : Text, after : Nat64, limit : Nat) : async Cipher.Result<Cipher.Page> {
    requireCipherPilot(caller);
    requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      switch (owned(conversation_id, caller, device_id)) {
        case (#Err(reason)) #Err(reason);
        case (#Ok(session)) {
          if (not Cipher.ready(session)) return #Err("Encrypted conversation is not ready");
          Cipher.page(session, after, limit)
        };
      }
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
}
