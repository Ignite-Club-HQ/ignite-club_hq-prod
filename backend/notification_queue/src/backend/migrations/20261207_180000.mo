import Map "mo:core/Map";

module {
  type PitchDevicePreview = {
    owner : Principal;
    scope : { board : Text; club : Text; event : ?Text };
    expires : Nat64;
    rows : [{ recipient : Text; public_key : Text; payload : Text }];
  };

  public func migration(_ : {}) : { var pitchSubPreviews : Map.Map<Text, PitchDevicePreview> } {
    { var pitchSubPreviews = Map.empty() }
  }
}
