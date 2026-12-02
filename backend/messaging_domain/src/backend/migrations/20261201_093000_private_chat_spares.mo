import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Nat64 "mo:core/Nat64";
import Blob "mo:core/Blob";
import Text "mo:core/Text";
module {
  type Offer = { owner : Principal; device_id : Text; signing_key : Blob;
    registry_revision : Nat64; key_package : Blob; key_package_digest : Blob };
  public func migration(_ : {}) : {
    var private_chat_spares : Map.Map<Principal, [Offer]>;
    var private_chat_claims : Map.Map<Text, Nat64>
  } {
    { var private_chat_spares = Map.empty<Principal, [Offer]>(); var private_chat_claims = Map.empty<Text, Nat64>() }
  }
}
