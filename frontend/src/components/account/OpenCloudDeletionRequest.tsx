import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { myOpenCloudDeletionRequest } from "@/live/features/insights";

type Receipt = Awaited<ReturnType<typeof myOpenCloudDeletionRequest>>;
type RequestState = { phase: "loading" | "failed" } | { phase: "ready"; receipt: Receipt };

const STATUS = { received: "Request received", "in-review": "Under review", closed: "Request closed" };

export function OpenCloudDeletionRequest({ principal, privacyEmail }: { principal: string; privacyEmail: string }) {
  const [state, setState] = useState<RequestState>({ phase: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    let active = true;
    void import("@/live/features/insights")
      .then(api => api.myOpenCloudDeletionRequest(principal))
      .then(receipt => { if (active) setState({ phase: "ready", receipt }); })
      .catch(() => { if (active) setState({ phase: "failed" }); });
    return () => { active = false; };
  }, [principal, refresh]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setSubmitting(true);
    setSubmitError(false);
    try {
      const api = await import("@/live/features/insights");
      const receipt = await api.myOpenCloudDeletionRequest(principal, email.trim());
      if (!receipt) throw new Error("Missing deletion request receipt");
      setState({ phase: "ready", receipt });
      setEmail("");
      setOpen(false);
    } catch {
      setSubmitError(true);
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  const receipt = state.phase === "ready" ? state.receipt : null;
  return (
    <Card className="border-destructive/50">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-destructive">
          <Trash2 className="h-5 w-5" aria-hidden="true" />
          Delete Ignite account
        </CardTitle>
        <CardDescription>Request permanent deletion of your Ignite account. You will keep your separate Internet Identity sign-in.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {state.phase === "loading" && <p role="status" className="text-sm text-muted-foreground">Checking deletion requests…</p>}
        {state.phase === "failed" && (
          <div className="space-y-2">
            <p role="alert" className="text-sm">We couldn’t check your deletion requests. You can also contact <a className="underline" href={`mailto:${privacyEmail}`}>{privacyEmail}</a>.</p>
            <Button variant="outline" onClick={() => { setState({ phase: "loading" }); setRefresh(value => value + 1); }}>Try again</Button>
          </div>
        )}
        {receipt && (
          <div role="status" className="space-y-1 text-sm">
            <p className="font-medium">{STATUS[receipt.status]}</p>
            <p className="text-muted-foreground">Reference {receipt.reference}</p>
            <p className="text-muted-foreground">
              {receipt.status === "closed" ? "Our privacy team has recorded that it sent the outcome to your contact email." : "Our privacy team will email you with the next steps and expected timing. Your account remains active while your request is reviewed."}
            </p>
          </div>
        )}
        {state.phase === "ready" && (!receipt || receipt.status === "closed") && (
          <AlertDialog open={open} onOpenChange={value => {
            if (pending.current) return;
            setOpen(value);
            if (!value) { setEmail(""); setSubmitError(false); }
          }}>
            <AlertDialogTrigger asChild><Button variant="destructive">Request account deletion</Button></AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Request permanent deletion?</AlertDialogTitle>
                <AlertDialogDescription>
                  We’ll review what can be deleted and any records we need to keep. Enter an email address you can access after your Ignite account is deleted so we can tell you the outcome.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <form onSubmit={submit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="deletion-contact-email">Contact email</Label>
                  <Input id="deletion-contact-email" type="email" autoComplete="email" maxLength={254} required
                    value={email} onChange={event => setEmail(event.target.value)} disabled={submitting} />
                </div>
                {submitError && <p role="alert" className="text-sm text-destructive">We couldn’t confirm your request. Try again to recover the existing receipt or submit the request.</p>}
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
                  <Button type="submit" variant="destructive" disabled={submitting}>{submitting ? "Sending request…" : "Submit deletion request"}</Button>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </CardContent>
    </Card>
  );
}
