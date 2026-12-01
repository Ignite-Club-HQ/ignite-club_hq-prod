import Map "mo:core/Map";
import Meter "../../VetKeysCostMeter";

module {
  public func migration(_ : {}) : {
    var vetkeys_cost_pilot : ?Meter.Pilot;
    var vetkeys_cost_ledger : Meter.Ledger;
  } {
    { var vetkeys_cost_pilot = null; var vetkeys_cost_ledger = Map.empty<Nat, Meter.Day>() }
  };
}
