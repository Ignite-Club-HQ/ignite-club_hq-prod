import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ownNameShareProblem, type OwnNameShareProblem } from "@/lib/ownNameShareProblem";

const PROBLEM_TEXT: Record<OwnNameShareProblem, string> = {
  SIGN_IN: "Your sign-in changed while sharing. Reopen the app and try again.",
  CONNECTION: "There was a connection problem. Try again.",
  NAME_CHANGED: "Your saved name changed while sharing. Open Edit Profile, save your name, then try again.",
  CONFLICT: "An older copy of your name is blocking the update.",
  NOT_SWITCHED_ON: "Name sharing isn't switched on for the app yet.",
  NO_SAVED_NAME: "Your name hasn't been saved securely yet. Open Edit Profile and save your name.",
  REFUSED: "The name service didn't accept your name yet.",
};

async function nameContext() {
  const [{ getCurrentInternetIdentity }, { getActiveIcpTarget }] = await Promise.all([
    import("@/live/internetIdentityAuth"), import("@/live/targetRegistry"),
  ]);
  const identity = await getCurrentInternetIdentity();
  if (!identity) throw new Error("Not signed in");
  return { identity, target: getActiveIcpTarget() };
}

/** Shows whether club members can see the signed-in person's name, and shares
 * it straight away when a club is still missing it. */
export function OwnNameSharingStatus({ principal, name }: { principal: string; name: string | null | undefined }) {
  const [sharing, setSharing] = useState(false);
  const [problem, setProblem] = useState<OwnNameShareProblem | null>(null);
  const autoShared = useRef(false);
  const status = useQuery({
    queryKey: ["own-club-name-sharing", principal],
    enabled: !!principal && !!name,
    staleTime: 30_000,
    queryFn: async () => (await import("@/live/ownClubNameSharing")).readOwnClubNameSharing(await nameContext()),
  });
  const rows = status.data ?? [];
  const missing = rows.filter(row => !row.shared);

  const share = async () => {
    if (!name) return;
    setSharing(true);
    setProblem(null);
    try {
      const mod = await import("@/live/ownClubNameSharing");
      try {
        await mod.shareOwnNameWithClubsNow(await nameContext(), name);
      } catch (error) {
        console.warn("[profile] sharing name with clubs failed", error);
        setProblem(ownNameShareProblem(error));
      }
      await status.refetch();
    } finally {
      setSharing(false);
    }
  };

  // Opening the profile shares the name at once with any club still missing it.
  useEffect(() => {
    if (autoShared.current || sharing || !missing.length) return;
    autoShared.current = true;
    void share();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing.length]);

  useEffect(() => {
    if (!status.error) return;
    console.warn("[profile] name sharing check failed", status.error);
    setProblem(ownNameShareProblem(status.error));
  }, [status.error]);

  if (!name || (!status.isLoading && !status.error && rows.length === 0)) return null;
  if (status.isLoading || (sharing && !problem)) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="own-name-sharing">
        <Loader2 className="h-4 w-4 animate-spin" /> Checking your clubs can see your name…
      </p>
    );
  }
  if (!missing.length && !status.error) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="own-name-sharing">
        <CheckCircle2 className="h-4 w-4 text-primary" /> Members of your {rows.length === 1 ? "club" : `${rows.length} clubs`} can see your name.
      </p>
    );
  }
  const firstError = missing.find(row => row.error)?.error;
  const shownProblem = problem ?? (firstError ? ownNameShareProblem(firstError) : null);
  return (
    <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 space-y-2" data-testid="own-name-sharing">
      <p className="flex items-start gap-2 text-sm">
        <AlertCircle className="h-4 w-4 mt-0.5 text-destructive shrink-0" />
        <span>
          {status.error
            ? "We couldn't check whether your clubs can see your name."
            : `Members of ${missing.length === 1 ? "1 of your clubs" : `${missing.length} of your clubs`} can't see your name yet.`}
          {shownProblem && <> {PROBLEM_TEXT[shownProblem]}</>}
          {shownProblem && <span className="block text-xs text-muted-foreground mt-1">Reference: {shownProblem}</span>}
        </span>
      </p>
      <Button size="sm" variant="outline" onClick={() => void share()} disabled={sharing}>
        {sharing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
        Share my name now
      </Button>
    </div>
  );
}
