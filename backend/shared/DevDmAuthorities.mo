import Principal "mo:core/Principal";

module {
  public func identity() : Principal { Principal.fromText("h5lly-yyaaa-aaac5-aadqq-cai") };
  public func piiFor(messaging : Principal) : ?Principal {
    switch (messaging.toText()) {
      case ("gzgek-byaaa-aaac5-aadwq-cai") ?Principal.fromText("ekzhk-jaaaa-aaac5-aadya-cai");
      case ("f4s7b-4qaaa-aaac5-aad5a-cai") ?Principal.fromText("fjvom-5yaaa-aaac5-aad6q-cai");
      case (_) null;
    }
  };

  public func messagingFor(pii : Principal) : ?Principal {
    switch (pii.toText()) {
      case ("ekzhk-jaaaa-aaac5-aadya-cai") ?Principal.fromText("gzgek-byaaa-aaac5-aadwq-cai");
      case ("fjvom-5yaaa-aaac5-aad6q-cai") ?Principal.fromText("f4s7b-4qaaa-aaac5-aad5a-cai");
      case (_) null;
    }
  };
}
