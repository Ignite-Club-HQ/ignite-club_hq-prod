import Map "mo:core/Map";
import Audience "../../../../shared/VersionedAudience";

module {
  public func migration(_ : {}) : { var versioned_club_audiences : Map.Map<Text, Audience.State> } {
    { var versioned_club_audiences = Map.empty<Text, Audience.State>() }
  };
}
