import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ admin: true, read: vi.fn(), status: vi.fn(), erase: vi.fn(), soft: vi.fn(), restore: vi.fn(), unlock: vi.fn() }));
vi.mock("@/hooks/useIsAppAdmin", () => ({ useIsAppAdmin: () => ({ isAppAdmin: m.admin, isLoading: false }) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "admin-1" } }) }));
vi.mock("@/live/featureRouter", () => ({ withFeatureBackend: (_: string, h: { icp: (ctx: unknown) => unknown }) => h.icp({ identity: "signed-in", target: "mainnet" }) }));
vi.mock("@/live/adminUserDirectory", async importOriginal => ({ ...await importOriginal<typeof import("@/live/adminUserDirectory")>(), readAdminUserDirectory: m.read, updateAdminAccountStatus: m.status }));
vi.mock("@/live/adminAccountDeletion", () => ({ eraseIcpAccountAsAdmin: m.erase }));
vi.mock("@/live/adminUserNames", () => ({ unlockAdminUserNames: m.unlock }));
vi.mock("@/live/adminAccountLifecycle", async importOriginal => ({ ...await importOriginal<typeof import("@/live/adminAccountLifecycle")>(), softDeleteAdminAccount: m.soft, restoreAdminAccount: m.restore }));
vi.mock("@/live/features/insights", () => ({ listLiveAuditLogs: vi.fn() }));
import Page from "./IcpManageUsersPage";
function open() { const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); render(<QueryClientProvider client={client}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>); return client; }
beforeEach(() => { vi.clearAllMocks(); m.admin = true; m.read.mockResolvedValue({ items: [{ account_id: "account-1", principals: [], profile: [{ display_name: "Alex" }], status: { Suspended: null }, roles: [], deleted: [] }], next: [] }); m.status.mockResolvedValue({ status: { Active: null } }); m.soft.mockResolvedValue(undefined); m.restore.mockResolvedValue(undefined); m.erase.mockResolvedValue(undefined); });
function deletedAccount() {
  m.read.mockResolvedValue({ items: [{ account_id: "account-1", principals: [], profile: [{ display_name: "Alex" }], status: { Suspended: null }, roles: [], deleted: [{ deleted_at_ns: 123000000n }] }], next: [] });
}
describe("live ICP admin users", () => {
  it('does not kill a valid cold name unlock at the old thirty-second deadline', async () => {
    vi.useFakeTimers();
    try {
      m.read.mockResolvedValue({ items: [{ account_id: 'account-1', principals: [], profile: [{ display_name: 'pii-display-name:v1:pii:subject' }], status: { Active: null }, roles: [], deleted: [] }], next: [] });
      let release: (names: Map<string, string>) => void = () => {};
      m.unlock.mockImplementation(() => new Promise(resolve => { release = resolve; }));
      const client = open();
      await vi.waitFor(() => expect(m.unlock).toHaveBeenCalledOnce());
      const signal = m.unlock.mock.calls[0][3].signal as AbortSignal;
      await vi.advanceTimersByTimeAsync(35_000);
      expect(signal.aborted).toBe(false);
      expect(client.getQueryState(['icp-admin-user-names', 'admin-1', 'account-1'])?.status).toBe('pending');
      release(new Map([['account-1', 'Saved name']]));
      await vi.waitFor(() => expect(client.getQueryState(['icp-admin-user-names', 'admin-1', 'account-1'])?.status).toBe('success'));
      expect(signal.aborted).toBe(true);
      expect(m.unlock).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('retires stalled inner name work at the full bounded deadline without automatic retries', async () => {
    vi.useFakeTimers();
    try {
      m.read.mockResolvedValue({ items: [{ account_id: 'account-1', principals: [], profile: [{ display_name: 'pii-display-name:v1:pii:subject' }], status: { Active: null }, roles: [], deleted: [] }], next: [] });
      m.unlock.mockImplementation(() => new Promise(() => {}));
      const client = open();
      await vi.waitFor(() => expect(m.unlock).toHaveBeenCalledOnce());
      const signal = m.unlock.mock.calls[0][3].signal as AbortSignal;
      await vi.advanceTimersByTimeAsync(160_000);
      await vi.waitFor(() => expect(client.getQueryState(['icp-admin-user-names', 'admin-1', 'account-1'])?.status).toBe('error'));
      expect(signal.aborted).toBe(true);
      expect(m.unlock).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("keeps pre-deletion cached account rows visible and reactivates their exact account", async () => {
    m.read.mockResolvedValue({ items: [{ account_id: "legacy-account", principals: [], profile: [], status: { Suspended: null }, roles: [] }], next: [] });
    const client = open(); await waitFor(() => expect(client.getQueryState(["icp-admin-users", "admin-1"])?.status).toBe("success"));
    fireEvent.click(screen.getByRole("button", { name: "Reactivate" }));
    await waitFor(() => expect(m.status).toHaveBeenCalledWith(expect.anything(), "legacy-account", "Active"));
  });
  it("settles failed directory requests without retry loops or silently successful empty results", async () => {
    m.read.mockRejectedValue(new Error("Candid decoding failed"));
    const client = open();
    await waitFor(() => expect(client.getQueryState(["icp-admin-users", "admin-1"])?.status).toBe("error"));
    expect(m.read).toHaveBeenCalledOnce();
    expect(client.getQueryData(["icp-admin-users", "admin-1"])).toBeUndefined();
  });
  it("finds deleted accounts beyond the first directory page", async () => {
    m.read.mockResolvedValueOnce({ items: [], next: ["page-2"] }).mockResolvedValue({ items: [{ account_id: "deleted-2", principals: [], profile: [], status: { Suspended: null }, roles: [], deleted: [{ deleted_at_ns: 1n }] }], next: [] });
    const client = open(); await waitFor(() => expect(client.getQueryState(["icp-admin-users", "admin-1"])?.status).toBe("success"));
    fireEvent.click(screen.getByRole("button", { name: "Deleted accounts" }));
    await screen.findByRole("button", { name: "Restore" });
    expect(m.read).toHaveBeenCalledWith(expect.anything(), "", "page-2");
  });
  it("does not read the directory for nonadmins", () => { m.admin = false; open(); expect(m.read).not.toHaveBeenCalled(); });
  it("uses stored suspended status and reactivates the exact account", async () => { open(); await screen.findByText("Alex"); expect(screen.getByText("Suspended")).toBeInTheDocument(); fireEvent.click(screen.getByRole("button", { name: "Reactivate" })); await waitFor(() => expect(m.status).toHaveBeenCalledWith(expect.anything(), "account-1", "Active")); });
  it("preserves a failed action and reports the permission refusal", async () => { m.status.mockRejectedValue(new Error("Forbidden")); open(); await screen.findByText("Alex"); fireEvent.click(screen.getByRole("button", { name: "Reactivate" })); await waitFor(() => expect(m.status).toHaveBeenCalledOnce()); expect(m.erase).not.toHaveBeenCalled(); });
  it("uses recoverable deletion by default only after confirmation", async () => {
    open(); await screen.findByText("Alex");
    fireEvent.click(screen.getByRole("button", { name: "Delete account-1" }));
    expect(m.soft).not.toHaveBeenCalled(); expect(m.erase).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete account", exact: true }));
    await waitFor(() => expect(m.soft).toHaveBeenCalledWith(expect.anything(), "account-1"));
    expect(m.erase).not.toHaveBeenCalled(); expect(m.status).not.toHaveBeenCalled();
  });
  it("cancelling confirmation does not delete the account", async () => {
    open(); await screen.findByText("Alex");
    fireEvent.click(screen.getByRole("button", { name: "Delete account-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
    expect(m.soft).not.toHaveBeenCalled(); expect(m.erase).not.toHaveBeenCalled();
  });
  it("restores the selected deleted account without using reactivation or erasure", async () => {
    deletedAccount(); open(); await waitFor(() => expect(m.read).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Deleted accounts" }));
    await screen.findByText("Alex"); fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(m.restore).toHaveBeenCalledWith(expect.anything(), "account-1"));
    expect(m.status).not.toHaveBeenCalled(); expect(m.erase).not.toHaveBeenCalled();
  });
  it("requires exact typed confirmation for separate permanent deletion", async () => {
    deletedAccount(); open(); await waitFor(() => expect(m.read).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Deleted accounts" })); await screen.findByText("Alex");
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently", exact: true }));
    const confirm = screen.getByRole("alertdialog");
    const action = within(confirm).getByRole("button", { name: "Delete permanently", exact: true });
    expect(action).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Type DELETE to confirm" }), { target: { value: "delete" } });
    expect(action).toBeDisabled(); expect(m.erase).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "Type DELETE to confirm" }), { target: { value: "DELETE" } });
    expect(action).toBeEnabled(); fireEvent.click(action);
    await waitFor(() => expect(m.erase).toHaveBeenCalledWith("signed-in", "mainnet", "account-1"));
    expect(m.soft).not.toHaveBeenCalled(); expect(m.restore).not.toHaveBeenCalled();
  });
});