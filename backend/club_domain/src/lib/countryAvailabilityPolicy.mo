// Country availability for NEW club registration. Pure rules, shared by the
// registration gate and its tests. An empty override list is the launch
// configuration: Australia available, every other country coming soon.
module {
  public let defaultAvailableCountry : Text = "AU";
  public let defaultStatus : Text = "coming_soon";
  // Clubs created by app versions that cannot name a country.
  public let legacyClubCountry : Text = "AU";

  public func validCountryCode(country : Text) : Bool {
    if (country.size() != 2) return false;
    for (c in country.chars()) {
      if (c < 'A' or c > 'Z') return false;
    };
    true
  };

  public func validStatus(status : Text) : Bool {
    status == "available" or status == "pilot_only" or status == "coming_soon" or status == "unavailable"
  };

  public func status(overrides : [(Text, Text)], country : Text) : Text {
    for (entry in overrides.values()) {
      if (entry.0 == country) return entry.1;
    };
    if (country == defaultAvailableCountry) "available" else defaultStatus
  };

  // "allowed" | "approved" | "invalid" | the blocking status. Only an
  // available country, a platform admin or an approval opens registration.
  public func decision(overrides : [(Text, Text)], country : Text, platformAdmin : Bool, approved : Bool) : Text {
    if (not validCountryCode(country)) return "invalid";
    if (platformAdmin) return "allowed";
    let current = status(overrides, country);
    if (current == "available") return "allowed";
    if (approved) return "approved";
    current
  };

  public func refusal(decided : Text) : ?Text {
    if (decided == "allowed" or decided == "approved") return null;
    if (decided == "invalid") return ?"Invalid country code";
    ?("Club registration is not open in this country yet (" # decided # ")")
  };
}
