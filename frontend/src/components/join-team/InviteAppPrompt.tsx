import { useState } from "react";
import { Download, Smartphone } from "lucide-react";

import { Button } from "@/components/ui/button";
import { setInviteFlowContext, getInviteFlowContext } from "@/components/InviteFlowProgress";
import { isInAppBrowser, openInAppAddresses, storeLinkFor, storePlatform } from "@/lib/appOpenLinks";
import { appStoreLink } from "@/lib/publicAppUrl";

/**
 * Shown on an invitation opened in a web browser or inside another app's
 * browser (WhatsApp, Messenger, Instagram, SMS): open the invitation in the
 * Ignite app, or get the app from the right store. `path` is the invitation's
 * own address (/join/<token>), remembered so the invitation resumes afterwards.
 */
export function InviteAppPrompt({ path, userAgent = navigator.userAgent }: { path: string; userAgent?: string }) {
  const [tried, setTried] = useState(false);
  const platform = storePlatform(userAgent);
  const inApp = isInAppBrowser(userAgent);
  const storeLink = storeLinkFor(userAgent);

  const rememberInvite = () => {
    try { localStorage.setItem("pwa_pending_invite", path); } catch { /* the link itself still works */ }
    setInviteFlowContext({
      ...(getInviteFlowContext() ?? {}),
      active: true,
      inviteToken: path.split("?")[0].split("/").pop() || undefined,
      currentStep: "install",
    });
  };

  const openInApp = () => {
    setTried(true);
    const [first, second] = openInAppAddresses(userAgent, path);
    if (!first) return;
    window.location.href = first;
    if (second) setTimeout(() => { window.location.href = second; }, 800);
  };

  const download = (target: "ios" | "android") => {
    rememberInvite();
    window.location.href = appStoreLink(target);
  };

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-4" data-testid="invite-app-prompt">
      {platform && (
        <Button onClick={openInApp} className="w-full" size="lg">
          <Smartphone className="mr-2 h-5 w-5" />
          Open in Ignite
        </Button>
      )}
      {platform && storeLink ? (
        <p className="text-center text-sm text-muted-foreground">
          Don't have the app?{" "}
          <button type="button" onClick={() => download(platform)} className="font-medium text-primary underline">
            Download it
          </button>
        </p>
      ) : (
        <div className="space-y-2">
          <p className="text-center text-sm text-muted-foreground">Don't have the app? Download it</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={() => download("ios")}>
              <Download className="mr-2 h-4 w-4" />iPhone
            </Button>
            <Button variant="outline" onClick={() => download("android")}>
              <Download className="mr-2 h-4 w-4" />Android
            </Button>
          </div>
        </div>
      )}
      {tried && platform && (
        <p className="text-center text-xs text-muted-foreground">
          If Ignite didn't open, download it, then tap your invite link again.
        </p>
      )}
      {inApp && (
        <p className="text-center text-xs text-muted-foreground">
          You're viewing this inside another app. Ignite works best in its own app.
        </p>
      )}
    </div>
  );
}
