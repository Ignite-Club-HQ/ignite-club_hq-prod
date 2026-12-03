import Map "mo:core/Map";
import Audience "../../DmAccountAudience";

module {
  public func migration(_ : {}) : { var dm_account_audiences : Map.Map<Text, Audience.Thread> } {
    { var dm_account_audiences = Map.empty<Text, Audience.Thread>() }
  };
}
