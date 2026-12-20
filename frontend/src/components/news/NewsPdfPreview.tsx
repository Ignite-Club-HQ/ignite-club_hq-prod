import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { resolveSignedUrl } from "@/hooks/useSignedPhotoUrl";
import { presentFileAction } from "@/lib/safeOpenFile";

const MAX_CANVAS_PIXELS = 4_000_000;

export default function NewsPdfPreview({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const [pdfDocument, setDocument] = useState<PDFDocumentProxy>();
  const [pageNumber, setPageNumber] = useState(1);
  const [error, setError] = useState("");
  const [rendering, setRendering] = useState(true);
  const [width, setWidth] = useState(0);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [scrollArea, setScrollArea] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let task: PDFDocumentLoadingTask | undefined;
    const load = async () => {
      try {
        const [pdf, resolvedUrl] = await Promise.all([
          import("pdfjs-dist/legacy/build/pdf.mjs"),
          resolveSignedUrl(url),
        ]);
        if (controller.signal.aborted) return;
        const response = await fetch(resolvedUrl, { signal: controller.signal });
        if (!response.ok) throw new Error("Unable to fetch PDF");
        const bytes = await response.arrayBuffer();
        if (controller.signal.aborted) return;
        pdf.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        task = pdf.getDocument({ data: bytes, isEvalSupported: false, enableXfa: false, useWasm: false, useSystemFonts: true });
        const loaded = await task.promise;
        if (!controller.signal.aborted) setDocument(loaded);
      } catch {
        if (!controller.signal.aborted) setError("This PDF couldn’t be previewed. You can open it in another app or download it.");
      }
    };
    void load();
    return () => {
      controller.abort();
      if (task) void task.destroy().catch(() => {});
    };
  }, [url]);

  useEffect(() => {
    const region = scrollArea;
    if (!region) return;
    const measure = () => setWidth(Math.max(0, region.clientWidth - 24));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(region);
    return () => observer.disconnect();
  }, [scrollArea]);

  useEffect(() => {
    const container = surface;
    if (!pdfDocument || !container || !width) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    setRendering(true);
    const draw = async () => {
      try {
        const page = await pdfDocument.getPage(pageNumber);
        if (cancelled) return;
        const natural = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(width / natural.width, 1.5) });
        const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
        const canvas = window.document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(viewport.width * density));
        canvas.height = Math.max(1, Math.floor(viewport.height * density));
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", `Page ${pageNumber} of ${pdfDocument.numPages}`);
        task = page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
        await task.promise;
        if (cancelled) return;
        container.replaceChildren(canvas);
      } catch {
        if (!cancelled) setError("This page couldn’t be displayed. You can open the PDF in another app or download it.");
      } finally {
        if (!cancelled) setRendering(false);
      }
    };
    void draw();
    return () => {
      cancelled = true;
      task?.cancel();
      container.replaceChildren();
    };
  }, [pdfDocument, pageNumber, surface, width]);

  const fileOptions = { fileName: name, mimeType: "application/pdf" };
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="flex h-[min(94dvh,56rem)] w-[calc(100%_-_1rem)] max-w-4xl flex-col gap-0 overflow-hidden p-0">
        <header className="shrink-0 border-b px-4 py-3 pr-12">
          <DialogTitle className="break-words text-base">{name}</DialogTitle>
          <DialogDescription className="sr-only">PDF attachment preview</DialogDescription>
        </header>
        <div ref={setScrollArea} className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/40 p-3">
          {error ? <p role="alert" className="mx-auto max-w-sm py-8 text-center text-sm">{error}</p>
            : rendering && <p role="status" className="py-5 text-center text-sm text-muted-foreground">{pdfDocument ? "Loading page…" : "Opening PDF…"}</p>}
          <div ref={setSurface} className="flex justify-center" />
        </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t px-2 pt-2 pb-[max(.5rem,env(safe-area-inset-bottom,0px))] sm:justify-between">
          {pdfDocument && !error && <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" aria-label="Previous page" disabled={pageNumber <= 1}
              onClick={() => { setPageNumber(pageNumber - 1); scrollArea?.scrollTo({ top: 0 }); }}><ChevronLeft className="size-5" /></Button>
            <span aria-live="polite" className="text-xs tabular-nums">{pageNumber} / {pdfDocument.numPages}</span>
            <Button type="button" variant="ghost" size="icon" aria-label="Next page" disabled={pageNumber >= pdfDocument.numPages}
              onClick={() => { setPageNumber(pageNumber + 1); scrollArea?.scrollTo({ top: 0 }); }}><ChevronRight className="size-5" /></Button>
          </div>}
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => { void presentFileAction("download", url, fileOptions); }}>
              <Download className="mr-1 size-4" /> Download
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => { void presentFileAction("open", url, fileOptions); }}>
              <ExternalLink className="mr-1 size-4" /> Open in another app
            </Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
