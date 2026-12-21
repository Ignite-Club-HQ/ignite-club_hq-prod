import { useState } from "react";
import { ExternalLink, FileText } from "lucide-react";
import { formatFileSize, type NewsAttachment } from "@/features/news/newsAttachments";
import { useIcpMediaAvailability } from "@/hooks/useIcpMediaAvailability";
import { SecureImage } from "@/components/SecureImage";
import { FullscreenImageViewer } from "@/components/chat/FullscreenImageViewer";
import { guessMimeFromName, presentFileAction } from "@/lib/safeOpenFile";
import NewsPdfPreview from "./NewsPdfPreview";

export function NewsImageButton({ url, alt, className }: { url: string; alt: string; className: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const availability = useIcpMediaAvailability([url])(url);
  if (availability !== "available") return null;
  return (
    <>
      <button type="button" className="block w-full text-left" aria-label={`View ${alt}`} onClick={() => setIsOpen(true)}>
        <SecureImage src={url} alt={alt} className={className} />
      </button>
      {isOpen && <FullscreenImageViewer src={url} alt={alt} onClose={() => setIsOpen(false)} />}
    </>
  );
}

export function NewsAttachmentItem({ attachment }: { attachment: NewsAttachment }) {
  const [showPdf, setShowPdf] = useState(false);
  const { url, name, kind, mimeType, size } = attachment;
  const isPdf = mimeType?.split(";")[0].trim().toLowerCase() === "application/pdf" || guessMimeFromName(name) === "application/pdf";

  if (kind === "image") return <NewsImageButton url={url} alt={name} className="w-full rounded-lg border object-cover" />;

  const sizeLabel = formatFileSize(size);
  return (
    <>
      <button
        type="button"
        aria-label={`Open ${name}`}
        className="flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-muted/40"
        onClick={() => {
          if (isPdf) setShowPdf(true);
          else void presentFileAction("open", url, { fileName: name, mimeType: mimeType ?? undefined });
        }}
      >
        <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{name}</span>
          {sizeLabel && <span className="block text-xs text-muted-foreground">{sizeLabel}</span>}
        </span>
        <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
      {showPdf && <NewsPdfPreview key={url} url={url} name={name} onClose={() => setShowPdf(false)} />}
    </>
  );
}

/** Gallery and file list for attachments placed after the article body. */
export default function NewsAttachments({ attachments }: { attachments: NewsAttachment[] }) {
  const candidateImages = attachments.filter(a => a.kind === "image");
  const availability = useIcpMediaAvailability(candidateImages.map(image => image.url));
  const images = candidateImages.filter(image => availability(image.url) === "available");
  const files = attachments.filter(a => a.kind === "file");
  if (!images.length && !files.length) return null;

  return (
    <div className="space-y-3">
      {images.length > 0 && (
        <div className={images.length === 1 ? "" : "grid grid-cols-2 gap-2"}>
          {images.map(img => <NewsAttachmentItem key={img.url} attachment={img} />)}
        </div>
      )}
      {files.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Attachments</p>
          {files.map(file => <NewsAttachmentItem key={file.url} attachment={file} />)}
        </div>
      )}
    </div>
  );
}
