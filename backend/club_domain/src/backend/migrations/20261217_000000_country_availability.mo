module {
  // Country availability for NEW club registration. Types frozen inline.
  // countryAvailability: (ISO code, status) overrides of the built-in default.
  // countryAvailabilityAudit: (action, country, before, after, subject, actor, at_ms).
  // clubRegistrationApprovals: (account, country, note, approved_by, at_ms).
  public func migration(_ : {}) : {
    var countryAvailability : [(Text, Text)];
    var countryAvailabilityAudit : [(Text, Text, Text, Text, Text, Principal, Nat64)];
    var clubRegistrationApprovals : [(Principal, Text, Text, Principal, Nat64)]
  } {
    { var countryAvailability = []; var countryAvailabilityAudit = []; var clubRegistrationApprovals = [] }
  }
}
