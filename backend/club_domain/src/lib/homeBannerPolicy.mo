import Text "mo:core/Text";
import Array "mo:core/Array";

module {
  public func canManage(roles : [(Text, ?Text)]) : Bool {
    roles.any(func(role) = role.0 == "club_admin" and role.1 == null)
  };

  public func valid(enabled : Bool, image : ?Text) : Bool {
    switch (image) {
      case null { not enabled };
      case (?url) { url.size() <= 2048 and Text.startsWith(url, #text "https://") };
    }
  };
}