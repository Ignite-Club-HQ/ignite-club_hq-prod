import Map "mo:core/Map";

module {
  type NativeChatDeliveryPreview = {
    sender : Text;
    scope : Text;
    binding : Text;
    expires : Nat64;
    rows : [{ recipient : Text; public_key : Text; payload : Text }];
  };
  type ScheduledChatNotice = {
    author : Text; club : ?Text; slot : Nat64; mentions : [Principal];
    sealed : [{ recipient : Text; public_key : Text; payload : Text }];
  };

  public func migration(_ : {}) : {
    var nativeChatPreviews : Map.Map<Text, NativeChatDeliveryPreview>;
    var scheduledChatNotices : Map.Map<Text, ScheduledChatNotice>;
  } {
    { var nativeChatPreviews = Map.empty(); var scheduledChatNotices = Map.empty() }
  }
}
