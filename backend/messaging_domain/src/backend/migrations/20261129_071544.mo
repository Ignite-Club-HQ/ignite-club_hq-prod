import Map "mo:core/Map";
module {
  type Member = { owner : Principal; device_id : Text; signing_key : Blob; registry_revision : Nat64 };
  type Header = { conversation : Text; revision : Nat64; epoch : Nat64; sender : Principal; sender_device_id : Text; message_id : Text };
  type Envelope = { header : Header; ciphertext : Blob };
  type Receipt = { envelope : Envelope; sequence : Nat64; created_at_ms : Nat64 };
  type Session = { conversation_id : Text; revision : Nat64; epoch : Nat64; members : [Member]; accepted : [Principal];
    welcome : ?Blob; records : [Receipt]; next_sequence : Nat64 };
  public func migration(_ : {}) : { var private_chat_ciphertext : Map.Map<Text, Session> } {
    { var private_chat_ciphertext = Map.empty<Text, Session>() }
  }
}
