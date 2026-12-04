import Map "mo:core/Map";
module {
  public func migration(_ : {}) : { var settledRewardNotices : Map.Map<Text, Bool> } {
    { var settledRewardNotices = Map.empty() }
  }
}
