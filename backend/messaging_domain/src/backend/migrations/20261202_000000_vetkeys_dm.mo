import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Store "../../VetKeysDmStore";

module {
  public func migration(_ : {}) : {
    var vetkeys_dm_threads : Map.Map<Text, Store.Thread>;
    var vetkeys_dm_audiences : Map.Map<Text, [Principal]>;
    var dm_legacy_retired : Bool;
  } {
    { var vetkeys_dm_threads = Map.empty<Text, Store.Thread>(); var vetkeys_dm_audiences = Map.empty<Text, [Principal]>(); var dm_legacy_retired = false }
  }
}
