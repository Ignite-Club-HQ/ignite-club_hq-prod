import Principal "mo:core/Principal";
import DevDmAuthorities "DevDmAuthorities";

module {
  public let retainedBytes : Nat = 104_857_600;
  public let photoLimit : Nat = 10;
  public let photoBytes : Nat = 1_048_576;
  // The existing upload protocol allows up to 64 KiB of encryption framing.
  public let photoWireBytes : Nat = 1_114_112;

  public func enabled(identity : ?Principal) : Bool { identity == ?DevDmAuthorities.identity() };

  public func teamLimit(paidTeams : Nat) : Nat { 1 + paidTeams };

  public func photo(category : Text) : Bool {
    category == "gallery_photo" or category == "chat_photo"
  };

  public func uploadError(category : Text, wireBytes : Nat, reservedOrUsed : Nat) : ?Text {
    if (not photo(category)) return ?"FreeClubFilesRequirePro";
    if (wireBytes > photoWireBytes) return ?"FreeClubPhotoTooLarge";
    if (reservedOrUsed >= photoLimit) return ?"FreeLimitReached:club_photo";
    null
  };
}
