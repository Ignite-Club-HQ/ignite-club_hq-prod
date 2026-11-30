import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Nat64 "mo:core/Nat64";
import Blob "mo:core/Blob";
import Text "mo:core/Text";
module {
  public func migration(_ : {}) : {
    var private_chat_packages : Map.Map<Text, { owner : Principal; device_id : Text;
      signing_key : Blob; registry_revision : Nat64; key_package : Blob; key_package_digest : Blob }>
  } {
    { var private_chat_packages = Map.empty<Text, { owner : Principal; device_id : Text;
      signing_key : Blob; registry_revision : Nat64; key_package : Blob; key_package_digest : Blob }>() }
  }
}