import Policy "../src/lib/countryAvailabilityPolicy";

// Launch configuration: Australia only.
assert Policy.status([], "AU") == "available";
assert Policy.status([], "NZ") == "coming_soon";
assert Policy.decision([], "AU", false, false) == "allowed";
assert Policy.decision([], "NZ", false, false) == "coming_soon";
assert Policy.decision([], "GB", false, false) == "coming_soon";
assert Policy.refusal(Policy.decision([], "AU", false, false)) == null;
assert Policy.refusal(Policy.decision([], "US", false, false)) == ?"Club registration is not open in this country yet (coming_soon)";

// Older app versions cannot name a country: they register in Australia and
// are refused whenever Australia itself is closed.
assert Policy.legacyClubCountry == "AU";
assert Policy.decision([("AU", "coming_soon")], Policy.legacyClubCountry, false, false) == "coming_soon";

// Admin changes take effect without a code change.
let changed = [("NZ", "available"), ("GB", "pilot_only"), ("US", "unavailable"), ("AU", "unavailable")];
assert Policy.decision(changed, "NZ", false, false) == "allowed";
assert Policy.decision(changed, "AU", false, false) == "unavailable";
assert Policy.decision(changed, "GB", false, false) == "pilot_only";
assert Policy.decision(changed, "US", false, false) == "unavailable";

// Pilot and exceptional registrations need an approval for that country.
assert Policy.decision(changed, "GB", false, true) == "approved";
assert Policy.decision(changed, "US", false, true) == "approved";
assert Policy.decision([], "NZ", false, true) == "approved";
assert Policy.refusal("approved") == null;

// Platform admins may register anywhere, but never with an invalid code.
assert Policy.decision(changed, "US", true, false) == "allowed";
assert Policy.decision([], "au", true, true) == "invalid";
assert Policy.decision([], "AUS", false, true) == "invalid";
assert Policy.decision([], "", false, false) == "invalid";
assert Policy.decision([], "A1", false, false) == "invalid";
assert Policy.refusal("invalid") == ?"Invalid country code";

// Only the four statuses can be saved.
assert Policy.validStatus("available") and Policy.validStatus("pilot_only") and Policy.validStatus("coming_soon") and Policy.validStatus("unavailable");
assert not Policy.validStatus("open");
assert not Policy.validStatus("");

assert not Policy.validCountryCode("ZZ");
assert not Policy.validCountryCode("AA");
assert Policy.validCountryCode("NZ") and Policy.validCountryCode("AU");
