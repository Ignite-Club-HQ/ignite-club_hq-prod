import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { attachmentToken, type NewsAttachment } from "@/features/news/newsAttachments";
import NewsArticleBody from "./NewsArticleBody";

const present = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/safeOpenFile", () => ({ presentFileAction: present }));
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

  it("hands published and still-uploading documents to the shared file opener from the tap", () => {
    present.mockClear();
    const embedded: NewsAttachment = { kind: "file", name: "Club rules.pdf", url: "https://example.test/file", mimeType: "application/pdf", anchor: "file-1" };
    const local: NewsAttachment = { kind: "file", name: "Itinerary.pdf", url: "blob:https://example.test/file", mimeType: "application/pdf" };
    render(<NewsArticleBody content={attachmentToken("file-1")} attachments={[embedded, local]} />);

    fireEvent.click(screen.getByRole("button", { name: "Open Club rules.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Itinerary.pdf" }));
    expect(present).toHaveBeenNthCalledWith(1, "open", embedded.url, { fileName: embedded.name, mimeType: embedded.mimeType });
    expect(present).toHaveBeenNthCalledWith(2, "open", local.url, { fileName: local.name, mimeType: local.mimeType });
  });
});
