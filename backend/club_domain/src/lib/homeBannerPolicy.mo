import Text "mo:core/Text";

module {
  public func valid(enabled : Bool, image : ?Text) : Bool {
    switch (image) {
      case null { not enabled };
      case (?url) { url.size() <= 2048 and Text.startsWith(url, #text "https://") };
    }
  };
}