import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { readIcpInviteProfileReturn } from "@/lib/authRedirectStorage";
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
  const location = useLocation();
  const inviteReturn = readIcpInviteProfileReturn(location.pathname);
  const requirement = useQuery({
    queryKey: ["icp-initial-invite-terms", principal, source],
    queryFn: async () => {
      const { identity, target, terms } = await invitationTermsContext(principal, source);
      return terms.fetchInitialInviteTermsVersion(identity, target);
    },
    staleTime: 0,
    retry: 1,
  });

  if (requirement.isPending || (requirement.isFetching && requirement.data !== null)) {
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
  if (!inviteReturn) return <main className="p-6 text-center" role="alert">This invitation link is invalid.</main>;

  return <Navigate to="/complete-profile" state={{ icpInviteReturn: inviteReturn }} replace />;
}
