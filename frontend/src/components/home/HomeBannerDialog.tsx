import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { SecureImage } from "@/components/SecureImage";
import { pickNativePhoto, shouldUseNativePicker } from "@/lib/nativePhotoPicker";
import { getReadableUploadError, isCancelledSelectionError, isStorageQuotaExceededError } from "@/lib/uploadErrorUtils";
import { useToast } from "@/hooks/use-toast";
import type { HomeBannerSettings } from "./homeBannerPolicy";
import { saveHomeBanner, uploadHomeBanner } from "./homeBannerRepository";

interface Props {
  clubId: string;
  initial: HomeBannerSettings;
  onClose: () => void;
  onSaved: (settings: HomeBannerSettings) => void;
}

export function HomeBannerDialog({ clubId, initial, onClose, onSaved }: Props) {
  const [enabled, setEnabled] = useState(initial.enabled);
  const [imageUrl, setImageUrl] = useState(initial.imageUrl);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const selectFile = (selected: File) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(selected.type)) {
      setError("Choose a JPG, PNG or WebP photo."); return;
    }
    setError(null);
    setFile(selected);
  };

  const choosePhoto = () => {
    if (!shouldUseNativePicker()) { input.current?.click(); return; }
    // The native Camera invocation stays synchronously inside this tap.
    const selection = pickNativePhoto({ quality: 85 });
    setPicking(true);
    selection.then(photo => {
      selectFile(new File([photo.blob], `banner.${photo.extension}`, { type: photo.mimeType }));
      URL.revokeObjectURL(photo.previewUrl);
    }).catch(reason => {
      if (!isCancelledSelectionError(reason)) setError("Couldn't open your photo library. Check photo permissions and try again.");
    }).finally(() => setPicking(false));
  };

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const url = file ? await uploadHomeBanner(clubId, file) : imageUrl;
      const settings = { enabled, imageUrl: url };
      // Retain an acknowledged upload for a metadata-only retry.
      if (file) { setImageUrl(url); setFile(null); }
      await saveHomeBanner(clubId, settings);
      onSaved(settings);
      toast({ title: "Home banner saved" });
      onClose();
    } catch (reason) {
      console.error("[Home banner] Save failed", reason);
      setError(isStorageQuotaExceededError(reason) ? getReadableUploadError(reason) : "Couldn't save the club banner. Check your connection and club admin access, then try again.");
    } finally { setBusy(false); }
  };

  const displayImage = preview ?? imageUrl;
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy && !picking) onClose(); }}>
      <DialogContent className="max-w-md" onInteractOutside={e => { if (busy || picking) e.preventDefault(); }}>
        <DialogHeader><DialogTitle>Club Home banner</DialogTitle></DialogHeader>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="home-banner-enabled">Show banner on Home</Label>
          <Switch id="home-banner-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={busy || picking || !displayImage} />
        </div>
        {displayImage && <div className="relative aspect-[3/1] overflow-hidden rounded-lg bg-muted">
          {preview ? <img src={preview} alt="Selected club banner" className="h-full w-full object-cover" /> : <SecureImage src={displayImage} alt="Club banner" className="h-full w-full object-cover" />}
        </div>}
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={choosePhoto} disabled={busy || picking}><ImagePlus className="mr-2 h-4 w-4" />{displayImage ? "Change photo" : "Choose photo"}</Button>
          {displayImage && <Button variant="ghost" size="icon" aria-label="Remove banner photo" title="Remove banner photo" disabled={busy || picking} onClick={() => { setImageUrl(null); setFile(null); setEnabled(false); }}><Trash2 className="h-4 w-4" /></Button>}
        </div>
        {!shouldUseNativePicker() && <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => { const selected = e.target.files?.[0]; if (selected) selectFile(selected); e.target.value = ""; }} />}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy || picking}>Cancel</Button>
          <Button onClick={save} disabled={busy || picking || (enabled && !displayImage)}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}