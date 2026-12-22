module {
  public let legacyKey = "commercial_ads_enabled_v1";
  public let storageKey = "commercial_ads_enabled_v2";
  public let scopeKey = "commercial_ads_scope_v3";
  let stopped = "false";
  let android = "\"android-au\"";
  let both = "\"android-ios-au\"";

  public func isAdvertisingKey(key : Text) : Bool {
    key == legacyKey or key == storageKey or key == scopeKey
  };

  func scope(stored : ?Text) : Text {
    switch (stored) {
      case (?value) { if (value == android or value == both) { value } else { stopped } };
      case null { stopped };
    }
  };

  public func read(key : Text, stored : ?Text) : Text {
    if (key == scopeKey) { return scope(stored) };
    // Installed Android apps recognise only the original Android value.
    if (key == storageKey and scope(stored) != stopped) { android } else { stopped }
  };

  public func next(key : Text, value : Text, stored : ?Text) : ?Text {
    if (not isAdvertisingKey(key)) { return null };
    if (value == stopped) { return ?stopped };
    let current = scope(stored);
    if (key == storageKey and value == android) {
      return ?(if (current == both) { both } else { android })
    };
    // An iOS adjustment cannot reopen ads after a concurrent emergency stop.
    if (key == scopeKey and current != stopped and (value == android or value == both)) {
      ?value
    } else { null }
  };
}
