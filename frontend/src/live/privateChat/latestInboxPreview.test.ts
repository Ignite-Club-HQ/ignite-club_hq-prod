import { expect, it } from "vitest";
import { encryptedInboxPreviewMetadata, lastConfirmedEncryptedPreview } from "./latestInboxPreview";

it("uses only confirmed decrypted history for the last loaded preview", () => {
  expect(lastConfirmedEncryptedPreview([
    { body: "Opened reply", sentAtMs: 1000, author: "bob", delivery: "confirmed" },
    { body: "Still sending", sentAtMs: 2000, author: "alice", delivery: "unconfirmed" },
  ])).toEqual({ text: "Opened reply", sentAtMs: 1000, authorId: "bob" });
  expect(lastConfirmedEncryptedPreview([])).toBeUndefined();
});

it("keeps inbox activity metadata free of readable message text", () => {
  expect(encryptedInboxPreviewMetadata(2000, 3)).toEqual({
    text: "", image_url: null, created_at: new Date(2000).toISOString(),
    author_id: null, encrypted_preview_loading: true, encrypted_message_count: 3,
  });
});
