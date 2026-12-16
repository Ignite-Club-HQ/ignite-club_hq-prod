import { describe, expect, it } from "vitest";
import {
  BUILT_IN_COUNTRY_AVAILABILITY as BUILT_IN,
  availableCountries,
  isCountryRegistrationRefusal,
  parseCountryStatus,
  parseRegistrationDecision,
  resolveCountryStatus,
  suggestClubCountry,
  unavailableCountryMessage,
  type CountryAvailabilityConfig,
} from "./countryAvailability";

describe("country availability", () => {
  it("starts with Australia available and every other country coming soon", () => {
    expect(resolveCountryStatus(BUILT_IN, "AU")).toBe("available");
    for (const code of ["NZ", "GB", "US", "CA", "SG"]) expect(resolveCountryStatus(BUILT_IN, code)).toBe("coming_soon");
  });

  it("applies admin changes without a code change, including closing Australia", () => {
    const config: CountryAvailabilityConfig = { ...BUILT_IN, overrides: { NZ: "available", GB: "pilot_only", US: "unavailable", AU: "coming_soon" } };
    expect(resolveCountryStatus(config, "NZ")).toBe("available");
    expect(resolveCountryStatus(config, "GB")).toBe("pilot_only");
    expect(resolveCountryStatus(config, "US")).toBe("unavailable");
    expect(resolveCountryStatus(config, "AU")).toBe("coming_soon");
    expect(availableCountries(config)).toEqual(["NZ"]);
  });

  it("never opens a country for an unknown code or status", () => {
    expect(resolveCountryStatus(BUILT_IN, "ZZ")).toBe("unavailable");
    expect(resolveCountryStatus(BUILT_IN, "")).toBe("unavailable");
    expect(parseCountryStatus("open")).toBe("unavailable");
    expect(parseRegistrationDecision("coming_soon")).toBe("blocked");
    expect(parseRegistrationDecision("approved")).toBe("approved");
  });

  it("uses the agreed wording and names newly opened countries", () => {
    expect(unavailableCountryMessage(BUILT_IN)).toBe(
      "Ignite Club HQ is currently available in Australia. We're working to bring Ignite to more countries soon.",
    );
    expect(unavailableCountryMessage({ ...BUILT_IN, overrides: { NZ: "available" } })).toContain("Australia and New Zealand");
  });

  it("recognises the backend's country refusal", () => {
    expect(isCountryRegistrationRefusal(new Error("Create club: Club registration is not open in this country yet (coming_soon)"))).toBe(true);
    expect(isCountryRegistrationRefusal(new Error("Club already exists"))).toBe(false);
  });

  it("only suggests a country; a travelling Australian still chooses their own", () => {
    expect(suggestClubCountry({ known: "nz", timeZone: "Australia/Adelaide" })).toBe("NZ");
    expect(suggestClubCountry({ timeZone: "Australia/Adelaide", languages: ["en-GB"] })).toBe("AU");
    expect(suggestClubCountry({ timeZone: "Europe/London", languages: ["en", "en-AU"] })).toBe("AU");
    expect(suggestClubCountry({ timeZone: "Europe/London", languages: ["en"] })).toBeNull();
  });
});
