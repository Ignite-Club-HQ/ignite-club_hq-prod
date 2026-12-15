import { beforeEach, describe, expect, it, vi } from "vitest";
import { readHomeBanner, saveHomeBanner, uploadHomeBanner } from "./homeBannerRepository";

const mocks = vi.hoisted(() => ({ route: "supabase", row: null as unknown, dbError: null as unknown, saveResult: { Ok: null } as unknown, upload: vi.fn(), upsert: vi.fn(), read: vi.fn(), save: vi.fn(), allowance: vi.fn(), blob: vi.fn(), context: { target: {}, identity: {} } }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: (_: unknown, paths: { supabase: () => unknown; icp: (ctx: unknown) => unknown }) => mocks.route === "icp" ? paths.icp(mocks.context) : paths.supabase() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.row, error: mocks.dbError }) }) }), upsert: mocks.upsert }),
  storage: { from: () => ({ upload: mocks.upload, getPublicUrl: () => ({ data: { publicUrl: "https://example.test/photo.jpg" } }) }) },
} }));
vi.mock("@/live/domains", () => ({ connectLiveClubDomain: async () => ({ actor: { read_account_get_home_banner: mocks.read, save_home_banner: mocks.save } }) }));
vi.mock("@/features/vault/clubMediaAllowance", () => ({ uploadWithinClubMediaAllowance: mocks.allowance }));
vi.mock("@/lib/imageCompression", () => ({ compressImage: async (file: File) => ({ file }) }));
vi.mock("@/live/mediaUpload", () => ({ tryUploadMediaToBlobStore: mocks.blob }));

describe.each(["supabase", "icp"])("Home banner %s transport", mode => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.route = mode; mocks.row = null; mocks.dbError = null;
    mocks.read.mockResolvedValue({ Ok: { enabled: false, image_url: [] } });
    mocks.save.mockResolvedValue({ Ok: null }); mocks.upsert.mockResolvedValue({ error: null });
    mocks.allowance.mockImplementation(async (_club, _size, work) => work());
    mocks.upload.mockResolvedValue({ error: null }); mocks.blob.mockResolvedValue({ url: "https://example.test/encrypted.jpg" });
  });
  it("reads a missing setting as disabled", async () => {
    expect(await readHomeBanner("club-1")).toEqual({ enabled: false, imageUrl: null });
  });
  it("preserves the photo when disabling the banner", async () => {
    await saveHomeBanner("club-1", { enabled: false, imageUrl: "https://example.test/existing.jpg" });
    if (mode === "icp") expect(mocks.save).toHaveBeenCalledWith("club-1", false, ["https://example.test/existing.jpg"]);
    else expect(mocks.upsert).toHaveBeenCalledWith({ club_id: "club-1", enabled: false, image_url: "https://example.test/existing.jpg" });
  });
  it("refuses enabling without a photo before any write", async () => {
    await expect(saveHomeBanner("club-1", { enabled: true, imageUrl: null })).rejects.toThrow();
    expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("uploads through only the selected backend with the owning club path", async () => {
    const file = new File(["photo"], "banner.jpg", { type: "image/jpeg" });
    const result = await uploadHomeBanner("club-1", file);
    if (mode === "icp") {
      expect(result).toBe("https://example.test/encrypted.jpg");
      expect(mocks.blob).toHaveBeenCalledWith(expect.objectContaining({ context: mocks.context, file, storagePath: expect.stringMatching(/^clubs\/club-1\/home-banners\//) }));
      expect(mocks.upload).not.toHaveBeenCalled(); expect(mocks.allowance).not.toHaveBeenCalled();
    } else {
      expect(result).toBe("https://example.test/photo.jpg");
      expect(mocks.allowance).toHaveBeenCalledWith("club-1", file.size, expect.any(Function), expect.anything(), null, expect.objectContaining({ bucket: "photos", file }));
      expect(mocks.blob).not.toHaveBeenCalled();
    }
  });
  it("propagates a refused save without claiming success", async () => {
    mocks.save.mockResolvedValue({ Err: "Club admin required" });
    mocks.upsert.mockResolvedValue({ error: new Error("permission denied") });
    await expect(saveHomeBanner("club-1", { enabled: false, imageUrl: null })).rejects.toThrow();
  });
});