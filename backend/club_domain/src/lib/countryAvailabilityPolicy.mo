import Text "mo:core/Text";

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
    Text.contains("|AD|AE|AF|AG|AI|AL|AM|AO|AQ|AR|AS|AT|AU|AW|AX|AZ|BA|BB|BD|BE|BF|BG|BH|BI|BJ|BL|BM|BN|BO|BQ|BR|BS|BT|BV|BW|BY|BZ|CA|CC|CD|CF|CG|CH|CI|CK|CL|CM|CN|CO|CR|CU|CV|CW|CX|CY|CZ|DE|DJ|DK|DM|DO|DZ|EC|EE|EG|EH|ER|ES|ET|FI|FJ|FK|FM|FO|FR|GA|GB|GD|GE|GF|GG|GH|GI|GL|GM|GN|GP|GQ|GR|GS|GT|GU|GW|GY|HK|HM|HN|HR|HT|HU|ID|IE|IL|IM|IN|IO|IQ|IR|IS|IT|JE|JM|JO|JP|KE|KG|KH|KI|KM|KN|KP|KR|KW|KY|KZ|LA|LB|LC|LI|LK|LR|LS|LT|LU|LV|LY|MA|MC|MD|ME|MF|MG|MH|MK|ML|MM|MN|MO|MP|MQ|MR|MS|MT|MU|MV|MW|MX|MY|MZ|NA|NC|NE|NF|NG|NI|NL|NO|NP|NR|NU|NZ|OM|PA|PE|PF|PG|PH|PK|PL|PM|PN|PR|PS|PT|PW|PY|QA|RE|RO|RS|RU|RW|SA|SB|SC|SD|SE|SG|SH|SI|SJ|SK|SL|SM|SN|SO|SR|SS|ST|SV|SX|SY|SZ|TC|TD|TF|TG|TH|TJ|TK|TL|TM|TN|TO|TR|TT|TV|TW|TZ|UA|UG|UM|US|UY|UZ|VA|VC|VE|VG|VI|VN|VU|WF|WS|YE|YT|ZA|ZM|ZW|", #text("|" # country # "|"))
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
