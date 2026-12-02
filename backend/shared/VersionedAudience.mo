import Iter "mo:core/Iter";
import Map "mo:core/Map";
import Nat64 "mo:core/Nat64";
import Principal "mo:core/Principal";

module {
  public type Kind = { #names; #photos };
  public type Scope = { club : Text; kind : Kind };
  public type Submission = { recipient : Principal; ciphertext : Blob };
  public type Epoch = { number : Nat64; members : [Principal]; wraps : Map.Map<Principal, Blob> };
  public type State = { var current : Nat64; epochs : Map.Map<Nat64, Epoch> };
  public type Plan = { previous : Nat64; current : ?Nat64; recipients : [Principal] };
  public type Personal = { epoch : Nat64; ciphertext : Blob };
  public type Result<T> = { #Ok : T; #Err : Text };

  public func empty() : State {
    { var current = 0; epochs = Map.empty<Nat64, Epoch>() }
  };

  public func key(scope : Scope) : Text {
    (switch (scope.kind) { case (#names) "names"; case (#photos) "photos" }) # ":" # scope.club
  };

  public func current(state : State, members : [Principal]) : ?Epoch {
    switch (state.epochs.get(state.current)) {
      case (?epoch) { if (members == epoch.members) ?epoch else null };
      case null null;
    }
  };

  public func plan(state : State, members : [Principal], mayPublish : Bool) : Plan {
    let live = switch (current(state, members)) { case (?epoch) ?epoch.number; case null null };
    { previous = state.current; current = live; recipients = if (mayPublish and live == null) members else [] }
  };

  public func publish(state : State, previous : Nat64, members : [Principal], submitted : [Submission]) : Result<Epoch> {
    switch (current(state, members)) { case (?existing) return #Ok(existing); case null {} };
    if (previous != state.current or previous == 18_446_744_073_709_551_615)
      return #Err("Audience changed; refresh before retrying");
    if (members.size() == 0 or members.size() != submitted.size()) return #Err("Exact current recipients required");
    let wraps = Map.empty<Principal, Blob>();
    for (row in submitted.values()) {
      // SDK IBE envelope for the 32-byte scope hash and 32-byte AES key.
      if (row.ciphertext.size() != 200 or wraps.containsKey(row.recipient))
        return #Err("Invalid encrypted recipient key");
      wraps.add(row.recipient, row.ciphertext);
    };
    if (not members.values().all(func member = wraps.containsKey(member))) return #Err("Exact current recipients required");
    let epoch = { number = previous + 1; members; wraps };
    state.epochs.add(epoch.number, epoch);
    state.current := epoch.number;
    #Ok(epoch)
  };

  public func personal(state : State, epoch : Nat64, member : Principal, currentMembers : [Principal]) : ?Personal {
    if (not currentMembers.values().any(func candidate = candidate == member)) return null;
    let ?entry = state.epochs.get(epoch) else return null;
    let ?ciphertext = entry.wraps.get(member) else return null;
    ?{ epoch; ciphertext }
  };
}
