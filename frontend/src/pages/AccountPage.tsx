import { supabaseOrigin } from "@/lib/supabaseEndpoint";
import { lazy, Suspense, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Loader2, FileText, Shield, DatabaseBackup, Download, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { requireAccessToken, SessionExpiredError, SESSION_EXPIRED_MESSAGE } from "@/lib/requireAccessToken";
import { isIcpProviderMounted, isSignedInWithEmail, resolveAuthBackend } from "@/live/authBackendMode";
import { opencloudEnvironment } from "@/live/opencloudEnvironment";
import { Capacitor } from "@capacitor/core";
import { downloadTextReport } from "@/lib/reportExport";

const PRIVACY_EMAIL = "privacy@igniteclubhq.app";
const ICP_DELETE_REQUEST = `mailto:${PRIVACY_EMAIL}?subject=Internet%20Identity%20account%20deletion`;

const EncryptionDevicesPanel = lazy(() => import("@/components/account/EncryptionDevicesPanel"));

export default function AccountPage() {
  const { user, signOut } = useAuth();
  const useIcpLab = resolveAuthBackend() === "icp";
  const opencloud = opencloudEnvironment();
  const usesPrivacyDeletionRequest = useIcpLab && opencloud !== null;
  const navigate = useNavigate();
  const { toast } = useToast();
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [exportingData, setExportingData] = useState(false);
  const [encryptionDevicePrincipal, setEncryptionDevicePrincipal] = useState<string>();
  const canOpenEncryptionDevices = useIcpLab && isIcpProviderMounted() && !isSignedInWithEmail() && opencloud === "opencloud-dev";

  const handleDeleteAccountIcp = async () => {
    if (usesPrivacyDeletionRequest || deletingAccount) return;
    setDeletingAccount(true);
    try {
      const { getCurrentInternetIdentity } = await import("@/live/internetIdentityAuth");
      const { eraseMyIcpAccount } = await import("@/live/accountData");
      const identity = await getCurrentInternetIdentity();
      if (!identity) {
        toast({ title: "Session expired", description: SESSION_EXPIRED_MESSAGE, variant: "destructive" });
        return;
      }
      const { note } = await eraseMyIcpAccount(identity);
      toast({ title: "Account erased", description: note });
      await signOut();
    } catch (err) {
      toast({
        title: "Failed to erase account",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (useIcpLab) {
      await handleDeleteAccountIcp();
      return;
    }
    if (deletingAccount) return;
    setDeletingAccount(true);

    let token: string;
    try {
      token = await requireAccessToken();
    } catch (err) {
      // Missing/expired session — do NOT invoke delete-account, do NOT
      // sign the user out, keep them on the page.
      toast({
        title: "Session expired",
        description: err instanceof SessionExpiredError ? err.message : SESSION_EXPIRED_MESSAGE,
        variant: "destructive",
      });
      setDeletingAccount(false);
      return;
    }

    try {
      const response = await supabase.functions.invoke('delete-account', {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (response.error) {
        toast({
          title: "Failed to schedule account deletion",
          description: response.error.message,
          variant: "destructive",
        });
        setDeletingAccount(false);
        return;
      }

      // Only sign out after the backend confirms scheduling AND returns a
      // valid ISO deletion date. A missing/invalid date is treated as a
      // failure so we never claim success or sign the user out on a
      // malformed response.
      const rawDate = response.data?.deletionDate;
      const parsed = rawDate ? new Date(rawDate) : null;
      if (!parsed || Number.isNaN(parsed.getTime())) {
        toast({
          title: "Failed to schedule account deletion",
          description: "The server returned an invalid response. Please try again.",
          variant: "destructive",
        });
        setDeletingAccount(false);
        return;
      }

      toast({
        title: "Account scheduled for deletion",
        description: `Your account will be permanently deleted on ${parsed.toLocaleDateString()}. Log back in within 30 days to recover it.`,
      });

      await signOut();
    } catch (err) {
      toast({
        title: "Failed to schedule account deletion",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
      setDeletingAccount(false);
    }
  };

  const handleExportDataIcp = async () => {
    if (exportingData) return;
    setExportingData(true);
    try {
      const { getCurrentInternetIdentity } = await import("@/live/internetIdentityAuth");
      const { exportMyIcpAccountData } = await import("@/live/accountData");
      const identity = await getCurrentInternetIdentity();
      if (!identity) {
        toast({ title: "Session expired", description: SESSION_EXPIRED_MESSAGE, variant: "destructive" });
        return;
      }
      const payload = await exportMyIcpAccountData(identity);
      await downloadTextReport(
        JSON.stringify(payload, null, 2),
        `ignite-data-export-${new Date().toISOString().split('T')[0]}.json`,
        "application/json",
      );
      toast({
        title: "Data exported",
        description: Capacitor.isNativePlatform()
          ? "Your export is ready. Use your phone's sharing options to save a copy."
          : "Your account data download has started.",
      });
    } catch (err) {
      console.error("[AccountPage] Personal-data export failed", err);
      toast({
        title: "Export failed",
        description: "We couldn't download your data. Please try again.",
        variant: "destructive",
      });
    } finally {
      setExportingData(false);
    }
  };

  const handleExportData = async () => {
    if (useIcpLab) {
      await handleExportDataIcp();
      return;
    }
    if (exportingData) return;
    setExportingData(true);

    let token: string;
    try {
      token = await requireAccessToken();
    } catch (err) {
      toast({
        title: "Session expired",
        description: err instanceof SessionExpiredError ? err.message : SESSION_EXPIRED_MESSAGE,
        variant: "destructive",
      });
      setExportingData(false);
      return;
    }

    let objectUrl: string | null = null;
    try {
      const response = await fetch(
        `${supabaseOrigin()}/functions/v1/export-user-data`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        }
      );

      if (!response.ok) {
        let errorMessage = 'Export failed';
        try {
          const errorData = await response.json();
          if (typeof errorData?.error === 'string') errorMessage = errorData.error;
        } catch {
          // ignore JSON parse errors
        }
        if (response.status === 401) {
          throw new SessionExpiredError();
        }
        throw new Error(errorMessage);
      }

      // Validate the response actually contains a downloadable ZIP before
      // creating a download link and reporting success.
      const contentType = response.headers.get('content-type') || '';
      const blob = await response.blob();
      const looksLikeZip =
        contentType.toLowerCase().includes('zip') || blob.type.toLowerCase().includes('zip');
      if (!looksLikeZip || blob.size === 0) {
        throw new Error('The server returned an unexpected response. Please try again.');
      }

      objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = `ignite-data-export-${new Date().toISOString().split('T')[0]}.zip`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      toast({
        title: "Data exported",
        description: "Your data has been downloaded as a ZIP file with CSV files inside.",
      });
    } catch (err) {
      const isSessionExpired = err instanceof SessionExpiredError;
      toast({
        title: isSessionExpired ? "Session expired" : "Export failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      // Always revoke any created object URL, including after failures
      // that happen after URL creation.
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setExportingData(false);
    }
  };

  return (
    <div className="py-6 space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h1 className="text-2xl font-bold">Account & Privacy</h1>
      </div>

      {/* Legal Links Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5" />
            Legal
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <button 
            onClick={() => navigate("/privacy")}
            className="flex items-center gap-3 p-3 rounded-lg hover:bg-muted transition-colors w-full text-left"
          >
            <Shield className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="font-medium">Privacy Policy</p>
              <p className="text-xs text-muted-foreground">How we handle your data</p>
            </div>
          </button>
          <button 
            onClick={() => navigate("/terms")}
            className="flex items-center gap-3 p-3 rounded-lg hover:bg-muted transition-colors w-full text-left"
          >
            <FileText className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="font-medium">Terms of Service</p>
              <p className="text-xs text-muted-foreground">Usage terms and conditions</p>
            </div>
          </button>
          <button 
            onClick={() => navigate("/cancellation")}
            className="flex items-center gap-3 p-3 rounded-lg hover:bg-muted transition-colors w-full text-left"
          >
            <FileText className="h-5 w-5 text-muted-foreground" />
            <div>
              <p className="font-medium">Cancellation Policy</p>
              <p className="text-xs text-muted-foreground">How to cancel your subscription</p>
            </div>
          </button>
        </CardContent>
      </Card>

      {canOpenEncryptionDevices && user?.id && (encryptionDevicePrincipal === user.id ? (
        <Suspense fallback={<p role="status" className="text-sm">Loading encryption devices…</p>}>
          <EncryptionDevicesPanel key={user.id} principal={user.id} onClose={() => setEncryptionDevicePrincipal(undefined)} />
        </Suspense>
      ) : <Card>
        <CardHeader><CardTitle>Encryption devices</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <p className="text-sm text-muted-foreground">Optional. Save protected name and photo keys on this device or open older device-protected messages.</p>
          <Button variant="outline" onClick={() => setEncryptionDevicePrincipal(user.id)}>Manage encryption devices</Button>
        </CardContent>
      </Card>)}

      {/* Export Data Card — Supabase edge function for email users, identity_access export for Internet Identity */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DatabaseBackup className="h-5 w-5" />
            {useIcpLab ? "Account data" : "Export Your Data"}
          </CardTitle>
          <CardDescription>
            {useIcpLab ? "Download a copy of your basic account records" : "Download a copy of all your personal data"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {useIcpLab ? (
            <div className="mb-4 space-y-2 text-sm text-muted-foreground">
              <p>The download includes account details, profile records, roles, recorded terms acceptance and subscription entitlements.</p>
              <p>
                For a fuller copy of your personal information, including records such as RSVPs, media or messages,
                or to request a correction, contact{" "}
                <a className="font-medium text-primary underline" href={`mailto:${PRIVACY_EMAIL}`}>{PRIVACY_EMAIL}</a>.
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground mb-4">
              Export includes your profile, roles, RSVPs, uploaded photos, comments, feedback, and more.
            </p>
          )}
          <Button 
            variant="outline" 
            onClick={handleExportData}
            disabled={exportingData}
          >
            {exportingData ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Exporting...
              </>
            ) : (
              <>
                <Download className="h-4 w-4 mr-2" />
                {useIcpLab ? "Download account data" : "Download My Data"}
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      {usesPrivacyDeletionRequest ? (
        <Card className="border-destructive/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Trash2 className="h-5 w-5" />
              Request account deletion
            </CardTitle>
            <CardDescription>Contact our privacy team to request deletion of your Ignite account.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              We may need to verify your request. We’ll explain what can be removed, any records that need to be kept
              and the expected timing. Keep passkeys and recovery phrases out of your email.
            </p>
            <Button asChild variant="outline">
              <a href={ICP_DELETE_REQUEST}>Email a deletion request</a>
            </Button>
            <p className="text-sm text-muted-foreground">{PRIVACY_EMAIL}</p>
          </CardContent>
        </Card>
      ) : (
        <Card className="border-destructive/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-5 w-5" />
              Delete Account
            </CardTitle>
            <CardDescription>
              {useIcpLab ? "Erase your Ignite account" : "Schedule your account for deletion with a 30-day recovery period"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="text-sm space-y-2">
              <p>When you delete your account:</p>
              {useIcpLab ? (
                <ul className="list-disc list-inside text-muted-foreground space-y-1">
                  <li>Successful erasure is permanent and has no recovery window.</li>
                  <li>Your Ignite account records are erased and your club and team role access is revoked.</li>
                  <li>Shared club records, parent-owned child records and some historical service records may remain.</li>
                </ul>
              ) : (
                <ul className="list-disc list-inside text-muted-foreground space-y-1">
                  <li>Your account will be scheduled for deletion in 30 days</li>
                  <li>You can recover your account by logging back in within 30 days</li>
                  <li>After 30 days, all your data will be permanently deleted</li>
                  <li>This includes profile, roles, RSVPs, photos, and messages</li>
                </ul>
              )}
            </div>
          
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" disabled={deletingAccount}>
                  {deletingAccount ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Deleting...
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-4 w-4 mr-2" />
                      Delete My Account
                    </>
                  )}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Are you sure?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {useIcpLab
                      ? "Successful erasure permanently removes your Ignite account. You will keep your separate Internet Identity sign-in."
                      : "Your account will be scheduled for permanent deletion. You have 30 days to recover it by logging back in."}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={handleDeleteAccount} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                    Yes, delete my account
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
