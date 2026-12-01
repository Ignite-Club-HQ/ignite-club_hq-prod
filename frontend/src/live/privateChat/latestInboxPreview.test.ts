import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureBackendContext } from "../featureRouter";
import { encryptedInboxPreviewState, latestEncryptedInboxPreview } from "./latestInboxPreview";
import { encryptedDmMailbox } from "./encryptedPreviewMemory";

const f = vi.hoisted(() => ({ read: vi.fn(), remember: vi.fn(), latest: vi.fn() }));
vi.mock("./encryptedPreviewMemory", async original => ({ ...await original<typeof import("./encryptedPreviewMemory")>(),
  readEncryptedPreview: f.read, rememberEncryptedPreview: f.remember }));
vi.mock("./automaticSetup", () => ({ readEncryptedDmPreview: f.latest }));

const ctx: FeatureBackendContext = {
  identity: {} as FeatureBackendContext["identity"],
  target: { alias: "test", provider: "icp", networkKind: "cloud_engine", deploymentClass: "cloud_engine",
    host: "https://example.invalid", canisterIds: { messaging_domain: "messaging" } },
};
const preview = { text: "Latest", authorId: "bob", sentAtMs: 1000, count: 2 };

describe("encrypted inbox preview", () => {
  beforeEach(() => vi.resetAllMocks());

  it("reuses an up-to-date, authorized in-memory preview", async () => {
    f.read.mockReturnValue(preview);
    await expect(latestEncryptedInboxPreview(ctx, "alice", "dm", 1000, 2)).resolves.toEqual(preview);
    expect(f.latest).not.toHaveBeenCalled();
  });

  it("coalesces concurrent requests and remembers only authenticated ciphertext decoded by the transport", async () => {
    f.latest.mockResolvedValue({ body: "Latest", author: "bob", sentAtMs: 1000 });
    const result = await Promise.all([
      latestEncryptedInboxPreview(ctx, "alice", "dm", 1000, 2),
      latestEncryptedInboxPreview(ctx, "alice", "dm", 1000, 2),
    ]);
    expect(f.latest).toHaveBeenCalledOnce();
    expect(result).toEqual([preview, preview]);
    expect(f.remember).toHaveBeenCalledWith(encryptedDmMailbox(ctx.target, "alice"), "dm", preview);
  });

  it("keeps activity and confirmed preview timestamps distinct", () => {
    expect(encryptedInboxPreviewState(preview, 2000, 3)).toMatchObject({
      text: "Latest", created_at: new Date(1000).toISOString(), encrypted_preview_loading: true,
    });
  });

  it("refreshes an older preview when newer activity has the same count", async () => {
    f.read.mockReturnValue(preview);
    f.latest.mockResolvedValue({ body: "New text", author: "alice", sentAtMs: 2000 });
    await expect(latestEncryptedInboxPreview(ctx, "alice", "dm", 2000, 2)).resolves.toMatchObject({ text: "New text" });
    expect(f.latest).toHaveBeenCalledOnce();
  });
});
