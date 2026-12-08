import Text "mo:core/Text";
import Iter "mo:core/Iter";
import Array "mo:core/Array";
import NativeChatPreview "./NativeChatPreview";

module {
  public type Alert = { key : Text; due_ms : Nat64; sealed : [NativeChatPreview.Sealed] };
  public type Request = { #Targets; #Schedule : [Alert]; #Queue : Alert };
  public type Reply = { #Targets : [NativeChatPreview.Target]; #Scheduled : Nat; #Queued : Nat };
  public type Result = { #Ok : Reply; #Err : Text };
  public type Scope = { board : Text; club : Text; event : ?Text };

  public let kind = "pitch_board_substitution";
  public let summary = "A planned substitution is due";

  public func isPersonal(key : Text) : Bool {
    Text.endsWith(key, #text "-self")
  };

  public func recipients(key : Text, owner : Text, users : [Text]) : [Text] {
    if (isPersonal(key)) users.filter(func user = user == owner) else users
  };

  public func previewKey(key : Text, owner : Text) : Text {
    if (isPersonal(key)) key # "|" # owner else key
  };

  public func related(scope : Scope) : Text {
    switch (scope.event) { case (?event) scope.board # "\u{001F}" # event; case null scope.board }
  };

  public func keyMatches(board : Text, key : Text) : Bool {
    let bare = switch (Text.stripStart(board, #text "event-group-")) {
      case (?group) Text.stripStart(key, #text ("pitch-" # group # "-")) ?? return false;
      case null key;
    };
    let slot = Text.stripStart(Text.stripEnd(bare, #text "-self") ?? bare, #text "pitch-sub-") ?? return false;
    let components = slot.split(#char '-').toArray();
    if (components.size() != 7 or (components[5] != "1" and components[5] != "2")) return false;
    let uuidLengths = [8, 4, 4, 4, 12];
    var index = 0;
    while (index < uuidLengths.size()) {
      if (components[index].size() != uuidLengths[index] or not components[index].chars().all(func c =
        (c >= '0' and c <= '9') or (c >= 'a' and c <= 'f'))) return false;
      index += 1;
    };
    components[6].size() > 0 and components[6].size() <= 5 and
      components[6].chars().all(func c = c >= '0' and c <= '9')
  };
};
