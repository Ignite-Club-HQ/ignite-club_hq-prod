import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

module {
  public func club(path : Text) : ?Text {
    let parts = Array.fromIter(Text.split(path, #char '/'));
    if (parts.size() != 4 or parts[0] != "clubs" or parts[1] == "" or parts[1].size() > 64 or parts[2] != "gallery-v2" or parts[3] == "")
      return null;
    ?parts[1]
  };

  public func epoch(prefix : Blob, owner : Principal) : ?Nat64 {
    let id = owner.toBlob().toArray();
    if (prefix.size() < 17 + id.size() or Array.fromIter(prefix.values().take(8)) != Text.encodeUtf8("IG PHEv1").toArray())
      return null;
    let header = Array.fromIter(prefix.values().take(17 + id.size()));
    if (Nat8.toNat(header[16]) != id.size() or not id.keys().all(func n = id[n] == header[17 + n])) return null;
    var generation : Nat64 = 0;
    for (n in prefix.values().drop(8).take(8)) generation := (generation << 8) | Nat.toNat64(Nat8.toNat(n));
    if (generation == 0) null else ?generation
  };
}
