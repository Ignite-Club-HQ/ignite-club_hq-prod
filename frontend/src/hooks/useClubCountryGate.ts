import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { getCurrentCountry } from "@/live/userCountry";
import { checkClubRegistration, readCountryAvailability } from "@/live/countryAvailabilityService";
import {
  resolveCountryStatus,
  suggestClubCountry,
  type CountryAvailabilityConfig,
  type CountryStatus,
} from "@/lib/countryAvailability";

export type ClubCountryGateState = "choose" | "checking" | "error" | "open" | "approved" | "blocked";

export type ClubCountryGate = {
  country: string;
  setCountry: (code: string) => void;
  /** The country offered as a starting point, if the device suggested one. */
  suggested: string | null;
  confirmed: boolean;
  setConfirmed: (value: boolean) => void;
  state: ClubCountryGateState;
  status: CountryStatus | null;
  config: CountryAvailabilityConfig | null;
  retry: () => void;
  /** True only when the backend says this account may register here and the person confirmed the country. */
  canRegister: boolean;
};

function deviceSuggestion(): string | null {
  let timeZone: string | null = null;
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null; } catch { /* no hint */ }
  const languages = typeof navigator !== "undefined" ? navigator.languages : [];
  // Uses only what the device already knows: no extra location lookup.
  return suggestClubCountry({ known: getCurrentCountry().country, timeZone, languages });
}

/**
 * The country step of club registration. It reads the backend's country
 * settings and, for a country that is not openly available, asks the backend
 * whether this account has been approved. It only explains the answer: the
 * backend refuses the registration itself.
 */
export function useClubCountryGate(): ClubCountryGate {
  const { user } = useAuth();
  const [suggested] = useState<string | null>(deviceSuggestion);
  const [country, setCountryState] = useState<string>(suggested ?? "");
  const [confirmed, setConfirmed] = useState(false);

  const availability = useQuery({
    queryKey: ["country-availability", user?.id],
    queryFn: readCountryAvailability,
    enabled: !!user,
    staleTime: 60_000,
  });
  const config = availability.data ?? null;
  const status = config && country ? resolveCountryStatus(config, country) : null;

  const approval = useQuery({
    queryKey: ["club-registration-check", user?.id, country],
    queryFn: () => checkClubRegistration(country),
    enabled: !!user && !!country && !!status && status !== "available",
    staleTime: 30_000,
  });

  const setCountry = useCallback((code: string) => {
    setCountryState(code);
    setConfirmed(false);
  }, []);
  const retry = useCallback(() => {
    void availability.refetch();
    if (approval.isError) void approval.refetch();
  }, [availability, approval]);

  let state: ClubCountryGateState;
  if (!country) state = "choose";
  else if (availability.isError || approval.isError) state = "error";
  else if (!status) state = "checking";
  else if (status === "available") state = "open";
  else if (approval.data === undefined) state = "checking";
  else if (approval.data === "blocked") state = "blocked";
  else state = approval.data === "approved" ? "approved" : "open";

  return {
    country, setCountry, suggested, confirmed, setConfirmed, state, status, config, retry,
    canRegister: confirmed && (state === "open" || state === "approved"),
  };
}
