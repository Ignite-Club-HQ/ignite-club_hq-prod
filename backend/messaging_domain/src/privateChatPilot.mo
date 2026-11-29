import Principal "mo:core/Principal";
import Array "mo:core/Array";
import Devices "privateChatDevices";

// All admitted DEV accounts may opt in; each DM remains participant-only.
// This permission does not release native/PROD or bypass account admission.
module {
  public func configured(authority : Principal, identity : ?Principal, admission : Bool,
    enabled : ?Text, allAccounts : ?Text) : Bool {
    admission and Devices.devAuthority(authority, identity) and enabled == ?"1" and allAccounts == ?"1"
  };
  public func caller(caller : Principal) : Bool {
    not caller.isAnonymous() and caller != Principal.fromText("aaaaa-aa")
  };
  public func pair(account : Principal, participants : [Principal]) : Bool {
    caller(account) and
    participants.size() == 2 and participants[0] != participants[1] and
    participants.all(func p = caller(p)) and participants.any(func p = p == account)
  };
}