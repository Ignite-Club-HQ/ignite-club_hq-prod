import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/hooks/useAuth";
import { LEGAL_URLS } from "@/lib/legalLinks";
import { getActiveIcpTarget, type IcpTargetConfig } from "@/live/targetRegistry";

function targetKey(target: IcpTargetConfig) {
  return JSON.stringify([target.host, target.canisterIds.identity_access, target.canisterIds.club_domain]);
}

async function invitationTermsContext(principal: string, source: string) {
  const [{ getCurrentInternetIdentity }, terms] = await Promise.all([
    import("@/live/internetIdentityAuth"),
    import("@/live/legalTerms"),
  ]);
  const identity = await getCurrentInternetIdentity();
  const target = getActiveIcpTarget();
  if (!identity || identity.getPrincipal().toText() !== principal || targetKey(target) !== source) {
    throw new Error("Your sign-in session changed. Open the invitation again.");
  }
  return { identity, target, terms };
}

export function IcpInviteTermsGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (!user || user.app_metadata?.provider !== "icp") return <>{children}</>;
  const target = getActiveIcpTarget();
  if (target.networkKind !== "cloud_engine") return <>{children}</>;
  const source = targetKey(target);
  return <SignedInInviteTerms key={JSON.stringify([user.id, source])} principal={user.id} source={source}>{children}</SignedInInviteTerms>;
}

function SignedInInviteTerms({ principal, source, children }: { principal: string; source: string; children: ReactNode }) {
  const requirement = useQuery({
    queryKey: ["icp-initial-invite-terms", principal, source],
    queryFn: async () => {
      const { identity, target, terms } = await invitationTermsContext(principal, source);
      return terms.fetchInitialInviteTermsVersion(identity, target);
    },
    staleTime: 0,
    retry: 1,
  });

  if (requirement.isPending) {
    return <main className="p-6 text-center" role="status">Checking invitation requirements…</main>;
  }
  if (requirement.isError) {
    return (
      <main className="mx-auto max-w-md space-y-4 p-6">
        <p role="alert">We couldn't check your invitation requirements. Please try again.</p>
        <Button onClick={() => void requirement.refetch()} disabled={requirement.isFetching}>Try again</Button>
      </main>
    );
  }
  if (requirement.data === null) return <>{children}</>;
  const version = requirement.data;

  return <InviteTermsAgreement key={version} version={version} onConfirm={async () => {
    const { identity, target, terms } = await invitationTermsContext(principal, source);
    const current = await terms.fetchInitialInviteTermsVersion(identity, target);
    if (current !== null) {
      if (current !== version) {
        await requirement.refetch();
        throw new Error("The invitation requirements changed. Review the documents again.");
      }
      const currentSession = await invitationTermsContext(principal, source);
      const receipt = await terms.setIcpTermsAcceptance(currentSession.identity, version, target);
      if (receipt.termsVersion !== version || await terms.fetchInitialInviteTermsVersion(identity, target) !== null) {
        throw new Error("The receipt could not be verified. Please try again.");
      }
    }
    await requirement.refetch();
  }} />;
}

function InviteTermsAgreement({ version, onConfirm }: { version: number; onConfirm: () => Promise<void> }) {
  const [sawTerms, setSawTerms] = useState(false);
  const [sawPrivacy, setSawPrivacy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = String(version).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const canConfirm = sawTerms && sawPrivacy && agreed && !saving;

  async function confirm() {
    if (!canConfirm) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "We couldn't save your confirmation. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto max-w-md space-y-5 p-6">
      <h1 className="text-xl font-semibold">Review the Terms and Privacy Policy</h1>
      <p className="text-sm text-muted-foreground">Confirm both documents to continue to your invitation. Version {label}.</p>
      <div className="space-y-3">
        <a className="block text-primary underline" href={LEGAL_URLS.terms} target="_blank" rel="noopener noreferrer" onClick={() => setSawTerms(true)}>Terms of Service</a>
        <a className="block text-primary underline" href={LEGAL_URLS.privacy} target="_blank" rel="noopener noreferrer" onClick={() => setSawPrivacy(true)}>Privacy Policy</a>
      </div>
      <div className="flex items-start gap-3">
        <Checkbox id="invite-legal-agreement" checked={agreed} onCheckedChange={checked => setAgreed(checked === true)} />
        <label htmlFor="invite-legal-agreement" className="text-sm">I accept the Terms of Service and acknowledge the Privacy Policy.</label>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button className="w-full" disabled={!canConfirm} onClick={() => void confirm()}>{saving ? "Saving…" : "Confirm and continue"}</Button>
    </main>
  );
}
