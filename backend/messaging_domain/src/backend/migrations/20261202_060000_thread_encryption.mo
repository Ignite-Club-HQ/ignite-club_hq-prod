import Map "mo:core/Map";
import Threads "../../../../shared/ThreadVetKeys";

module {
  public func migration(_ : {}) : { var thread_encryption_audiences : Map.Map<Text, Threads.Audience>; var encrypted_broadcast_floor : Nat64 } {
    { var thread_encryption_audiences = Map.empty<Text, Threads.Audience>(); var encrypted_broadcast_floor = 1 }
  };
}
