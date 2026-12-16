import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, Copy, Globe2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { countryName } from "@/lib/countries";
import { unavailableCountryMessage, type CountryAvailabilityConfig, type CountryStatus } from "@/lib/countryAvailability";
import { registerCountryInterest } from "@/live/publicCountryInterest";

type Props = {
  country: string;
  status: CountryStatus;
  config: CountryAvailabilityConfig;
  /** The signed-in account's ID, so an admin can approve a pilot registration. */
  accountId?: string | null;
};

/** Shown instead of the Create button when a club's country is not open for registration. */
export function CountryUnavailableNotice({ country, status, config, accountId }: Props) {
  const place = countryName(country);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [adult, setAdult] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!emailOk || !adult || sending) return;
    setSending(true);
    setProblem(null);
    try {
      await registerCountryInterest({ email, name, country, accountRef: accountId });
      setSent(true);
    } catch (error) {
      console.warn("[CountryInterest] not saved", error);
      setProblem("We couldn't save your details. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  const copyAccountId = async () => {
    if (!accountId) return;
    try {
      await navigator.clipboard.writeText(accountId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section aria-labelledby="country-unavailable-title" className="rounded-xl border border-border bg-card p-5 space-y-4">
      <div className="flex items-start gap-3">
        <div className="shrink-0 rounded-full bg-primary/10 p-2.5">
          <Globe2 className="h-5 w-5 text-primary" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <h2 id="country-unavailable-title" className="text-base font-semibold text-foreground">
            {status === "unavailable" ? `Ignite isn't available in ${place}` : `Ignite isn't in ${place} yet`}
          </h2>
          <p className="text-sm text-muted-foreground">{unavailableCountryMessage(config, status)}</p>
        </div>
      </div>

      {status === "pilot_only" && (
        <div className="rounded-lg border border-border bg-muted/50 p-3 space-y-2">
          <p className="text-sm text-foreground">
            We're running an invitation-only pilot in {place}. If Ignite has invited your club, send us your account ID so we can approve your registration.
          </p>
          {accountId && (
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1.5 text-xs text-foreground">{accountId}</code>
              <Button type="button" variant="outline" size="sm" onClick={copyAccountId}>
                <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          )}
        </div>
      )}

      {sent ? (
        <div role="status" className="flex items-start gap-2 rounded-lg bg-success/10 p-3">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <p className="text-sm text-foreground">Thanks — we'll email you when Ignite Club HQ is available in {place}.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3 border-t border-border pt-4" noValidate>
          <p className="text-sm font-medium text-foreground">Want to know when we arrive?</p>
          <div className="space-y-1.5">
            <Label htmlFor="interest-email">Email</Label>
            <Input id="interest-email" type="email" inputMode="email" autoComplete="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="interest-name">Name <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="interest-name" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="flex items-start gap-2.5">
            <Checkbox id="interest-adult" checked={adult} onCheckedChange={(value) => setAdult(value === true)} className="mt-0.5" />
            <Label htmlFor="interest-adult" className="text-sm font-normal leading-snug text-foreground">
              I'm 18 or over and I'd like Ignite to email me when it's available in {place}.
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            We'll use these details only to tell you about Ignite Club HQ availability in {place}. We won't share them, and you can ask us to delete them at any time. See our{" "}
            <Link to="/privacy" target="_blank" rel="noopener" className="font-medium text-primary underline underline-offset-2">Privacy Policy</Link>.
          </p>
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          <Button type="submit" variant="outline" className="w-full" disabled={!emailOk || !adult || sending}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" /> : "Keep me posted"}
          </Button>
        </form>
      )}
    </section>
  );
}
