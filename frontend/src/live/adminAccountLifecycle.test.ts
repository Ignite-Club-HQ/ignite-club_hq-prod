import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ soft: vi.fn(), restore: vi.fn(), dispose: vi.fn() }));
vi.mock("./identityAccess", () => ({ connectLiveIdentityAccessClientWithIdentity: async () => ({ client: { softDeleteAccount: m.soft, restoreDeletedAccount: m.restore, dispose: m.dispose } }) }));
import { adminAccountActionError, adminAccountState, restoreAdminAccount, softDeleteAdminAccount } from "./adminAccountLifecycle";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx = { target: {}, identity: {} } as any;
beforeEach(() => vi.clearAllMocks());
describe("admin account lifecycle", () => {
  it("shows soft-deleted accounts as deleted even though they are held suspended", () => {
    expect(adminAccountState({ status: { Suspended: null }, deleted: [{}] })).toBe("deleted");
    expect(adminAccountState({ status: { Suspended: null }, deleted: [] })).toBe("suspended");
    expect(adminAccountState({ status: { Active: null } })).toBe("active");
  });
  it("soft delete and restore call the identity service and always release the connection", async () => {
    m.soft.mockRejectedValueOnce(new Error("Governor account cannot be deleted"));
    await expect(softDeleteAdminAccount(ctx, "a")).rejects.toThrow("Governor");
    await restoreAdminAccount(ctx, "a");
    expect(m.soft).toHaveBeenCalledWith("a"); expect(m.restore).toHaveBeenCalledWith("a");
    expect(m.dispose).toHaveBeenCalledTimes(2);
  });
  it("maps refusals to plain English without leaking raw text", () => {
    expect(adminAccountActionError(new Error("Infrastructure service account cannot be deleted"))).toMatch(/system account/);
    expect(adminAccountActionError(new Error("Soft delete the account before permanent deletion"))).toMatch(/Delete the account first/);
    expect(adminAccountActionError(new Error("Deletion registry not pinned"))).toMatch(/isn't switched on/);
    expect(adminAccountActionError(new Error("Account is deleted; restore it instead"))).toMatch(/Use Restore/);
    expect(adminAccountActionError(new Error("weird internal xyz"))).not.toMatch(/xyz/);
  });
});
