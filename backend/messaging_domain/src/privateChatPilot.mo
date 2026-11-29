import Principal "mo:core/Principal";
import Array "mo:core/Array";
import Devices "privateChatDevices";

// A two-account DEV acceptance permission, not a general encryption release.
module {
  public func configured(authority : Principal, identity : ?Principal, admission : Bool,
    enabled : ?Text, first : ?Text, second : ?Text) : Bool {
    admission and Devices.devAuthority(authority, identity) and enabled == ?"1" and
    first != null and second != null and first != second and first != ?"2vxsx-fae" and
    second != ?"2vxsx-fae" and first != ?"aaaaa-aa" and second != ?"aaaaa-aa"
  };
  public func caller(caller : Principal, first : ?Text, second : ?Text) : Bool {
    not caller.isAnonymous() and caller != Principal.fromText("aaaaa-aa") and
    (first == ?caller.toText() or second == ?caller.toText())
  };
  public func pair(participants : [Principal], first : ?Text, second : ?Text) : Bool {
    participants.size() == 2 and participants[0] != participants[1] and
    participants.all(func p = caller(p, first, second))
  };
}