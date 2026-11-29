import Blob "mo:core/Blob";
import Array "mo:core/Array";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Runtime "mo:core/Runtime";
import Writer "../../shared/PrivateNameWriterWindow";
import Devices "privateChatDevices";
import Cipher "privateChatCiphertext";

// Every read is consensus and checks the original human and both current devices.
mixin (registry : Cipher.Registry, devices : Devices.Registry, authority : Principal,
  allowedTarget : () -> Bool, authorize : (Principal, Text) -> async (),
  participants : Text -> [Principal], empty : Text -> Bool, nowMs : () -> Nat64,
  enter : Principal -> Bool, leave : Principal -> (), writer : Writer.Gate) {
  func requireCipherPilot(caller : Principal) {
    if (caller.isAnonymous() or not Devices.released() or not Cipher.released() or not allowedTarget())
      Runtime.trap("DEV private-chat ciphertext delivery is not released");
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
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      metadata(Cipher.create(registry, devices, caller, conversation_id, participants(conversation_id), members, empty(conversation_id)))
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func accept_private_chat(conversation_id : Text, device_id : Text, expected : Nat64) : async Cipher.Result<Cipher.Session> {
    requireCipherPilot(caller);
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
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller);
      requireCurrentAudience(conversation_id);
      Cipher.append(registry, devices, authority, caller, conversation_id, envelope, nowMs())
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func read_private_chat_ciphertext(conversation_id : Text, device_id : Text, message_id : Text) : async Cipher.Result<?Cipher.Receipt> {
    requireCipherPilot(caller);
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
