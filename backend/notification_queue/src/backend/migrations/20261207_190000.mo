import Map "mo:core/Map";

module {
  type NativeChatDeliveryPreview = {
    sender : Text;
    scope : Text;
    binding : Text;
    expires : Nat64;
    rows : [{ recipient : Text; public_key : Text; payload : Text }];
  };

  public func migration(_ : {}) : { var nativeChatPreviews : Map.Map<Text, NativeChatDeliveryPreview> } {
    { var nativeChatPreviews = Map.empty() }
  }
}
