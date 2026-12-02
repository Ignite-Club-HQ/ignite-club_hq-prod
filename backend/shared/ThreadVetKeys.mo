import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

module {
  public type Audience = { epoch : Nat64; members : [Principal] };
  public func context() : Blob = "ignite-opencloud-dev-thread-ibe-v1";
  public func input(authority : Principal, id : Text, epoch : Nat64) : ?Blob {
    if (id == "" or id.size() > 128 or Text.contains(id, #char '\u{1f}') or epoch == 0) return null;
    ?Text.encodeUtf8(authority.toText() # "\u{1f}" # id # "\u{1f}" # Nat64.toText(epoch))
  };
  public func marked(value : Text) : Bool = Text.startsWith(value, #text "ignite-thread-v1:");
  public func epoch(value : Text) : ?Nat64 {
    if (value.size() > 48_000 or not marked(value)) return null;
    let parts = Text.split(value, #char ':');
    ignore parts.next();
    let ?number = parts.next() else return null;
    if (number.size() > 20) return null;
    let ?amount = Nat.fromText(number) else return null;
    if (amount > 18_446_744_073_709_551_615) return null;
    let generation = Nat.toNat64(amount);
    let ?payload = parts.next() else return null;
    if (generation == 0 or Nat64.toText(generation) != number or payload.size() < 182 or parts.next() != null) return null;
    if (not Iter.all(payload.chars(), func(c) { (c >= 'A' and c <= 'Z') or (c >= 'a' and c <= 'z') or (c >= '0' and c <= '9') or c == '-' or c == '_' })) return null;
    ?generation
  };
}
