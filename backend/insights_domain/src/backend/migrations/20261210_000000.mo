import Map "mo:core/Map";
import Types "../../types";

module {
  public func migration(_ : {}) : { var websiteAdBookings : Map.Map<Text, Types.WebsiteAdBooking> } {
    { var websiteAdBookings = Map.empty() }
  }
}
