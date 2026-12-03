import Map "mo:core/Map";

module {
  type Copy = { club : Text; epoch : Nat64; original : Blob; ciphertext : Blob };
  public func migration(_ : {}) : { var versioned_club_names : Map.Map<Principal, [Copy]> } {
    { var versioned_club_names = Map.empty<Principal, [Copy]>() }
  };
}
