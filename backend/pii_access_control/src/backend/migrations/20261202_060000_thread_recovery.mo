import Map "mo:core/Map";

module {
  public func migration(_ : {}) : { var dev_thread_recovery_wraps : Map.Map<Principal, [(Text, Blob)]> } {
    { var dev_thread_recovery_wraps = Map.empty<Principal, [(Text, Blob)]>() }
  };
}
