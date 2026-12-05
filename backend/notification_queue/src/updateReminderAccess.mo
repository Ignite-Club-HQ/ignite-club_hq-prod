import Principal "mo:core/Principal";
import Text "mo:core/Text";

module {
  public func protectedKind(kind : Text) : Bool {
    Text.startsWith(kind, #text "update_reminder")
  };

  public type PushTarget = { platform : Text; version : Text };

  public func pushTarget(related : ?Text) : ?PushTarget {
    let encoded = switch (related) { case (?value) value; case null return null };
    let fields = Text.split(encoded, #char '\u{1f}');
    if (fields.next() != ?"update-reminder") return null;
    let platform = switch (fields.next()) { case (?value) value; case null return null };
    let version = switch (fields.next()) { case (?value) value; case null return null };
    if (fields.next() != null or version.size() > 64 or
      (platform != "all" and platform != "ios" and platform != "android" and platform != "web")) return null;
    ?{ platform; version }
  };

  public func matchesDevice(target : PushTarget, platform : Text, version : ?Text) : Bool {
    (platform == "ios" or platform == "android") and
      (target.platform == "all" or target.platform == platform) and
      (target.version == "" or version == ?target.version)
  };

  // Validate the entire audience before the caller writes any queue records.
  public func authorize(
    caller : Principal,
    users : [Text],
    club : Text,
    adminCheck : Principal -> async Bool,
    memberCheck : (Principal, Text) -> async Bool,
  ) : async { #Ok; #Err : Text } {
    if (Principal.isAnonymous(caller)) { return #Err("App admin required") };
    let admin = try { await adminCheck(caller) } catch (_) { false };
    if (not admin) { return #Err("App admin required") };
    for (user in users.values()) {
      let principal = Principal.fromText(user);
      if (Principal.isAnonymous(principal)) { return #Err("Invalid recipient") };
      let member = try { await memberCheck(principal, club) }
        catch (_) { return #Err("Could not verify update reminder recipient") };
      if (not member) { return #Err("Recipient is not in the reminder club") };
    };
    #Ok
  };
}