import Map "mo:core/Map";
import Meter "../../VetKeysCostMeter";

module {
  public func migration(_ : {}) : {
    var vetkeys_usage_first_day : ?Nat;
    var vetkeys_usage_ledger : Meter.Ledger
  } {
    { var vetkeys_usage_first_day = null; var vetkeys_usage_ledger = Map.empty<Nat, Meter.Day>() }
  };
}
