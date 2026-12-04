import Queue "mo:core/Queue";
module {
  public func migration(_ : {}) : {
    var eventRewardJobs : Queue.Queue<{
      event : Text;
      recipient : Text;
      child : ?Text;
      action : Text;
      accepted_at_ms : Nat64;
    }>;
  } {
    { var eventRewardJobs = Queue.empty() }
  }
}
