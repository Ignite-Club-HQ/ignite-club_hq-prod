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
import Activity "privateChatActivity";
import Packages "privateChatPackages";
import Sha256 "mo:sha2/Sha256";

// Every read is consensus and checks the original human and both current devices.
mixin (registry : Cipher.Registry, archives : Cipher.Registry, devices : Devices.Registry, packagesRegistry : Packages.Registry, spareRegistry : Packages.Spares, claimRegistry : Packages.Claims, authority : Principal,
  allowedTarget : () -> Bool, allowedPair : (Principal, Text) -> Bool, authorize : (Principal, Text) -> async (),
  participants : Text -> [Principal], empty : Text -> Bool, nowMs : () -> Nat64,
  enter : Principal -> Bool, leave : Principal -> (), writer : Writer.Gate,
  notify : (Text, Nat64, [Principal]) -> async (), committed : (Text, Cipher.Receipt) -> async (), visible : (Principal, Text, Nat64) -> Bool) {
  func requireCipherPilot(caller : Principal) {
    if (caller.isAnonymous() or not allowedTarget())
      Runtime.trap("DEV private-chat ciphertext delivery is not released");
  };
  func requirePair(caller : Principal, conversation_id : Text) {
    if (not allowedPair(caller, conversation_id)) Runtime.trap("An exact participant-only DEV direct conversation is required");
  };
  public shared ({ caller }) func publish_private_chat_package(conversation_id : Text, offer : Packages.Offer) : async Cipher.Result<Packages.Offer> {
    requireCipherPilot(caller); requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
      if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
      try {
        await authorize(caller, conversation_id);
        requireCipherPilot(caller); requirePair(caller, conversation_id); requireCurrentAudience(conversation_id);
        if (registry.get(conversation_id) == null and not empty(conversation_id)) return #Err("Only an empty new DM may enable encryption");
        if (offer.key_package.size() == 0 or offer.key_package.size() > 16_384) return #Err("Bounded public key package required");
        let previous = packagesRegistry.get(Packages.key(conversation_id, caller));
        let result = Packages.publish(packagesRegistry, devices, caller, conversation_id, offer, Sha256.fromBlob(#sha256, offer.key_package));
        switch (result, previous) {
          case (#Ok(_), null) { ignore notify(conversation_id, 0, participants(conversation_id)) };
          case (_, _) {};
        };
        result
      } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func publish_private_chat_spares(offers : [Packages.Offer]) : async Cipher.Result<Nat> {
    requireCipherPilot(caller);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
      if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
      try {
        Packages.publishSpares(spareRegistry, packagesRegistry, devices, caller, offers, func b = Sha256.fromBlob(#sha256, b))
      } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared query ({ caller }) func read_private_chat_spare_count() : async Nat {
    if (caller.isAnonymous()) return 0;
    Packages.freshSpares(spareRegistry, devices, caller).size()
  };
  // Lets the sender reserve the other participant's spare for a brand-new DM.
  public shared ({ caller }) func claim_private_chat_package(conversation_id : Text) : async Cipher.Result<Packages.Offer> {
    requireCipherPilot(caller); requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
      if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
      try {
        await authorize(caller, conversation_id);
        requireCipherPilot(caller); requirePair(caller, conversation_id); requireCurrentAudience(conversation_id);
        let peer = participants(conversation_id).find(func p = p != caller) ?? return #Err("Exact participant-only DM required");
        switch (packagesRegistry.get(Packages.key(conversation_id, peer))) { case (?existing) return #Ok(existing); case null {} };
        if (switch (registry.get(conversation_id)) { case (?s) s.members.size() != 0; case null not empty(conversation_id) }) return #Err("Only a new DM or pending renewal may claim a package");
        let result = Packages.claim(spareRegistry, claimRegistry, packagesRegistry, devices, conversation_id, peer, nowMs());
        switch result { case (#Ok(_)) { ignore notify(conversation_id, 0, participants(conversation_id)) }; case (#Err(_)) {} };
        result
      } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  public shared ({ caller }) func read_private_chat_packages(conversation_id : Text) : async Cipher.Result<[Packages.Offer]> {
    requireCipherPilot(caller); requirePair(caller, conversation_id);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCipherPilot(caller); requirePair(caller, conversation_id); requireCurrentAudience(conversation_id);
      let offers = participants(conversation_id).flatMap<Principal, Packages.Offer>(func owner = switch (packagesRegistry.get(Packages.key(conversation_id, owner))) {
        case null [].values();
        case (?offer) { if (not Packages.current(devices, offer)) Runtime.trap("Conversation device revoked or changed"); [offer].values() };
      });
      #Ok(offers)
    } finally { leave(caller) }
  };
  // Authorized mode discovery returns no history and grants no write permission.
  public shared ({ caller }) func read_private_chat_setup(conversation_id : Text) : async Cipher.Result<{
    enabled : Bool; empty : Bool; renewal_required : Bool; generation_start_sequence : Nat64; session : ?Cipher.Session;
    packages : [{ owner : Principal; device_id : Text; key_package_digest : Blob }]
  }> {
    if (caller.isAnonymous()) Runtime.trap("Authenticated account required");
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id);
      requireCurrentAudience(conversation_id);
      let enabled = allowedTarget() and allowedPair(caller, conversation_id);
      let session = registry.get(conversation_id);
      let renewal_required = switch session { case (?s) s.members.size() == 2 and not s.members.all(func m = Cipher.current(devices, m)); case null false };
      let packages = switch (if (renewal_required) null else session) {
        case null [];
        case (?s) {
          if (not s.members.all(func m = Cipher.current(devices, m))) Runtime.trap("Encrypted conversation device revoked or changed");
          s.members.map<Cipher.Member, { owner : Principal; device_id : Text; key_package_digest : Blob }>(func m = {
            owner = m.owner; device_id = m.device_id;
            key_package_digest = switch (packagesRegistry.get(Packages.key(conversation_id, m.owner))) {
              case (?offer) { if (not Packages.matches(packagesRegistry, devices, conversation_id, m)) Runtime.trap("Conversation package changed"); offer.key_package_digest };
              case null (Devices.active(Devices.account(devices, m.owner), m.device_id) ?? Runtime.trap("Current device required")).key_package_digest;
            };
          })
        };
      };
      let generation_start_sequence : Nat64 = switch session {
        case (?s) { if (s.revision == 1) 0 else switch (archives.get(conversation_id # ":" # (s.revision - 1).toText())) { case (?old) old.next_sequence - 1; case null Runtime.trap("Encrypted generation history missing") } };
        case null 0;
      };
      #Ok({ enabled; renewal_required; generation_start_sequence; empty = empty(conversation_id); session = session.map(Cipher.metadata); packages })
    } finally { leave(caller) }
  };
  public shared ({ caller }) func renew_private_chat(conversation_id : Text, device_id : Text, expected : Nat64) : async Cipher.Result<Cipher.Session> {
    requireCipherPilot(caller); requirePair(caller, conversation_id);
    let lease = switch (writer.enter()) { case (#Ok(key)) key; case (#Err(reason)) Runtime.trap(reason) };
    try {
      if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
      try {
        await authorize(caller, conversation_id);
        requireCipherPilot(caller); requirePair(caller, conversation_id); requireCurrentAudience(conversation_id);
        let result = Cipher.renew(registry, archives, devices, caller, conversation_id, participants(conversation_id), device_id, expected);
        switch result {
          case (#Ok(_)) {
            for (owner in participants(conversation_id).values()) {
              let slot = Packages.key(conversation_id, owner);
              switch (packagesRegistry.get(slot)) {
                case (?old) { packagesRegistry.add(slot # ":retired:" # expected.toText(), old); ignore packagesRegistry.remove(slot) };
                case null {};
              };
              ignore claimRegistry.remove(slot);
            };
            ignore notify(conversation_id, 0, participants(conversation_id));
          };
          case (#Err(_)) {};
        };
        metadata(result)
      } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
  // Historical ciphertext remains participant-only. The requested generation
  // must bind this exact immutable device; callers cannot nominate other keys.
  public shared ({ caller }) func read_private_chat_history_state(conversation_id : Text, device_id : Text, generation : Nat64) : async Cipher.Result<Cipher.Session> {
    requireCipherPilot(caller); requirePair(caller, conversation_id);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id); requireCipherPilot(caller); requirePair(caller, conversation_id);
      let current = registry.get(conversation_id) ?? return #Err("Encrypted conversation not found");
      let session = if (current.revision == generation) current else (archives.get(conversation_id # ":" # generation.toText()) ?? return #Err("Encrypted generation not found"));
      let member = session.members.find(func m = m.owner == caller and m.device_id == device_id) ?? return #Err("Exact historical participant device required");
      let retained = Devices.account(devices, caller).devices.find(func d = d.device_id == device_id and d.signing_key == member.signing_key) ?? return #Err("Historical device not found");
      #Ok(Cipher.metadata(session))
    } finally { leave(caller) }
  };
  public shared ({ caller }) func read_private_chat_history_page(conversation_id : Text, device_id : Text, generation : Nat64, after : Nat64, limit : Nat) : async Cipher.Result<Cipher.Page> {
    requireCipherPilot(caller); requirePair(caller, conversation_id);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await authorize(caller, conversation_id); requireCipherPilot(caller); requirePair(caller, conversation_id);
      let current = registry.get(conversation_id) ?? return #Err("Encrypted conversation not found");
      let session = if (current.revision == generation) current else (archives.get(conversation_id # ":" # generation.toText()) ?? return #Err("Encrypted generation not found"));
      let member = session.members.find(func m = m.owner == caller and m.device_id == device_id) ?? return #Err("Exact historical participant device required");
      if (not Devices.account(devices, caller).devices.any(func d = d.device_id == device_id and d.signing_key == member.signing_key)) return #Err("Historical device not found");
      Cipher.page({ session with records = current.records.filter(func r = r.envelope.header.revision == generation and visible(caller, conversation_id, r.created_at_ms)) }, after, limit)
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
      let automatic = participants(conversation_id).any(func owner = packagesRegistry.get(Packages.key(conversation_id, owner)) != null);
      if (automatic and (members.size() != 2 or not members.all(func m = Packages.matches(packagesRegistry, devices, conversation_id, m))))
        Runtime.trap("Both current conversation packages required");
      for ((id, session) in registry.entries()) {
        if (not automatic and id != conversation_id and session.members.any(func old = members.any(func m = m.owner == old.owner and m.device_id == old.device_id)))
          Runtime.trap("This device setup is already reserved to another encrypted conversation");
      };
      let created = Cipher.create(registry, devices, caller, conversation_id, participants(conversation_id), members, empty(conversation_id));
      switch created {
        case (#Ok(_)) {
          var latest = created;
          for (m in members.vals()) {
            if (m.owner != caller and automatic and Packages.claimed(claimRegistry, conversation_id, m.owner))
              switch (Cipher.presume(registry, conversation_id, m.owner)) { case (?s) latest := #Ok(s); case null {} };
          };
          metadata(latest)
        };
        case (#Err(_)) metadata(created);
      }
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
  // Inbox listing only: when each of the caller's own encrypted DMs last had a
  // message. Timing metadata to a current session member; never ciphertext.
  public shared ({ caller }) func read_private_chat_activity(conversation_ids : [Text]) : async [{ conversation_id : Text; message_count : Nat; last_message_at_ms : ?Nat64 }] {
    requireCipherPilot(caller);
    if (conversation_ids.size() > 100) Runtime.trap("Too many conversations");
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      var out : [{ conversation_id : Text; message_count : Nat; last_message_at_ms : ?Nat64 }] = [];
      for (id in conversation_ids.vals()) {
        if (allowedPair(caller, id)) {
          switch (registry.get(id)) {
            case (?session) {
              if (session.members.any(func(m : Cipher.Member) : Bool = m.owner == caller)) {
                let records = session.records.filter(func r = visible(caller, id, r.created_at_ms));
                let n = records.size();
                if (n > 0) out := out.concat([{ conversation_id = id; message_count = n;
                  last_message_at_ms = ?records[n - 1].created_at_ms }]);
              };
            };
            case null {};
          };
        };
      };
      out
    } finally { leave(caller) }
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
          if (Activity.newlyCommitted(session.next_sequence, receipt)) {
            ignore committed(conversation_id, receipt);
            ignore notify(conversation_id, receipt.sequence, session.members.map<Cipher.Member, Principal>(func m = m.owner));
          };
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
          #Ok(session.records.find(func r = r.envelope.header.revision == session.revision and r.envelope.header.message_id == message_id and visible(caller, conversation_id, r.created_at_ms)))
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
          Cipher.page({ session with records = session.records.filter(func r = r.envelope.header.revision == session.revision and visible(caller, conversation_id, r.created_at_ms)) }, after, limit)
        };
      }
    } finally { leave(caller) }
    } finally { writer.leave(lease) }
  };
}
