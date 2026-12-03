import Principal "mo:core/Principal";
import DevDmAuthorities "DevDmAuthorities";

module {
  public func prodIdentity() : Principal { Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai") };

  public func isProdMessaging(canister : Principal) : Bool {
    switch (canister.toText()) {
      case ("e4jpf-qqaaa-aaac5-aaegq-cai" or "hz5uo-nyaaa-aaac5-aaena-cai") true;
      case (_) false;
    }
  };

  public func isProdPii(canister : Principal) : Bool {
    switch (canister.toText()) {
      case ("gpwmf-yiaaa-aaac5-aaeia-cai" or "hm2fd-mqaaa-aaac5-aaeoq-cai") true;
      case (_) false;
    }
  };

  public func piiFor(messaging : Principal) : ?Principal {
    switch (messaging.toText()) {
      case ("e4jpf-qqaaa-aaac5-aaegq-cai") ?Principal.fromText("gpwmf-yiaaa-aaac5-aaeia-cai");
      case ("hz5uo-nyaaa-aaac5-aaena-cai") ?Principal.fromText("hm2fd-mqaaa-aaac5-aaeoq-cai");
      case (_) DevDmAuthorities.piiFor(messaging);
    }
  };

  public func messagingFor(pii : Principal) : ?Principal {
    switch (pii.toText()) {
      case ("gpwmf-yiaaa-aaac5-aaeia-cai") ?Principal.fromText("e4jpf-qqaaa-aaac5-aaegq-cai");
      case ("hm2fd-mqaaa-aaac5-aaeoq-cai") ?Principal.fromText("hz5uo-nyaaa-aaac5-aaena-cai");
      case (_) DevDmAuthorities.messagingFor(pii);
    }
  };
}
