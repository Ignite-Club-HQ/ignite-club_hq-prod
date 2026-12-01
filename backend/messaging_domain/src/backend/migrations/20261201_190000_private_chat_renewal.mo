import Map "mo:core/Map";
import Principal "mo:core/Principal";
module {
  type Request = { device_id : Text; signing_key : Blob; key_package_digest : Blob; approving_device_id : ?Text };
  type Challenge = { owner : Principal; authority : Principal; revision : Nat64; request : Request; nonce : Blob; expires_at_ms : Nat64 };
  type Member = { owner : Principal; device_id : Text; signing_key : Blob; registry_revision : Nat64 };
  type Header = { conversation : Text; revision : Nat64; epoch : Nat64; sender : Principal; sender_device_id : Text; message_id : Text };
  type Receipt = { envelope : { header : Header; ciphertext : Blob }; sequence : Nat64; created_at_ms : Nat64 };
  type Session = { conversation_id : Text; revision : Nat64; epoch : Nat64; members : [Member]; accepted : [Principal]; welcome : ?Blob; records : [Receipt]; next_sequence : Nat64 };
  public func migration(_ : {}) : { var private_chat_replacement_confirmations : Map.Map<Principal, Challenge>; var private_chat_archives : Map.Map<Text, Session> } {
    { var private_chat_replacement_confirmations = Map.empty<Principal, Challenge>(); var private_chat_archives = Map.empty<Text, Session>() }
  }
}
