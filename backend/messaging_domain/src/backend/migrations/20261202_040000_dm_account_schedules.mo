import Map "mo:core/Map";
import Schedule "../../DmAccountSchedule";

module {
  public func migration(_ : {}) : { var dm_account_jobs : Schedule.Jobs; var dm_account_due : Schedule.Due } {
    { var dm_account_jobs = Map.empty<Text, Map.Map<Text, Schedule.Job>>(); var dm_account_due = Map.empty<Nat64, [Schedule.Reference]>() }
  };
}
