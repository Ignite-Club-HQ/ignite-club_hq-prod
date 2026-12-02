import Map "mo:core/Map";
import Recovery "../../PiiRecoveryWraps";

module {
  public func migration(_ : {}) : { var dev_pii_recovery_wraps : Map.Map<Principal, [Recovery.Entry]> } {
    { var dev_pii_recovery_wraps = Map.empty<Principal, [Recovery.Entry]>() }
  };
}
