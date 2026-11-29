import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDL } from "@icp-sdk/core/candid";
import { Principal } from "@icp-sdk/core/principal";
import { idlFactory } from "../lab/bindings/identity_access/declarations/identity_access.did.js";
import type { AdminAccountPage } from "../lab/bindings/identity_access/declarations/identity_access.did.js";
const m = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("./icpAgent", () => ({ createLiveActor: async () => ({ actor: { list_admin_accounts: m.list } }) }));
vi.mock("./identityAccess", () => ({ connectLiveIdentityAccessClientWithIdentity: vi.fn() }));
import { readAdminDirectoryPage, readAdminUserDirectory } from "./adminUserDirectory";
import type { FeatureBackendContext } from "./featureRouter";
const ctx = {} as FeatureBackendContext;
const status = IDL.Variant({ Active: IDL.Null, Suspended: IDL.Null });
const profile = IDL.Record({ account_id: IDL.Text, display_name: IDL.Text, avatar_ref: IDL.Opt(IDL.Text), updated_at_ns: IDL.Nat64, theme_preference: IDL.Opt(IDL.Text), club_switcher_hint_seen_at: IDL.Opt(IDL.Nat64) });
const role = IDL.Record({ account_id: IDL.Text, role: IDL.Text, site_id: IDL.Opt(IDL.Text), club: IDL.Opt(IDL.Text), team: IDL.Opt(IDL.Text) });
const fields = { account_id: IDL.Text, status, principals: IDL.Vec(IDL.Principal), roles: IDL.Vec(role), profile: IDL.Opt(profile) };
const softDeletion = IDL.Record({ previous_status: status, deleted_by: IDL.Principal, deleted_at_ns: IDL.Nat64 });
const pageType = (deleted: boolean) => IDL.Variant({ Err: IDL.Text, Ok: IDL.Record({ next: IDL.Opt(IDL.Text), items: IDL.Vec(IDL.Record(deleted ? { ...fields, deleted: IDL.Opt(softDeletion) } : fields)) }) });
const principal = Principal.selfAuthenticating(new Uint8Array([1, 2, 3]));
const account = { account_id: "original-account", status: { Active: null }, principals: [principal], roles: [], profile: [{ account_id: "original-account", display_name: "pii-display-name:original-authority-reference", avatar_ref: ["original-encrypted-photo"], updated_at_ns: 11n, theme_preference: [], club_switcher_hint_seen_at: [] }] };
function decode(wire: Uint8Array) {
  const service = idlFactory({ IDL });
  const method = service._fields.find(([name]) => name === "list_admin_accounts")?.[1];
  if (!method) throw Error("Missing generated directory interface");
  return IDL.decode(method.retTypes, wire)[0] as unknown as { Ok: AdminAccountPage };
}
beforeEach(() => vi.clearAllMocks());
describe("admin account directory compatibility and bounded reads", () => {
  it("decodes pre-deletion Candid accounts as current without losing encrypted profile references", () => {
    const result = decode(IDL.encode([pageType(false)], [{ Ok: { items: [account], next: [] } }]));
    expect(result.Ok.items[0].deleted).toEqual([]);
    expect(result.Ok.items[0].account_id).toBe("original-account");
    expect(result.Ok.items[0].profile[0]?.display_name).toBe("pii-display-name:original-authority-reference");
    expect(result.Ok.items[0].profile[0]?.avatar_ref).toEqual(["original-encrypted-photo"]);
  });
  it("decodes deleted metadata and keeps both current and deleted accounts", async () => {
    const marker = { previous_status: { Active: null }, deleted_by: principal, deleted_at_ns: 42n };
    const reply = decode(IDL.encode([pageType(true)], [{ Ok: { items: [{ ...account, deleted: [] }, { ...account, account_id: "deleted-account", status: { Suspended: null }, deleted: [marker] }], next: [] } }]));
    m.list.mockResolvedValue(reply);
    const result = await readAdminUserDirectory(ctx, "", null);
    expect(result.items).toHaveLength(2);
    expect(result.items[1].deleted[0]).toEqual(marker);
    expect(result.items[1].profile).toEqual(result.items[0].profile);
  });
  it("normalizes a legacy absent marker without fabricating a deletion", async () => {
    m.list.mockResolvedValue({ Ok: { items: [account], next: [] } });
    const result = await readAdminUserDirectory(ctx, "", null);
    expect(result.items[0].deleted).toEqual([]);
    expect(result.items[0].account_id).toBe(account.account_id);
  });
  it("settles a stuck full read after 20 seconds without replay or accepting a late result", async () => {
    vi.useFakeTimers();
    try {
      let resolve: ((page: string) => void) | undefined;
      const read = vi.fn(() => new Promise<string>(r => { resolve = r; }));
      const pending = readAdminDirectoryPage(read);
      const rejection = expect(pending).rejects.toMatchObject({ name: "FriendlyQueryError", technicalMessage: "User directory timed out; please try again." });
      await vi.advanceTimersByTimeAsync(20_000); await rejection;
      resolve?.("late account page");
      expect(read).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("retains technical diagnostics on refusal rather than returning an empty directory", async () => {
    const read = vi.fn().mockRejectedValue(Error("Read admin user directory failed: App admin required"));
    await expect(readAdminDirectoryPage(read)).rejects.toMatchObject({ name: "FriendlyQueryError", technicalMessage: "Read admin user directory failed: App admin required" });
    expect(read).toHaveBeenCalledOnce();
  });
});