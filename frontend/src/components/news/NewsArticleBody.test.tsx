import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { attachmentToken, type NewsAttachment } from "@/features/news/newsAttachments";
import NewsArticleBody from "./NewsArticleBody";
import { NewsImageButton } from "./NewsAttachments";

vi.mock("@/hooks/useIcpMediaAvailability", () => ({
  useIcpMediaAvailability: () => (source?: string) => source?.endsWith("/gone.jpg") ? "missing" : "available",
}));
const present = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/safeOpenFile", () => ({
  presentFileAction: present,
  guessMimeFromName: (name: string) => name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream",
}));
vi.mock("./NewsPdfPreview", () => ({
  default: ({ url, name, onClose }: { url: string; name: string; onClose: () => void }) => (
    <div role="dialog" aria-label={name} data-pdf-url={url}>
      <button type="button" onClick={onClose}>Close PDF</button>
    </div>
  ),
}));
vi.mock("@/components/SecureImage", () => ({
  SecureImage: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));
vi.mock("@/components/chat/FullscreenImageViewer", () => ({
  FullscreenImageViewer: ({ src, onClose }: { src: string; onClose: () => void }) => (
    <div role="dialog" aria-label="Image viewer">
      <img src={src} alt="Full image" />
      <button type="button" onClick={onClose}>Close viewer</button>
    </div>
  ),
}));

describe("Club News attachment opening", () => {
  it("omits the image and its viewer action after confirmed removal", () => {
    const removed: NewsAttachment = { kind: "image", name: "Old photo", url: "https://example.test/gone.jpg", anchor: "old-photo" };
    render(<NewsArticleBody content={`Match update\n\n${attachmentToken("old-photo")}`} attachments={[removed]} />);
    expect(screen.getByText("Match update")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View Old photo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("opens inline and gallery images in the in-app image viewer", () => {
    const embedded: NewsAttachment = { kind: "image", name: "Embedded.jpg", url: "https://example.test/photo", anchor: "cover-1" };
    const local: NewsAttachment = { kind: "image", name: "Local.jpg", url: "blob:https://example.test/local" };
    render(<NewsArticleBody content={attachmentToken("cover-1")} attachments={[embedded, local]} />);

    fireEvent.click(screen.getByRole("button", { name: "View Embedded.jpg" }));
    expect(screen.getByRole("img", { name: "Full image" })).toHaveAttribute("src", embedded.url);
    fireEvent.click(screen.getByRole("button", { name: "Close viewer" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View Local.jpg" }));
    expect(screen.getByRole("img", { name: "Full image" })).toHaveAttribute("src", local.url);
  });

  it("opens the cover in the same viewer as gallery images", () => {
    render(<NewsImageButton url="https://example.test/cover.jpg" alt="Post cover" className="rounded-lg" />);
    fireEvent.click(screen.getByRole("button", { name: "View Post cover" }));
    expect(screen.getByRole("img", { name: "Full image" })).toHaveAttribute("src", "https://example.test/cover.jpg");
  });

  it("previews published and uploading PDFs inside Ignite", () => {
    present.mockClear();
    const embedded: NewsAttachment = { kind: "file", name: "Club rules.pdf", url: "https://example.test/file", mimeType: "application/pdf", anchor: "file-1" };
    const local: NewsAttachment = { kind: "file", name: "Itinerary.PDF", url: "blob:https://example.test/file" };
    render(<NewsArticleBody content={attachmentToken("file-1")} attachments={[embedded, local]} />);

    fireEvent.click(screen.getByRole("button", { name: "Open Club rules.pdf" }));
    expect(screen.getByRole("dialog", { name: "Club rules.pdf" })).toHaveAttribute("data-pdf-url", embedded.url);
    fireEvent.click(screen.getByRole("button", { name: "Close PDF" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Itinerary.PDF" }));
    expect(screen.getByRole("dialog", { name: "Itinerary.PDF" })).toHaveAttribute("data-pdf-url", local.url);
    expect(present).not.toHaveBeenCalled();
  });

  it("uses the document opener for other file formats", () => {
    present.mockClear();
    const document: NewsAttachment = { kind: "file", name: "Sign-up.docx", url: "https://example.test/word" };
    render(<NewsArticleBody content="" attachments={[document]} />);
    fireEvent.click(screen.getByRole("button", { name: "Open Sign-up.docx" }));
    expect(present).toHaveBeenCalledWith("open", document.url, { fileName: document.name, mimeType: undefined });
  });
});
