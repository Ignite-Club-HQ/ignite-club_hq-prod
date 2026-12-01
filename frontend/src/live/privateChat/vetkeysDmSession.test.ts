import { beforeEach, describe, expect, it, vi } from "vitest";
import { Principal } from "@icp-sdk/core/principal";
import { DerivedKeyMaterial } from "@icp-sdk/vetkeys";
import { VetKeysDmSession } from "./vetkeysDmSession";
import type { DmKeyService } from "./vetkeysDmRetrieval";

const retrieval = vi.hoisted(() => ({ verification: vi.fn(), derive: vi.fn() }));
vi.mock("./vetkeysDmRetrieval", () => ({ dmVerificationKey: retrieval.verification, retrieveDmKeyMaterial: retrieval.derive }));

const authority = Principal.fromText("gzgek-byaaa-aaac5-aadwq-cai");
const service = {} as DmKeyService;
const input = new TextEncoder().encode("Private");

describe("SDK message encryption and in-memory key lifetime", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    retrieval.verification.mockResolvedValue({});
    const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "HKDF", false, ["deriveKey", "deriveBits"]);
    retrieval.derive.mockResolvedValue(await DerivedKeyMaterial.fromCryptoKey(key));
  });

  it("reuses one derivation for concurrent local sends and decrypts on a fresh device", async () => {
    const desktop = new VetKeysDmSession(authority, "alice", service);
    const mobile = new VetKeysDmSession(authority, "bob", service);
    const [first, second] = await Promise.all([desktop.encrypt("dm", "id", input), desktop.encrypt("dm", "id2", input)]);
    expect(retrieval.derive).toHaveBeenCalledOnce();
    expect(first).not.toEqual(second);
    expect(Array.from(await mobile.decrypt("dm", "id", "alice", first))).toEqual(Array.from(input));
    expect(retrieval.derive).toHaveBeenCalledTimes(2);
    await expect(mobile.decrypt("dm", "id", "bob", first)).rejects.toThrow();
    await expect(mobile.decrypt("dm", "id2", "alice", first)).rejects.toThrow();
    await expect(mobile.decrypt("other", "id", "alice", first)).rejects.toThrow();
    first[first.length - 1] ^= 1;
    await expect(mobile.decrypt("dm", "id", "alice", first)).rejects.toThrow();
  });

  it("invalidates one conversation and refuses operations after logout", async () => {
    const session = new VetKeysDmSession(authority, "alice", service);
    await session.encrypt("dm", "id", input);
    session.invalidate("dm");
    await session.encrypt("dm", "id", input);
    expect(retrieval.derive).toHaveBeenCalledTimes(2);
    session.close();
    await expect(session.encrypt("dm", "id", input)).rejects.toThrow("session ended");
  });

  it("warms one shared verification key without deriving a conversation key", async () => {
    const session = new VetKeysDmSession(authority, "alice", service);
    session.warmVerificationKey();
    session.warmVerificationKey();
    expect(retrieval.verification).toHaveBeenCalledOnce();
    expect(retrieval.derive).not.toHaveBeenCalled();
    await session.encrypt("dm", "id", input);
    expect(retrieval.verification).toHaveBeenCalledOnce();
    expect(retrieval.derive).toHaveBeenCalledOnce();
  });

  it("discards key results arriving after logout", async () => {
    const ready = retrieval.derive.getMockImplementation();
    let release!: () => void;
    retrieval.derive.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      return ready?.();
    });
    const session = new VetKeysDmSession(authority, "alice", service);
    const operation = session.encrypt("dm", "id", input);
    const refused = expect(operation).rejects.toThrow("session ended");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    session.close();
    release();
    await refused;
  });
});
