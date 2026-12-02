import Principal "mo:core/Principal";

module {
  // Stable layout of deployed legacy data. Only the pinned DEV retirement
  // operation consumes it. The canister does not expose legacy endpoints.
  type Request = { device_id : Text; signing_key : Blob; key_package_digest : Blob; approving_device_id : ?Text };
  public type Challenge = { owner : Principal; authority : Principal; revision : Nat64; request : Request; nonce : Blob; expires_at_ms : Nat64 };
  type Device = { device_id : Text; signing_key : Blob; key_package_digest : Blob; enrolled_at_ms : Nat64; revoked_at_ms : ?Nat64 };
  public type Account = { revision : Nat64; devices : [Device]; pending : ?Challenge };
  type Member = { owner : Principal; device_id : Text; signing_key : Blob; registry_revision : Nat64 };
  type Header = { conversation : Text; revision : Nat64; epoch : Nat64; sender : Principal; sender_device_id : Text; message_id : Text };
  type Receipt = { envelope : { header : Header; ciphertext : Blob }; sequence : Nat64; created_at_ms : Nat64 };
  public type Session = { conversation_id : Text; revision : Nat64; epoch : Nat64; members : [Member]; accepted : [Principal]; welcome : ?Blob; records : [Receipt]; next_sequence : Nat64 };
  public type Offer = { owner : Principal; device_id : Text; signing_key : Blob; registry_revision : Nat64; key_package : Blob; key_package_digest : Blob };
}
