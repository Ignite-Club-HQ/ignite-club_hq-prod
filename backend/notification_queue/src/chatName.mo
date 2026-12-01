import Text "mo:core/Text";
import Char "mo:core/Char";
module {
  public func stored(value : Text) : Text {
    // Opaque references must survive intact so authorized recipients can unlock
    // the name. The queue has neither key material nor a decryption path.
    if (Text.startsWith(value, #text "pii-display-name:")) {
      if (value.size() <= 256 and not Text.contains(value, #char '\u{1F}')) return value;
      return "";
    };
    var out = "";
    var n = 0;
    for (ch in value.chars()) {
      if (n >= 60) break;
      if (ch != '\u{1F}') { out #= ch.toText(); n += 1 };
    };
    out
  };
}