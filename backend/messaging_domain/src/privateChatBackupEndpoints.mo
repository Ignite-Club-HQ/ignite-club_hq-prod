import Blob "mo:core/Blob";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Runtime "mo:core/Runtime";

// One opaque encrypted chat backup per account. The canister never sees the
// recovery key or plaintext; only the original caller may write or read it.
mixin (backups : Map.Map<Principal, { ciphertext : Blob; updated_ms : Nat64 }>,
  allowedTarget : () -> Bool, admit : Principal -> async (), nowMs : () -> Nat64,
  enter : Principal -> Bool, leave : Principal -> ()) {
  transient let maxBackupBytes = 1_900_000;
  func requireBackupRelease(caller : Principal) {
    if (caller.isAnonymous() or not allowedTarget()) Runtime.trap("Encrypted chat backup is not released");
  };
  public shared ({ caller }) func put_private_chat_backup(ciphertext : Blob) : async { #Ok : Nat64; #Err : Text } {
    requireBackupRelease(caller);
    if (ciphertext.size() < 28 or ciphertext.size() > maxBackupBytes) return #Err("Bounded encrypted backup required");
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await admit(caller);
      requireBackupRelease(caller);
      let at = nowMs();
      backups.add(Principal.compare, caller, { ciphertext; updated_ms = at });
      #Ok(at)
    } finally { leave(caller) }
  };
  public shared ({ caller }) func read_private_chat_backup() : async { #Ok : ?{ ciphertext : Blob; updated_ms : Nat64 }; #Err : Text } {
    requireBackupRelease(caller);
    if (not enter(caller)) throw Error.reject("Account removal fenced or operation capacity reached");
    try {
      await admit(caller);
      #Ok(backups.get(Principal.compare, caller))
    } finally { leave(caller) }
  };
}
