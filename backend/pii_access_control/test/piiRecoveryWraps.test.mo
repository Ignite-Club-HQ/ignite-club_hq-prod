import Array "mo:core/Array";
import Principal "mo:core/Principal";
import Nat "mo:core/Nat";
import Recovery "../src/PiiRecoveryWraps";

let owner = Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai");
let photo : Recovery.Scope = #club_photo("club-a");
let name : Recovery.Scope = #club_name({ club = "club-a"; authority = owner });
let bytes = Array.toBlob(Array.repeat<Nat8>(4, Recovery.ciphertextSize));
let other = Array.toBlob(Array.repeat<Nat8>(9, Recovery.ciphertextSize));
assert Recovery.store([], #club_photo("club/a"), bytes) == null;
assert Recovery.store([], #club_photo("club\u{1f}a"), bytes) == null;
assert Recovery.store([], photo, "not an encrypted key") == null;
let opened = switch (Recovery.store([], photo, bytes)) { case (?value) value; case null { assert false; [] } };
assert Recovery.read(opened, photo) == ?bytes;
assert Recovery.read(opened, name) == null;
assert Recovery.read(opened, #own_display_name) == null;
let replaced = switch (Recovery.store(opened, photo, other)) { case (?value) value; case null { assert false; [] } };
assert replaced.size() == 1 and Recovery.read(replaced, photo) == ?other;
let full = Array.tabulate<Recovery.Entry>(Recovery.maxEntries, func i = {
  scope = #club_photo(Nat.toText(i)); ciphertext = bytes;
});
assert Recovery.store(full, photo, bytes) == null;
assert Recovery.store(full, #club_photo("0"), other) != null;
