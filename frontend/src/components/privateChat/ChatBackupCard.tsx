import { useRef, useState } from "react";
import { KeyRound, Download, Upload, Copy } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { newRecoveryKey, openChatBackup, readSavedRecoveryKey, saveRecoveryKey, sealChatBackup, setRestoredThreads } from "@/live/privateChat/chatBackup";
import { listEncryptedThreads } from "@/live/privateChat/encryptedPreviewMemory";

/** Optional backup of encrypted chats, unlocked only by the member's own recovery key. */
export function ChatBackupCard({ userId }: { userId: string }) {
  const { toast } = useToast();
  const [savedKey, setSavedKey] = useState(() => readSavedRecoveryKey(userId));
  const [shownKey, setShownKey] = useState<string>();
  const [restoreKey, setRestoreKey] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const createKey = () => setShownKey(newRecoveryKey());
  const confirmKey = () => { if (!shownKey) return; saveRecoveryKey(userId, shownKey); setSavedKey(shownKey); setShownKey(undefined); };

  const download = async () => {
    if (!savedKey) return;
    setBusy(true);
    try {
      const threads = listEncryptedThreads(userId);
      const count = Object.values(threads).reduce((n, t) => n + t.length, 0);
      if (!count) { toast({ title: "Nothing to back up yet", description: "Open your encrypted chats first, then try again." }); return; }
      const text = await sealChatBackup(userId, Object.fromEntries(Object.entries(threads).map(([id, list]) => [id, list.map(({ id, author, body, sentAtMs }) => ({ id, author, body, sentAtMs }))])), savedKey);
      const name = `ignite-chat-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const file = new File([text], name, { type: "application/json" });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: "Ignite chat backup" });
      else { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
      toast({ title: "Backup saved", description: `${count} messages, locked with your recovery key. Keep the file somewhere safe.` });
    } catch (e) {
      console.warn("[chat-backup] save failed", e);
      toast({ title: "Backup not saved", description: "Something went wrong. Please try again.", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const restore = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const threads = await openChatBackup(userId, await file.text(), restoreKey);
      const n = setRestoredThreads(userId, threads);
      toast({ title: "Chats restored", description: `${n} messages are back in your chats on this device.` });
      setRestoreKey("");
    } catch (e) {
      toast({ title: "Couldn't restore", description: e instanceof Error ? e.message : "Please try again.", variant: "destructive" });
    } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-primary/10"><KeyRound className="h-5 w-5 text-primary" /></div>
          <div className="min-w-0 flex-1">
            <span className="font-medium">Encrypted chat backup</span>
            <p className="text-xs text-muted-foreground">Only your recovery key can open it — not us, not club admins. Lose the key and the backup can't be opened.</p>
          </div>
        </div>
        {shownKey ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">Your recovery key — write it down now</p>
            <p className="font-mono text-sm break-all rounded-md bg-muted p-2">{shownKey}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(shownKey).then(() => toast({ title: "Key copied" }), () => undefined)}><Copy className="h-4 w-4 mr-1" />Copy</Button>
              <Button size="sm" onClick={confirmKey}>I've saved it</Button>
            </div>
          </div>
        ) : savedKey ? (
          <Button size="sm" onClick={download} disabled={busy}><Download className="h-4 w-4 mr-1" />Save backup</Button>
        ) : (
          <Button size="sm" onClick={createKey}>Turn on backup</Button>
        )}
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm font-medium">Restore from a backup</p>
          <Textarea value={restoreKey} onChange={(e) => setRestoreKey(e.target.value)} placeholder="Enter your 64-character recovery key" rows={2} className="font-mono text-sm" aria-label="Recovery key" />
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => void restore(e.target.files?.[0])} />
          <Button variant="outline" size="sm" disabled={busy || restoreKey.replace(/\s/g, "").length !== 64} onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4 mr-1" />Choose backup file</Button>
        </div>
      </CardContent>
    </Card>
  );
}
