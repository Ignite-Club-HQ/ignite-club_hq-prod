import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ route: vi.fn(), register: vi.fn(), folders: vi.fn(), create: vi.fn() }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => true }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: mocks.route }));
vi.mock("@/live/features/vault", () => ({
  registerLiveVaultFile: mocks.register, listLiveVaultFolders: mocks.folders, createLiveVaultFolder: mocks.create,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { syncChatAttachmentToVault } from "./chatVaultSync";

const message = { imageUrl: "https://example.org/chat/photo.jpg", userId: "u", clubId: "c", teamId: "t", text: "" };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.route.mockImplementation((_feature, providers) => providers.icp({}));
  mocks.folders.mockResolvedValue([]);
  mocks.create.mockResolvedValue({ id: "f" });
});

it("keeps an ICP image in chat without opening the Vault or uploading another file", async () => {
  await syncChatAttachmentToVault(message);
  expect(mocks.route).not.toHaveBeenCalled();
  expect(mocks.register).not.toHaveBeenCalled();
});

it("still saves a restricted link once without a second attachment", async () => {
  const url = "https://example.org/report.pdf";
  await syncChatAttachmentToVault({ ...message, text: url + " " + url, chatGroupName: "Coaches", chatGroupAllowedRoles: ["coach"] });
  expect(mocks.create).toHaveBeenCalledWith({}, expect.any(String), "c", "t", null, "Coaches", ["coach"]);
  expect(mocks.register).toHaveBeenCalledTimes(1);
  expect(mocks.register).toHaveBeenCalledWith({}, expect.any(String), "f", "c", "t", "report.pdf", url, 0, "link/external", true, null);
});
