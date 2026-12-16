import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_COUNTRY_AVAILABILITY } from "@/lib/countryAvailability";
const m = vi.hoisted(() => ({ admin: true, secure: true, get: vi.fn(), set: vi.fn(), approve: vi.fn(), revoke: vi.fn(), from: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "admin-1" } }) }));
vi.mock("@/hooks/useIsAppAdmin", () => ({ useIsAppAdmin: () => ({ isAppAdmin: m.admin, isLoading: false }) }));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => m.secure ? "icp" : "supabase" }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: m.from } }));
vi.mock("@/live/adminCountryOperations", () => ({
 readAdminCountryAvailability: m.get, saveAdminCountryStatus: m.set,
 readAdminCountryAudit: async () => [], readAdminRegistrationApprovals: async () => [],
 approveAdminClubRegistration: m.approve, revokeAdminClubRegistration: m.revoke,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import Page from "./AdminCountryAvailabilityPage";
function open() { render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>); }
beforeEach(() => {
 HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
 HTMLElement.prototype.scrollIntoView = vi.fn();
 vi.clearAllMocks(); m.admin=true; m.secure=true; m.get.mockResolvedValue({config:BUILT_IN_COUNTRY_AVAILABILITY,mixed:false}); m.set.mockResolvedValue(undefined); m.approve.mockResolvedValue(undefined); });
describe("Country Availability administration", () => {
 it("sends a changed country's status to the backend", async () => { open(); const selector=await screen.findByRole('combobox',{name:'Status for Australia'}); fireEvent.keyDown(selector,{key:'ArrowDown'}); fireEvent.click(await screen.findByRole('option',{name:'Coming soon'})); await waitFor(()=>expect(m.set).toHaveBeenCalledWith('AU','coming_soon')); });
 it("shows Australia open and the counts from current settings", async () => { open(); expect(await screen.findByText(/1 available · 0 pilot only/)).toBeInTheDocument(); expect(screen.getByRole('combobox',{name:'Status for Australia'})).toBeEnabled(); expect(m.from).not.toHaveBeenCalled(); });
 it("never reads or changes country settings as a non-admin", async () => { m.admin=false; open(); expect(await screen.findByText(/Access denied/)).toBeInTheDocument(); expect(m.get).not.toHaveBeenCalled(); expect(m.set).not.toHaveBeenCalled(); });
 it("lets an admin approve a specific account and country", async () => { open(); await screen.findByText(/1 available · 0 pilot only/); fireEvent.change(screen.getByLabelText('Account ID'),{target:{value:'aaaaa-aa'}}); fireEvent.keyDown(screen.getByRole('combobox',{name:'Country'}),{key:'ArrowDown'}); fireEvent.click(await screen.findByRole('option',{name:'New Zealand'})); fireEvent.click(screen.getByRole('button',{name:'Approve registration'})); await waitFor(()=>expect(m.approve).toHaveBeenCalledWith('aaaaa-aa','NZ','')); expect(m.from).not.toHaveBeenCalled(); });
 it("warns when groups disagree", async () => { m.get.mockResolvedValue({config:BUILT_IN_COUNTRY_AVAILABILITY,mixed:true}); open(); expect(await screen.findByText(/don't all hold the same settings/)).toBeInTheDocument(); });
 it("does not offer writes when settings fail to load", async () => { m.get.mockRejectedValue(new Error('offline')); open(); expect(await screen.findByText(/country settings couldn't be loaded/)).toBeInTheDocument(); expect(screen.queryByRole('combobox',{name:'Status for Australia'})).toBeNull(); });
});
