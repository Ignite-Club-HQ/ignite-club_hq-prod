import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn(), register: vi.fn(), grant: vi.fn(), member: vi.fn(), child: vi.fn(), request: vi.fn(), childName: vi.fn(), childGrant: vi.fn() }));
vi.mock("../domains", () => ({ connectLiveClubDomain: async () => ({ actor: { create_family_invite: mocks.create, read_has_club_membership: mocks.member, create_own_child: mocks.child, request_parent_role_with_child: mocks.request } }) }));
vi.mock("./vault", () => ({ registerLivePii: mocks.register, grantLivePiiReadClub: mocks.grant, registerLivePiiText: vi.fn(), registerLiveChildNamePiiOrThrow: mocks.childName, grantLiveClubChildNameRead: mocks.childGrant }));
vi.mock("./batching", () => ({ batched: vi.fn() }));
import { createLiveFamilyInvite, requestLiveParentRoleWithChild } from "./club";
import type { FeatureBackendContext } from "../featureRouter";
const ctx = { identity: { getPrincipal: () => ({ toText: () => "owner" }) }, target: {} } as unknown as FeatureBackendContext;
describe("family invite serialization", () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.register.mockResolvedValue(undefined); mocks.grant.mockResolvedValue(undefined);
    mocks.create.mockResolvedValue({ Ok: { invite: { id: "pinv-one" }, secondary: [], child_ids: ["existing-1", "child-new-1"] } });
  });
  it("keeps every child and sends only opaque references to the club service", async () => {
    await createLiveFamilyInvite(ctx, { requestId: "request-123456789", clubId: "club", teamId: "team", children: [
      { id: "existing-1", existing: true, name: "Existing" },
      { id: "child-new-1", existing: false, name: "Private name", yearOfBirth: "2016", jerseyNumber: "12" },
    ], second: true, email: "" });
    expect(mocks.create).toHaveBeenCalledWith("request-123456789", "club", "team", [
      { id: "existing-1", existing: true }, { id: "child-new-1", existing: false },
    ], true, []);
    expect(mocks.register.mock.calls.map(c => c[2])).toEqual(["name", "year_of_birth", "jersey_number"]);
    expect(mocks.grant).toHaveBeenCalledTimes(3);
  });
  it("does not issue any invitation when encrypted child details cannot be stored", async () => {
    mocks.register.mockRejectedValueOnce(new Error("PII unavailable"));
    await expect(createLiveFamilyInvite(ctx, { requestId: "request-123456789", clubId: "club", teamId: "team", children: [
      { id: "child-new-1", existing: false, name: "Private name" },
    ], second: false, email: "" })).rejects.toThrow("PII unavailable");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
describe("parent role requests with new child names", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.child.mockResolvedValue({ Ok: { id: "child-new-2" } });
    mocks.request.mockResolvedValue({ Ok: { id: "request-one" } });
  });

  it.each([true, false])("chooses the intended name audience for member=%s before writing", async (member) => {
    mocks.member.mockResolvedValue(member);
    await requestLiveParentRoleWithChild(ctx, "club", "team", { name: "Fixture player" });
    expect(mocks.childName).toHaveBeenCalledExactlyOnceWith(
      ctx, "child-new-2", "Fixture player", expect.anything(), member ? "club" : undefined,
    );
    expect(mocks.childGrant).toHaveBeenCalledTimes(member ? 0 : 1);
    if (!member) expect(mocks.childGrant).toHaveBeenCalledWith(ctx, "child-new-2", "club");
    expect(mocks.request).toHaveBeenCalledWith("club", "team", "child-new-2");
  });

  it("never sends an unnamed role request or replays a name write after a lost response", async () => {
    mocks.member.mockResolvedValue(true);
    mocks.childName.mockRejectedValueOnce(new Error("Name write outcome unknown"));
    await expect(requestLiveParentRoleWithChild(ctx, "club", "team", { name: "Fixture player" }))
      .rejects.toThrow("Name write outcome unknown");
    expect(mocks.childName).toHaveBeenCalledOnce();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
