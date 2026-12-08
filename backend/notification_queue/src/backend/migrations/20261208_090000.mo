import Array "mo:core/Array";
import Map "mo:core/Map";
import Text "mo:core/Text";

module {
  type Before = { owner : Text; club : Text; users : [Text]; related : Text; alerts : [{ key : Text; due_ms : Nat64 }] };
  type After = {
    owner : Text; club : Text; users : [Text]; related : Text;
    alerts : [{ key : Text; due_ms : Nat64; players : ?[{ off : Text; on : Text }] }];
  };

  public func migration(old : { pitchSubAlerts : Map.Map<Text, Before> }) : { var pitchSubAlerts : Map.Map<Text, After> } {
    let pending = Map.empty<Text, After>();
    for ((key, board) in old.pitchSubAlerts.entries()) {
      pending.add(key, { board with alerts = board.alerts.map(func alert = { alert with players = null }) });
    };
    { var pitchSubAlerts = pending }
  };
}
