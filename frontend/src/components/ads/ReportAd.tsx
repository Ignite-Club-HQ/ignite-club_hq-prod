import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AdMobPlacementName } from "@/lib/adMobBuild";
import { encodeFeedbackMessage } from "@/lib/feedbackFields";
import { useCommercialPrivacy } from "./AdMobPrivacy";

type Source = "Google" | "Website" | "Ignite";
const reasons = ["Inappropriate content", "Misleading or unsafe", "Other concern"];

export async function reportAdvertisement(account: string, description: string) {
  const title = "Inappropriate advertisement";
  const { withFeatureBackend } = await import("@/live/featureRouter");
  await withFeatureBackend("admin", {
    supabase: async () => {
      const { supabase } = await import("@/integrations/supabase/client");
      const { error } = await supabase.from("feedback").insert({
        user_id: account, type: "bug", message: title, title, description,
      });
      if (error) throw error;
    },
    icp: async ctx => {
      if (ctx.identity.getPrincipal().toText() !== account) throw new Error("Account changed");
      const { submitLiveFeedback } = await import("@/live/features/insights");
      await submitLiveFeedback(ctx, "bug", title, encodeFeedbackMessage(description), null);
    },
  }, { shared: "app" });
}

// Keep this outside the creative and its click target. Freeze the inventory
// reference on open, since a house ad may rotate while reporting.
export function ReportAd({ placement, source, reference }: {
  placement: AdMobPlacementName; source: Source; reference?: string;
}) {
  const privacy = useCommercialPrivacy();
  const [report, setReport] = useState("");
  const [reason, setReason] = useState(reasons[0]);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!privacy?.commercial) return null;
  const submit = async () => {
    if (!report || sending) return;
    setSending(true);
    try {
      await reportAdvertisement(privacy.account, [report, reason].join(" · "));
      setReport("");
      privacy.pause(true);
      toast.success("Report sent to Ignite. Ads paused on this device. You can resume in Settings.");
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex justify-end pt-2">
      <button type="button" className="min-h-11 px-3 text-sm text-muted-foreground underline"
        onClick={() => {
          setFailed(false);
          setReport([source, placement, Capacitor.getPlatform(), new Date().toISOString(),
            source !== "Google" ? reference : null].filter(Boolean).join(" · "));
        }}>Report ad</button>
      <Dialog open={!!report} onOpenChange={open => { if (!open && !sending) setReport(""); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Report this ad</DialogTitle>
            <DialogDescription>
              Ignite receives your account, ad source, placement, platform, time and reason.
              Reports pause ads on this device. No screenshot or club content is sent.
              {source === "Google" && " To flag the specific ad to Google, use its AdChoices menu if available."}
            </DialogDescription>
          </DialogHeader>
          <label className="grid gap-2">Reason
            <select className="min-h-11 rounded-md border bg-background p-2" value={reason}
              onChange={event => setReason(event.target.value)}>
              {reasons.map(text => <option key={text}>{text}</option>)}
            </select>
          </label>
          {failed && <p role="alert">We couldn’t confirm your report. Try again or contact Ignite support.</p>}
          <Button disabled={sending} onClick={() => void submit()}>Send report and pause ads</Button>
          <Button variant="outline" disabled={sending} onClick={() => privacy.pause(true)}>Pause ads without reporting</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
