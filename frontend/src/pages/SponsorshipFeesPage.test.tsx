import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import SponsorshipFeesPage from "./SponsorshipFeesPage";

const role = vi.hoisted(() => vi.fn());
const backend = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useIsAppAdmin", () => ({ useIsAppAdmin: role }));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: backend }));
vi.mock("@/components/sponsor/SponsorshipFees", () => ({
  SponsorshipFees: () => <div>Fee editor</div>,
}));

afterEach(cleanup);
function openPage() {
  render(
    <MemoryRouter initialEntries={["/admin/sponsorship-fees"]}>
      <Routes>
        <Route
          path="/admin/sponsorship-fees"
          element={<SponsorshipFeesPage />}
        />
        <Route path="/admin" element={<div>Admin home</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

it("opens the editor directly and returns to Admin from a deep link", () => {
  role.mockReturnValue({ isAppAdmin: true });
  backend.mockReturnValue("icp");
  openPage();
  expect(screen.getByText("Fee editor")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to Admin" }));
  expect(screen.getByText("Admin home")).toBeTruthy();
});

it.each([
  ["icp", { isAppAdmin: false }],
  ["icp", { isAppAdmin: true, isLoading: true }],
  ["icp", { isAppAdmin: true, error: new Error("Failed") }],
  ["supabase", { isAppAdmin: true }],
] as const)(
  "keeps the editor unmounted without confirmed ICP admin access on %s",
  (mode, result) => {
    role.mockReturnValue(result);
    backend.mockReturnValue(mode);
    openPage();
    expect(screen.queryByText("Fee editor")).toBeNull();
  },
);
