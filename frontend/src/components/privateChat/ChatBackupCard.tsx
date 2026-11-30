import { useState, useSyncExternalStore } from "react";
import { KeyRound, Copy, CheckCircle2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { newRecoveryKey, parseRecoveryKey, readSavedRecoveryKey, saveRecoveryKey } from "@/live/privateChat/chatBackup";
import { backupNow, loadCloudBackup, readAutoBackupStatus, subscribeAutoBackupStatus } from "@/live/privateChat/autoBackup";
import { readAllRestored } from "@/live/privateChat/chatBackup";

/** Automatic backup of encrypted chats, unlocked only by the member's own recovery key. */
export function ChatBackupCard({ userId }: { userId: string }) {
  const { toast } = useToast();
  const [savedKey, setSavedKey] = useState(() => readSavedRecoveryKey(userId));
  const [shownKey, setShownKey] = useState<string>();
  const [restoreKey, setRestoreKey] = useState("");
  const [busy, setBusy] = useState(false);
  const status = useSyncExternalStore(subscribeAutoBackupStatus, readAutoBackupStatus, readAutoBackupStatus);

  const confirmKey = async () => {
    if (!shownKey) return;
    setBusy(true);
    try {
      saveRecoveryKey(userId, shownKey); setSavedKey(shownKey); setShownKey(undefined);
      const n = await backupNow(userId);
      toast({ title: "Backup is on", description: n ? `${n} messages backed up. New messages back up automatically.` : "Your encrypted chats will back up automatically." });
    } catch (e) {
      console.warn("[chat-backup] first backup failed", e);
      toast({ title: "Backup is on", description: "The first backup didn't finish yet; it will retry automatically." });
    } finally { setBusy(false); }
  };

  const restore = async () => {
    setBusy(true);
    try {
      parseRecoveryKey(restoreKey);
      await loadCloudBackup(userId, restoreKey);
      const n = Object.values(readAllRestored(userId)).reduce((c, t) => c + t.length, 0);
      if (!n) throw new Error("No backup was found for this account.");
      saveRecoveryKey(userId, restoreKey.trim()); setSavedKey(restoreKey.trim()); setRestoreKey("");
      toast({ title: "Chats restored", description: `${n} messages are back in your chats. Backup stays on.` });
    } catch (e) {
      toast({ title: "Couldn't restore", description: e instanceof Error ? e.message : "Please try again.", variant: "destructive" });
    } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-primary/10"><KeyRound className="h-5 w-5 text-primary" /></div>
          <div className="min-w-0 flex-1">
            <span className="font-medium">Encrypted chat backup</span>
            <p className="text-xs text-muted-foreground">Backs up automatically, locked with your recovery key. Only that key can open it — not us, not club admins.</p>
          </div>
        </div>
        {shownKey ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">Your recovery key — write it down now</p>
            <p className="font-mono text-sm break-all rounded-md bg-muted p-2">{shownKey}</p>
            <p className="text-xs text-muted-foreground">You'll need it to get your chats back on a new phone. If you lose it, nobody can open your backup.</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(shownKey).then(() => toast({ title: "Key copied" }), () => undefined)}><Copy className="h-4 w-4 mr-1" />Copy</Button>
              <Button size="sm" disabled={busy} onClick={() => void confirmKey()}>I've saved it</Button>
            </div>
          </div>
        ) : savedKey ? (
          <div className="flex items-center gap-2 text-sm">
            <CheckCircle2 className="h-4 w-4 text-primary" />
            <span>{status.error ?? (status.lastSavedMs ? `Backed up ${new Date(status.lastSavedMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Backup is on")}</span>
          </div>
        ) : (
          <>
            <Button size="sm" onClick={() => setShownKey(newRecoveryKey())}>Turn on backup</Button>
            <div className="space-y-2 border-t pt-3">
              <p className="text-sm font-medium">New phone? Restore your chats</p>
              <Textarea value={restoreKey} onChange={(e) => setRestoreKey(e.target.value)} placeholder="Enter your 64-character recovery key" rows={2} className="font-mono text-sm" aria-label="Recovery key" />
              <Button variant="outline" size="sm" disabled={busy || restoreKey.replace(/\s/g, "").length !== 64} onClick={() => void restore()}>Restore</Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
