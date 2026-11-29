import Map "mo:core/Map";
module {
  type Request = { device_id : Text; signing_key : Blob; key_package_digest : Blob; approving_device_id : ?Text };
  type Challenge = { owner : Principal; authority : Principal; revision : Nat64;
    request : Request; nonce : Blob; expires_at_ms : Nat64 };
  type Device = { device_id : Text; signing_key : Blob; key_package_digest : Blob;
    enrolled_at_ms : Nat64; revoked_at_ms : ?Nat64 };
  type Account = { revision : Nat64; devices : [Device]; pending : ?Challenge };
  public func migration(_ : {}) : { var private_chat_devices : Map.Map<Principal, Account> } {
    { var private_chat_devices = Map.empty<Principal, Account>() }
  }
}