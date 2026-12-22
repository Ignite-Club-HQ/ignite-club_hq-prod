import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ProfilePolicyLinks } from "@/components/ProfilePolicyLinks";
import { getActiveIcpTarget } from "@/live/targetRegistry";

interface Props {
  onContinue: (release: string) => Promise<{ error: Error | null }>;
}

export function IcpProfileAgreement({ onContinue }: Props) {
  const target = getActiveIcpTarget();
  const source = [target.host, target.canisterIds.identity_access, target.canisterIds.club_domain];
  const policy = useQuery({
    queryKey: ["icp-profile-legal-release", source],
    queryFn: async () => (await import("@/live/legalTerms")).readIcpProfileLegalRelease(target),
    retry: 1,
  });
  const release = policy.data?.release;
  const agreementKey = release ? JSON.stringify([source, release]) : null;
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [acceptedKey, setAcceptedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accepted = agreementKey !== null && acceptedKey === agreementKey;

  async function continueSetup() {
    if (busy || !policy.isSuccess || !release || !adultConfirmed || !accepted) return;
    setBusy(true);
    setError(null);
    try {
      const result = await onContinue(release);
      if (result.error) throw result.error;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not continue profile setup.");
      void policy.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col justify-center px-6 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <h1 className="text-2xl font-semibold">Set up your profile</h1>
      <p className="mt-2 text-sm text-muted-foreground">Confirm your eligibility and review the policies before adding your profile details.</p>
      <div className="mt-6 space-y-4">
        <div className="flex items-start gap-3">
          <Checkbox id="profile-adult" className="mt-0.5" checked={adultConfirmed} disabled={busy}
            onCheckedChange={value => setAdultConfirmed(value === true)} />
          <div>
            <Label htmlFor="profile-adult" className="cursor-pointer text-sm">I am 18 or older</Label>
            <p className="mt-1 text-xs text-muted-foreground">Junior players can participate through a profile managed by an adult.</p>
          </div>
        </div>
        {policy.isPending && <p role="status" className="text-sm text-muted-foreground">Loading the current Terms and Privacy Policy…</p>}
        {policy.isError && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">We couldn't load the current Terms and Privacy Policy.</p>
            <Button type="button" variant="outline" onClick={() => void policy.refetch()} disabled={policy.isFetching}>Try again</Button>
          </div>
        )}
        {policy.isSuccess && (
          <div className="flex items-start gap-3">
            <Checkbox id="profile-policies" className="mt-0.5" checked={accepted} disabled={busy}
              onCheckedChange={value => setAcceptedKey(value === true ? agreementKey : null)} />
            <div>
              <Label htmlFor="profile-policies" className="cursor-pointer text-sm leading-relaxed"><ProfilePolicyLinks /></Label>
              <p className="mt-1 text-xs text-muted-foreground">Version {release}</p>
            </div>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="button" className="w-full" onClick={() => void continueSetup()}
          disabled={!policy.isSuccess || policy.isFetching || !adultConfirmed || !accepted || busy}>
          {busy ? "Saving…" : "Continue"}
        </Button>
      </div>
    </main>
  );
}
