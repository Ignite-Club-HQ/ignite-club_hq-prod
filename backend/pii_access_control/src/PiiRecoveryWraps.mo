import Array "mo:core/Array";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

module {
  public type Scope = {
    #club_name : { club : Text; authority : Principal };
    #club_photo : Text;
    #own_display_name;
  };
  public type Entry = { scope : Scope; ciphertext : Blob };
  public let maxEntries : Nat = 24;
  // SDK envelope: 8-byte version, 12-byte nonce, 48 key bytes and 16-byte tag.
  public let ciphertextSize : Nat = 84;

  public func validClub(club : Text) : Bool =
    club.size() > 0 and club.size() <= 64 and not Text.contains(club, #char '\u{1f}') and not Text.contains(club, #char '/');

  public func valid(scope : Scope) : Bool {
    switch (scope) {
      case (#club_name(name)) validClub(name.club) and not name.authority.isAnonymous();
      case (#club_photo(club)) validClub(club);
      case (#own_display_name) true;
    }
  };

  public func read(entries : [Entry], scope : Scope) : ?Blob {
    switch (entries.find(func row = row.scope == scope)) {
      case (?entry) ?entry.ciphertext;
      case null null;
    }
  };

  public func store(entries : [Entry], scope : Scope, ciphertext : Blob) : ?[Entry] {
    if (not valid(scope) or ciphertext.size() != ciphertextSize) return null;
    let other = entries.filter(func row = row.scope != scope);
    if (other.size() >= maxEntries) return null;
    ?other.concat([{ scope; ciphertext }])
  };
}
