import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Nat64 "mo:core/Nat64";
import Blob "mo:core/Blob";
module {
  public func migration(_ : {}) : {
    var private_chat_backups : Map.Map<Principal, { ciphertext : Blob; updated_ms : Nat64 }>
  } {
    { var private_chat_backups = Map.empty<Principal, { ciphertext : Blob; updated_ms : Nat64 }>() }
  }
}
