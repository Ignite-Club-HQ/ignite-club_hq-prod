import Map "mo:core/Map";

module {
  type Sealed = { recipient : Text; public_key : Text; payload : Text };
  type PendingChatNotice = {
    conversation : Text; sender : Principal; recipients : [Principal]; body : Text;
    binding : Text; sealed : [Sealed]; dmMessage : ?Text;
    created : Nat64; nextAttempt : Nat64;
  };
  type DmScheduledPreview = { author : Principal; peer : Principal; at : Nat64; sealed : [Sealed] };

  public func migration(_ : {}) : {
    var pendingChatNotices : Map.Map<Text, PendingChatNotice>;
    var dmScheduledPreviews : Map.Map<Text, DmScheduledPreview>;
  } {
    { var pendingChatNotices = Map.empty(); var dmScheduledPreviews = Map.empty() }
  }
}
