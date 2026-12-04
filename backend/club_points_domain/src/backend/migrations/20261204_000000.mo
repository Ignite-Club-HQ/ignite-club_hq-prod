import Map "mo:core/Map";
import Queue "mo:core/Queue";
module {
  public func migration(_ : {}) : {
    var rewardSequence : Nat;
    var redemptionRequests : Map.Map<Text, Text>;
    var rewardNotices : Map.Map<Text, { id : Text; club : Text; recipient : Principal; kind : Text; body : Text }>;
    var pendingRewardNotices : Queue.Queue<Text>;
    var hiddenLeaderboardMembers : Map.Map<Text, Bool>;
  } {
    {
      var rewardSequence = 0;
      var redemptionRequests = Map.empty();
      var rewardNotices = Map.empty();
      var pendingRewardNotices = Queue.empty();
      var hiddenLeaderboardMembers = Map.empty();
    }
  }
}
