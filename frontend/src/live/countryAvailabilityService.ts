import { withFeatureBackend } from "./featureRouter";
import {
  BUILT_IN_COUNTRY_AVAILABILITY,
  parseRegistrationDecision,
  resolveCountryStatus,
  type CountryAvailabilityConfig,
  type RegistrationDecision,
} from "@/lib/countryAvailability";

/**
 * What the registration form asks before a club is created. New clubs are
 * only created with secure sign-in, so the email branch has nothing to open:
 * it reports the built-in default and never approves anyone.
 */
export async function readCountryAvailability(): Promise<CountryAvailabilityConfig> {
  return withFeatureBackend("membership", {
    supabase: async () => BUILT_IN_COUNTRY_AVAILABILITY,
    icp: async (ctx) => (await import("./features/countryAvailability")).getLiveCountryAvailability(ctx),
  }, { shared: "app" });
}

/** The backend's answer for the signed-in account, including any approval. */
export async function checkClubRegistration(country: string): Promise<RegistrationDecision> {
  return withFeatureBackend("membership", {
    supabase: async () => (resolveCountryStatus(BUILT_IN_COUNTRY_AVAILABILITY, country) === "available" ? "allowed" : "blocked"),
    icp: async (ctx) => parseRegistrationDecision(await (await import("./features/countryAvailability")).checkLiveClubRegistration(ctx, country)),
  }, { shared: "app" });
}
