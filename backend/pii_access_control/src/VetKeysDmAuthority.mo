import Principal "mo:core/Principal";
module {
  // The configured principal must originate from trusted deployment
  // configuration, never from the key request.
  public func permitted(configured : ?Principal, requested : Principal) : Bool {
    switch (configured) {
      case null false;
      case (?authority) {
        not authority.isAnonymous() and
        authority != Principal.fromText("aaaaa-aa") and
        authority == requested
      };
    }
  };
}
