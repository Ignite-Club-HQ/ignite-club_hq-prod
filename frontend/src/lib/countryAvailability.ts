import { countryName, isValidCountryCode } from "@/lib/countries";

/**
 * Country availability for NEW club registration. The backend owns the rule
 * (club_domain register_club refuses a closed country); everything here only
 * explains that answer to the person filling in the form.
 */
export const COUNTRY_STATUSES = ["available", "pilot_only", "coming_soon", "unavailable"] as const;
export type CountryStatus = (typeof COUNTRY_STATUSES)[number];

export const COUNTRY_STATUS_LABEL: Record<CountryStatus, string> = {
  available: "Available",
  pilot_only: "Pilot only",
  coming_soon: "Coming soon",
  unavailable: "Unavailable",
};

export const COUNTRY_STATUS_HELP: Record<CountryStatus, string> = {
  available: "New clubs can register.",
  pilot_only: "New clubs register only with an approval from an Ignite admin.",
  coming_soon: "New club registration is closed for now.",
  unavailable: "New club registration is closed.",
};

export type CountryAvailabilityConfig = {
  /** Countries an admin has set explicitly. */
  overrides: Record<string, CountryStatus>;
  /** Status of every country that is neither overridden nor available by default. */
  defaultStatus: CountryStatus;
  /** Countries that are available unless an admin overrides them. */
  defaultAvailable: string[];
};

/** Mirrors the backend's built-in default: Australia open, everywhere else coming soon. */
export const BUILT_IN_COUNTRY_AVAILABILITY: CountryAvailabilityConfig = {
  overrides: {},
  defaultStatus: "coming_soon",
  defaultAvailable: ["AU"],
};

/** An unrecognised status never opens a country. */
export function parseCountryStatus(value: unknown): CountryStatus {
  return (COUNTRY_STATUSES as readonly unknown[]).includes(value) ? (value as CountryStatus) : "unavailable";
}

export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return isValidCountryCode(code) ? code : null;
}

export function resolveCountryStatus(config: CountryAvailabilityConfig, country: string): CountryStatus {
  const code = normalizeCountryCode(country);
  if (!code) return "unavailable";
  const override = config.overrides[code];
  if (override) return override;
  return config.defaultAvailable.includes(code) ? "available" : config.defaultStatus;
}

export function availableCountries(config: CountryAvailabilityConfig): string[] {
  const codes = new Set([...config.defaultAvailable, ...Object.keys(config.overrides)]);
  return [...codes]
    .filter((code) => resolveCountryStatus(config, code) === "available")
    .sort((a, b) => countryName(a).localeCompare(countryName(b)));
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  if (names.length > 4) return `${names.slice(0, 3).join(", ")} and ${names.length - 3} other countries`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The message shown when a club's country is not open for registration. */
export function unavailableCountryMessage(config: CountryAvailabilityConfig, status: CountryStatus = "coming_soon"): string {
  const open = availableCountries(config).map(countryName);
  const where = open.length
    ? `Ignite Club HQ is currently available in ${joinNames(open)}.`
    : "Ignite Club HQ isn't open for new clubs right now.";
  if (status === "unavailable") return `${where} It isn't available in this country at the moment.`;
  return `${where} We're working to bring Ignite to more countries soon.`;
}

/** The backend's answer for one account and country (club_domain check_club_registration). */
export type RegistrationDecision = "allowed" | "approved" | "blocked";
export function parseRegistrationDecision(value: unknown): RegistrationDecision {
  return value === "allowed" || value === "approved" ? value : "blocked";
}

/** True when the backend refused a club because of its country. */
export function isCountryRegistrationRefusal(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? error ?? "");
  return /Club registration is not open in this country/i.test(message);
}

/**
 * A starting suggestion for the country picker, from what the device already
 * knows. Never a decision: the person must confirm it, because travel, VPNs
 * and borrowed devices make any detection unreliable.
 */
export function suggestClubCountry(hints: { known?: string | null; timeZone?: string | null; languages?: readonly string[] | null }): string | null {
  const known = normalizeCountryCode(hints.known);
  if (known) return known;
  if (hints.timeZone && /^Australia\//.test(hints.timeZone)) return "AU";
  for (const language of hints.languages ?? []) {
    const region = normalizeCountryCode(language.split("-")[1]);
    if (region) return region;
  }
  return null;
}
