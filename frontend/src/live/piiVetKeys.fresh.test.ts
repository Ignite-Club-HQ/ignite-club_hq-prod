import { beforeEach, describe, expect, it, vi } from "vitest";
import { Principal } from "@icp-sdk/core/principal";
import type { FeatureBackendContext } from "./featureRouter";
const mocks = vi.hoisted(() => ({ keys: vi.fn(), scopedKeys:vi.fn(), load: vi.fn(), store: vi.fn(), decrypt: vi.fn(), publicKey: vi.fn(), clearPhotos: vi.fn(), wipeKeys: vi.fn() }));
vi.mock("./domains", () => ({ connectLivePiiAccessControl: async () => ({ canisterId: Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai"), actor: { get_encrypted_pii_vetkeys_batch: mocks.keys, get_private_profile_name_vetkeys_batch:mocks.scopedKeys, pii_vetkey_verification_key: mocks.publicKey } }) }));
vi.mock("./deviceMediaCache", () => ({ loadStoredClubKey: mocks.load, storeClubKey: mocks.store, forgetStoredClubKey: vi.fn(), clearDeviceMediaCaches: vi.fn(), clearDeviceCachedPhotos: mocks.clearPhotos, clearStoredDeviceKeys: mocks.wipeKeys }));
vi.mock("./mediaDecrypt", () => ({ clearIcpPhotoResolutionCache: vi.fn() }));
vi.mock("@icp-sdk/vetkeys", () => ({ DerivedPublicKey: { deserialize: () => "public" }, EncryptedVetKey: { deserialize: () => ({ decryptAndVerify: mocks.decrypt }) }, TransportSecretKey: { random: () => ({ publicKeyBytes: () => new Uint8Array([1]) }) }, VetKey: { deserialize: () => "stored" }, IbeCiphertext: {}, IbeIdentity: {}, IbeSeed: {} }));
import { clearPiiVetKeyCache, fetchPiiVetKeys } from "./piiVetKeys";
// @ts-expect-error -- test fixture intentionally narrower than the generated service type
const ctx = { identity: { getPrincipal: () => Principal.fromText("ryjl3-tyaaa-aaaaa-aaaba-cai") }, target: { host: "https://icp-api.io", canisterIds: { pii_access_control: "rrkah-fqaaa-aaaaa-aaaaq-cai" } } } as FeatureBackendContext;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.load.mockReturnValue(new Uint8Array([1]));
  mocks.publicKey.mockResolvedValue([1]);
  mocks.keys.mockImplementation(async ids => ({ Ok: ids.map(() => [[1]]) }));
  mocks.decrypt.mockReturnValue("fresh-key");
});
describe("fresh private profile keys", () => {
  it("overlaps a cold public verification-key read with the authorised child vetKey relay", async () => {
    // No existing device/public-key cache: simulate first sign-in. The private
    // relay must start without waiting for the PUBLIC verification key.
    clearPiiVetKeyCache();
    localStorage.removeItem("ignite_pii_verification_key:https://icp-api.io|rrkah-fqaaa-aaaaa-aaaaq-cai");
    let releasePublic!: (bytes: number[]) => void;
    mocks.publicKey.mockImplementation(() => new Promise<number[]>(resolve => { releasePublic = resolve; }));
    const pending = fetchPiiVetKeys(ctx, ["cold-child"], "name", { fresh: true });
    await vi.waitFor(() => {
      expect(mocks.publicKey).toHaveBeenCalledTimes(1);
      expect(mocks.keys).toHaveBeenCalledTimes(1);
    });
    // Nothing is decrypted while the verification key is still missing.
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.keys).toHaveBeenCalledWith(["cold-child"], "name", new Uint8Array([1]));
    releasePublic([1]);
    await expect(pending).resolves.toEqual(new Map([["cold-child", "fresh-key"]]));
    expect(mocks.decrypt).toHaveBeenCalledTimes(1);
    expect(mocks.store).not.toHaveBeenCalled(); // fresh key must not persist
  });

  it('forces fresh scoped name keys without loading/storing media keys',async()=>{
    const audience={kind:'guardian_search' as const,authority:Principal.fromText('rrkah-fqaaa-aaaaa-aaaaq-cai'),resource:'child-1',profile_revision:7n};
    mocks.scopedKeys.mockResolvedValue({Ok:[[[1]]]});
    expect(await fetchPiiVetKeys(ctx,['private-subject'],'display_name',{audience})).toEqual(new Map([['private-subject','fresh-key']]));
    expect(mocks.scopedKeys).toHaveBeenCalledWith(['private-subject'],audience,new Uint8Array([1]));
    expect(mocks.keys).not.toHaveBeenCalled();expect(mocks.load).not.toHaveBeenCalled();expect(mocks.store).not.toHaveBeenCalled();
  });
  it('does not permit a guardian name audience to unlock contact email',async()=>{
    await expect(fetchPiiVetKeys(ctx,['private-subject'],'contact_email',{audience:{kind:'guardian_search',authority:Principal.fromText('rrkah-fqaaa-aaaaa-aaaaq-cai'),resource:'child-1',profile_revision:7n}})).rejects.toThrow('another field');
    expect(mocks.scopedKeys).not.toHaveBeenCalled(); expect(mocks.keys).not.toHaveBeenCalled();
  });
  it("ignores retained device keys and never stores newly delivered keys", async () => {
    expect(await fetchPiiVetKeys(ctx, ["fresh-one"], "display_name", { fresh: true })).toEqual(new Map([["fresh-one", "fresh-key"]]));
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.store).not.toHaveBeenCalled();
    mocks.keys.mockResolvedValue({ Ok: [[]] });
    expect(await fetchPiiVetKeys(ctx, ["fresh-one"], "display_name", { fresh: true })).toEqual(new Map());
    expect(mocks.keys).toHaveBeenCalledTimes(2);
  });
  it("deduplicates and enforces the 25-key relay ceiling", async () => {
    const ids = Array.from({ length: 26 }, (_, i) => `subject-${i}`);
    await fetchPiiVetKeys(ctx, [...ids, ids[0]], "display_name", { fresh: true });
    expect(mocks.keys.mock.calls.map(call => call[0].length)).toEqual([25, 1]);
  });
  it("refuses a truncated key reply instead of returning a partial authorized result", async () => {
    mocks.keys.mockResolvedValue({ Ok: [] });
    await expect(fetchPiiVetKeys(ctx, ["truncated"], "display_name", { fresh: true })).rejects.toThrow("length");
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it("checks cancellation after key delivery before decrypting or caching", async () => {
    let active = true;
    mocks.keys.mockImplementation(async () => { active = false; return { Ok: [[[1]]] }; });
    await expect(fetchPiiVetKeys(ctx, ["cancelled"], "display_name", { fresh: true, assertActive: () => { if (!active) throw new Error("retired"); } })).rejects.toThrow("retired");
    expect(mocks.decrypt).not.toHaveBeenCalled();
  });
});

describe("concurrent retained PII key reads", () => {
  const retainedKey = { serialize: () => new Uint8Array([1]) };
  beforeEach(() => { mocks.decrypt.mockReturnValue(retainedKey); });

  it.each(["display_name", "name", "blob"])("makes one paid relay request for two cold reads of the same %s key", async field => {
    clearPiiVetKeyCache();
    mocks.load.mockReturnValue(undefined);
    let deliver!: (result: { Ok: number[][][] }) => void;
    mocks.keys.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
    const requests = [
      fetchPiiVetKeys(ctx, ["same-record"], field),
      fetchPiiVetKeys(ctx, ["same-record"], field),
    ];
    await vi.waitFor(() => expect(mocks.keys).toHaveBeenCalledTimes(1));
    deliver({ Ok: [[[1]]] });
    await expect(Promise.all(requests)).resolves.toEqual([
      new Map([["same-record", retainedKey]]),
      new Map([["same-record", retainedKey]]),
    ]);
    expect(mocks.keys).toHaveBeenCalledTimes(1);
  });

  it("keeps the authorisation check for each reader and allows the remaining reader to finish", async () => {
    clearPiiVetKeyCache();
    mocks.load.mockReturnValue(undefined);
    let retired = false;
    mocks.keys.mockImplementation(async ids => {
      retired = true;
      return { Ok: ids.map(() => [[1]]) };
    });
    const requests = [
      fetchPiiVetKeys(ctx, ["same-record"], "name", { assertActive: () => { if (retired) throw new Error("retired"); } }),
      fetchPiiVetKeys(ctx, ["same-record"], "name"),
    ];
    const [first, second] = await Promise.allSettled(requests);
    expect(first).toEqual({ status: "rejected", reason: new Error("retired") });
    expect(second).toEqual({ status: "fulfilled", value: new Map([["same-record", retainedKey]]) });
    expect(mocks.keys).toHaveBeenCalledTimes(1);
  });

  it("uses distinct relays for fresh requests and different signing identities", async () => {
    clearPiiVetKeyCache();
    mocks.load.mockReturnValue(undefined);
    const secondIdentity = Object.create(ctx.identity) as FeatureBackendContext["identity"];
    await Promise.all([
      fetchPiiVetKeys(ctx, ["same-record"], "name", { fresh: true }),
      fetchPiiVetKeys(ctx, ["same-record"], "name", { fresh: true }),
      fetchPiiVetKeys(ctx, ["same-record"], "name"),
      fetchPiiVetKeys({ ...ctx, identity: secondIdentity }, ["same-record"], "name"),
    ]);
    expect(mocks.keys).toHaveBeenCalledTimes(4);
  });

  it("allows a retry after a failed shared batch", async () => {
    clearPiiVetKeyCache();
    mocks.load.mockReturnValue(undefined);
    mocks.keys.mockRejectedValueOnce(new Error("relay unavailable"));
    const failed = await Promise.allSettled([
      fetchPiiVetKeys(ctx, ["same-record"], "name"),
      fetchPiiVetKeys(ctx, ["same-record"], "name"),
    ]);
    expect(failed.map(result => result.status)).toEqual(["rejected", "rejected"]);
    await expect(fetchPiiVetKeys(ctx, ["same-record"], "name")).resolves.toEqual(new Map([["same-record", retainedKey]]));
    expect(mocks.keys).toHaveBeenCalledTimes(2);
  });
});
