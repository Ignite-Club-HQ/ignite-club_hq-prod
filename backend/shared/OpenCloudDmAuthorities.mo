import Principal "mo:core/Principal";
import DevDmAuthorities "DevDmAuthorities";

module {
  public func prodIdentity() : Principal { Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai") };
  public func prodRecoveryRoot() : Principal { Principal.fromText("gpwmf-yiaaa-aaac5-aaeia-cai") };

  public func prodThreadMessaging(service : Principal) : ?Principal {
    switch (service.toText()) {
      case ("fndr2-iyaaa-aaac5-aaeda-cai" or "ehmta-kiaaa-aaac5-aaeea-cai" or "eslcn-laaaa-aaac5-aaehq-cai")
        ?Principal.fromText("e4jpf-qqaaa-aaac5-aaegq-cai");
      case ("ggvhz-oaaaa-aaac5-aaejq-cai" or "gutqa-cqaaa-aaac5-aaelq-cai" or "hl3dx-biaaa-aaac5-aaeoa-cai")
        ?Principal.fromText("hz5uo-nyaaa-aaac5-aaena-cai");
      case (_) null;
    }
  };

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
