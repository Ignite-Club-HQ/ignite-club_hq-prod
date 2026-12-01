import Principal "mo:core/Principal";
module {
  // No role or governor override. The caller of this pure policy must supply
  // authoritative conversation state and fresh account admission evidence.
  public func permitted(subject : Principal, club : Text, team : ?Text,
    participants : [Principal], blocked : Bool, fenced : Bool) : Bool {
    if (subject.isAnonymous() or club != "dm" or team != null or blocked or fenced) return false;
    if (participants.size() != 2) return false;
    let a = participants[0];
    let b = participants[1];
    not a.isAnonymous() and not b.isAnonymous() and a != b and (subject == a or subject == b)
  };
}
