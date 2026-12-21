import Principal "mo:core/Principal";
import Time "mo:core/Time";

module {
  public let configKey = "media_retention_payments_canister";

  type Club = actor {
    get_media_allowance : shared query (Text, ?Text) -> async { #Ok : { premium : Bool }; #Err : Text };
    get_app_config : shared query Text -> async ?Text;
  };
  type Payments = actor {
    get_entitlement : shared query Text -> async ?{ club_id : Text; paid_until_ms : Int };
  };

  public func validConfig(value : Text) : Bool {
    if (value == "" or value == "none") return true;
    if (value.size() > 63) return false;
    let id = Principal.fromText(value);
    not id.isAnonymous() and id != Principal.fromText("aaaaa-aa") and id.toText() == value
  };

  // Only a confirmed Free result allows expiry. Missing wiring, unknown
  // scope, a changed source or an unavailable provider all preserve bytes.
  public func premium(authority : Principal, clubId : Text, teamId : ?Text) : async ?Bool {
    let club : Club = actor (authority.toText());
    try {
      switch (await (with timeout = 5) club.get_media_allowance(clubId, teamId)) {
        case (#Err(_)) return null;
        case (#Ok(allowance)) { if (allowance.premium) return ?true };
      };
      let source = (await (with timeout = 5) club.get_app_config(configKey)) ?? return null;
      if (source == "") return null;
      if (source != "none") {
        let payments : Payments = actor (source);
        switch (await (with timeout = 5) payments.get_entitlement(clubId)) {
          case (?receipt) {
            if (receipt.club_id != clubId) return null;
            if (receipt.paid_until_ms > Time.now() / 1_000_000) return ?true;
          };
          case null {};
        }
      };
      let currentSource = await (with timeout = 5) club.get_app_config(configKey);
      if (currentSource != ?source) return null;
      switch (await (with timeout = 5) club.get_media_allowance(clubId, teamId)) {
        case (#Err(_)) null;
        case (#Ok(allowance)) ?allowance.premium;
      }
    } catch (_) { null }
  }
}
