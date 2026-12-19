import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bytes: vi.fn(), upload: vi.fn(), begin: vi.fn(), acknowledge: vi.fn(), register: vi.fn(), access: vi.fn(), icp: true,
}));
vi.mock("@/live/domains", () => ({ connectLiveCompetitionDomain: async () => ({ actor: { get_vault_access: mocks.access } }) }));
vi.mock("@/live/featureRouter", () => ({
  withFeatureBackend: (_feature: string, providers: any) => mocks.icp
    ? providers.icp({ identity: { getPrincipal: () => "caller" }, target: "icp" })
    : providers.supabase(),
}));
vi.mock("@/live/mediaUpload", () => ({ tryUploadMediaToBlobStore: mocks.upload }));
vi.mock("@/live/features/vault", () => ({
  beginLiveVaultUpload: mocks.begin,
  acknowledgeLiveVaultUpload: mocks.acknowledge,
  registerLiveVaultFile: mocks.register,
}));

import { uploadIcpChatDocument, uploadIcpCompetitionChatDocument } from "./chatDocumentUpload";

const file = { name: "Training plan.PDF", type: "application/pdf", size: 1234 } as File;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.icp = true;
  mocks.upload.mockImplementation(async ({ storagePath, beforeUpload }) => {
    const blobRef = { canister: "blob-store", path: storagePath, content_hash: "hash" };
    await beforeUpload(blobRef);
    mocks.bytes();
    return { url: `https://${blobRef.canister}.raw.icp0.io/${storagePath}`, blobRef };
  });
  mocks.access.mockResolvedValue({ Ok: { club_id: "host-club", is_member: true, can_manage: true } });
});

function expectRegisteredBeforeShare(token: string) {
  const id = token.slice("[vault:".length, -1);
  expect(token).toMatch(/^\[vault:[a-f0-9-]{36}\]$/);
  const [context, intent] = mocks.begin.mock.calls[0];
  expect(intent).toMatchObject({ id, size: 1234n, uploaded_by: "caller", is_external_link: false });
  expect(intent.file_url).toBe(`https://${intent.blob_ref[0].canister}.raw.icp0.io/${intent.blob_ref[0].path}`);
  expect(mocks.acknowledge).toHaveBeenCalledWith(context, id);
  expect(mocks.register).toHaveBeenCalledWith(context, id, "", intent.club, intent.team[0] ?? null,
    file.name, intent.file_url, file.size, file.type, false, intent.blob_ref[0], null, intent.competition_id[0] ?? null);
  const order = [mocks.begin, mocks.bytes, mocks.acknowledge, mocks.register].map(mock => mock.mock.invocationCallOrder[0]);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  return intent;
}

describe("ICP device chat files", () => {
  it("journals a team file under the private Vault path before writing bytes", async () => {
    const token = await uploadIcpChatDocument(file, "giddy-goat", "team-1");
    const [upload] = mocks.upload.mock.calls[0];
    expect(upload).toMatchObject({ file, mime: "application/pdf", lock: "own" });
    expect(upload.storagePath).toMatch(/^clubs\/giddy-goat\/vault\/teams\/team-1\/chat\/files\/[a-f0-9-]+\.pdf$/);
    expect(expectRegisteredBeforeShare(token)).toMatchObject({ club: "giddy-goat", team: ["team-1"], competition_id: [] });
  });

  it("uses the authorised competition host and grants competition access only", async () => {
    const token = await uploadIcpCompetitionChatDocument(file, "competition-1");
    expect(mocks.access).toHaveBeenCalledWith("competition-1", "caller");
    expect(mocks.upload.mock.calls[0][0]).toMatchObject({ competitionId: "competition-1", lock: "own", file });
    expect(mocks.upload.mock.calls[0][0].storagePath).toMatch(/^clubs\/host-club\/vault\/competitions\/competition-1\/chat\/files\//);
    expect(expectRegisteredBeforeShare(token)).toMatchObject({ club: "host-club", team: [], competition_id: ["competition-1"] });
  });

  it.each([
    { club_id: "host-club", is_member: false, can_manage: true },
    { club_id: "host-club", is_member: true, can_manage: false },
    { club_id: "", is_member: true, can_manage: true },
  ])("refuses competition uploads without access: %j", async access => {
    mocks.access.mockResolvedValue({ Ok: access });
    await expect(uploadIcpCompetitionChatDocument(file, "competition-1")).rejects.toThrow("Only competition organisers");
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("stops before uploading bytes if the Vault refuses the upload intent", async () => {
    mocks.begin.mockRejectedValue(new Error("Scoped staff required"));
    await expect(uploadIcpChatDocument(file, "giddy-goat", "team-1")).rejects.toThrow("Scoped staff required");
    expect(mocks.bytes).not.toHaveBeenCalled();
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("does not register a file when encrypted storage is unavailable", async () => {
    mocks.upload.mockResolvedValue(null);
    await expect(uploadIcpChatDocument(file, "giddy-goat")).rejects.toThrow("Vault uploads are not available");
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("does not register a file or return a token if acknowledgement fails", async () => {
    mocks.acknowledge.mockRejectedValue(new Error("Upload bytes unavailable"));
    await expect(uploadIcpChatDocument(file, "giddy-goat")).rejects.toThrow("Upload bytes unavailable");
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("surfaces registration failures instead of returning an attachment token", async () => {
    mocks.register.mockRejectedValue(new Error("Access removed"));
    await expect(uploadIcpCompetitionChatDocument(file, "competition-1")).rejects.toThrow("Access removed");
  });

  it("does not divert an ICP file to Supabase if Vault routing is unavailable", async () => {
    mocks.icp = false;
    await expect(uploadIcpChatDocument(file, "giddy-goat")).rejects.toThrow("connect to ICP");
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("uses the club Vault root and a binary MIME fallback for untyped files", async () => {
    await uploadIcpChatDocument({ ...file, type: "", name: "notes.txt" } as File, "giddy-goat");
    expect(mocks.upload.mock.calls[0][0]).toMatchObject({ mime: "application/octet-stream" });
    expect(mocks.upload.mock.calls[0][0].storagePath).toMatch(/^clubs\/giddy-goat\/vault\/chat\/files\//);
    expect(mocks.begin.mock.calls[0][1]).toMatchObject({ name: "notes.txt", team: [], competition_id: [] });
  });
});
