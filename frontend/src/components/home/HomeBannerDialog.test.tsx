import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HomeBannerDialog } from "./HomeBannerDialog";

const mocks = vi.hoisted(() => ({ save: vi.fn(), upload: vi.fn(), pick: vi.fn(), native: vi.fn(() => false), toast: vi.fn() }));
vi.mock("./homeBannerRepository", () => ({ saveHomeBanner: mocks.save, uploadHomeBanner: mocks.upload }));
vi.mock("@/lib/nativePhotoPicker", () => ({ shouldUseNativePicker: mocks.native, pickNativePhoto: mocks.pick }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/SecureImage", () => ({ SecureImage: () => null }));

describe("Home banner save flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.native.mockReturnValue(false);
    mocks.save.mockResolvedValue(undefined);
    mocks.upload.mockResolvedValue("https://example.test/new.jpg");
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
  });
  const open = (enabled = false, imageUrl: string | null = null) => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const result = render(<HomeBannerDialog clubId="club-1" initial={{ enabled, imageUrl }} onSaved={onSaved} onClose={onClose} />);
    return { ...result, onSaved, onClose };
  };
  it("uploads a selected photo, then saves it enabled for the exact club", async () => {
    const { container, onSaved, onClose } = open();
    const file = new File(["photo"], "club.jpg", { type: "image/jpeg" });
    const input = document.querySelector('input[type="file"]');
    if (!input) throw new Error("Missing photo input");
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ enabled: true, imageUrl: "https://example.test/new.jpg" }));
    expect(mocks.upload).toHaveBeenCalledWith("club-1", file);
    expect(mocks.save).toHaveBeenCalledWith("club-1", { enabled: true, imageUrl: "https://example.test/new.jpg" });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("disables the banner without discarding the saved photo", async () => {
    open(true, "https://example.test/existing.jpg");
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith("club-1", { enabled: false, imageUrl: "https://example.test/existing.jpg" }));
    expect(mocks.upload).not.toHaveBeenCalled();
  });
  it("clears the photo reference and disables the banner on removal", async () => {
    open(true, "https://example.test/existing.jpg");
    fireEvent.click(screen.getByRole("button", { name: "Remove banner photo" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith("club-1", { enabled: false, imageUrl: null }));
  });
  it("keeps the dialog open and never saves metadata when storage is full", async () => {
    mocks.upload.mockRejectedValue(new Error("storage quota exceeded"));
    const { container, onClose } = open();
    const input = document.querySelector('input[type="file"]');
    if (!input) throw new Error("Missing photo input");
    fireEvent.change(input, { target: { files: [new File(["photo"], "club.jpg", { type: "image/jpeg" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledOnce());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("opens the native photo picker directly from the tap", () => {
    mocks.native.mockReturnValue(true);
    mocks.pick.mockReturnValue(new Promise(() => {}));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Choose photo" }));
    expect(mocks.pick).toHaveBeenCalledOnce();
  });
});