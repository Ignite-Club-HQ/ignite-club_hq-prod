import { useMemo } from "react";
import { BadgeCheck, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/useAuth";
import { ISO_COUNTRY_CODES, countryName } from "@/lib/countries";
import type { ClubCountryGate } from "@/hooks/useClubCountryGate";
import { CountryUnavailableNotice } from "./CountryUnavailableNotice";

/**
 * "Which country does your club operate in?" — chosen and confirmed by the
 * person, then checked against the backend's country settings. When the
 * country is not open, the friendly notice replaces the confirmation.
 */
export function ClubCountryStep({ gate, organisation = "club" }: { gate: ClubCountryGate; organisation?: string }) {
  const { user } = useAuth();
  const countries = useMemo(
    () => [...ISO_COUNTRY_CODES].sort((a, b) => countryName(a).localeCompare(countryName(b))),
    [],
  );
  const place = gate.country ? countryName(gate.country) : "";

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="club-country" className="text-sm font-medium">Which country does your {organisation} operate in?</Label>
        <Select value={gate.country || undefined} onValueChange={gate.setCountry}>
          <SelectTrigger id="club-country" className="w-full h-12 text-base">
            <SelectValue placeholder="Choose a country" />
          </SelectTrigger>
          <SelectContent className="max-h-[40vh]" position="popper" sideOffset={4}>
            {countries.map((code) => (
              <SelectItem key={code} value={code} className="py-2.5 text-base">{countryName(code)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {gate.suggested && gate.country === gate.suggested && !gate.confirmed && gate.state !== "blocked" && (
          <p className="text-xs text-muted-foreground">We've suggested {place} from your device. Change it if your {organisation} is based somewhere else.</p>
        )}
      </div>

      {gate.state === "checking" && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Checking availability in {place}…
        </p>
      )}

      {gate.state === "error" && (
        <div role="alert" className="rounded-lg border border-border bg-muted/50 p-3 space-y-2">
          <p className="text-sm text-foreground">We couldn't check whether Ignite is available in {place}. Check your connection and try again.</p>
          <Button type="button" variant="outline" size="sm" onClick={gate.retry}>Try again</Button>
        </div>
      )}

      {(gate.state === "open" || gate.state === "approved") && (
        <div className="space-y-2">
          {gate.state === "approved" && (
            <p className="flex items-start gap-2 rounded-lg bg-success/10 p-3 text-sm text-foreground">
              <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              Your account has been approved to register a {organisation} in {place}.
            </p>
          )}
          <div className="flex items-start gap-2.5 rounded-lg border border-border p-3">
            <Checkbox id="club-country-confirm" checked={gate.confirmed} onCheckedChange={(value) => gate.setConfirmed(value === true)} className="mt-0.5" />
            <div className="space-y-1">
              <Label htmlFor="club-country-confirm" className="text-sm font-medium leading-snug text-foreground">
                I confirm my {organisation} operates in {place}.
              </Label>
              <p className="text-xs text-muted-foreground">Your {organisation}'s data is kept in line with this country's rules. It can't be changed later.</p>
            </div>
          </div>
        </div>
      )}

      {gate.state === "blocked" && gate.status && gate.config && (
        <CountryUnavailableNotice country={gate.country} status={gate.status} config={gate.config} accountId={user?.id ?? null} />
      )}
    </div>
  );
}
