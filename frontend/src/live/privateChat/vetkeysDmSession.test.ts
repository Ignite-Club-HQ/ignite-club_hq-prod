import { beforeEach, describe, expect, it, vi } from "vitest";
import { Principal } from "@icp-sdk/core/principal";
import { DerivedKeyMaterial } from "@icp-sdk/vetkeys";
import { VetKeysDmSession } from "./vetkeysDmSession";
import { EncryptedScreenSession } from "./screenSession";
import { VetKeysDmTransport, type VetKeysMessagingService } from "./vetkeysDmTransport";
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

  it("authorizes preview reads even with a cached conversation key and never derives for previews", async () => {
    const account = authority.toText();
    const keys = new VetKeysDmSession(authority, account, service);
    const sender = new VetKeysDmSession(authority, account, service);
    const ciphertext = await sender.encrypt("dm", "first", input);
    const read = vi.fn<VetKeysMessagingService["read_dm_vetkeys_message"]>().mockResolvedValue({ Ok: [{
      envelope: { version: 1n, message_id: "first", ciphertext }, sequence: 1n, sender: authority, created_at_ms: 200n,
    }] });
    const unexpected = async (): Promise<never> => { throw new Error("Unexpected DM request"); };
    const transport = new VetKeysDmTransport({
      read_dm_vetkeys_message: read, read_dm_vetkeys: unexpected, send_dm_vetkeys: unexpected,
      read_dm_vetkeys_reactions: unexpected, set_dm_vetkeys_reaction: unexpected,
    }, keys, "dm");

    retrieval.derive.mockClear();
    await expect(transport.findPreview("first")).resolves.toBeUndefined();
    expect(retrieval.derive).not.toHaveBeenCalled();
    await expect(transport.find("first")).resolves.toMatchObject({ body: "Private" });
    expect(retrieval.derive).toHaveBeenCalledOnce();
    await expect(transport.findPreview("first")).resolves.toMatchObject({ body: "Private" });

    read.mockResolvedValueOnce({ Err: "Access denied" });
    await expect(transport.findPreview("first")).rejects.toThrow("request rejected");
    transport.invalidate();
    await expect(transport.findPreview("first")).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(5);
    expect(retrieval.derive).toHaveBeenCalledOnce();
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

  it.each(["stays open", "signs out"])("shows a verified first page before reactions when the user %s", async action => {
    const keys = new VetKeysDmSession(authority, "alice", service);
    let releaseReaction!: (value: Uint8Array) => void;
    const reaction = new Promise<Uint8Array>(done => { releaseReaction = done; });
    vi.spyOn(keys, "decrypt").mockImplementation(async (_conversation, id) => id === "first" ? input : reaction);
    const read = vi.fn<VetKeysMessagingService["read_dm_vetkeys"]>().mockResolvedValue({ Ok: {
      records: [{ envelope: { version: 1n, message_id: "first", ciphertext: new Uint8Array([1]) },
        sequence: 1n, sender: authority, created_at_ms: 200n }],
      next_sequence: [],
      reactions: [[{ message_id: "first", sender: authority, revision: 1n, ciphertext: new Uint8Array([2]) }]],
    } });
    const unexpectedCall = async (): Promise<never> => { throw new Error("Opening a DM should only read its message page"); };
    const messaging: VetKeysMessagingService = {
      read_dm_vetkeys: read,
      read_dm_vetkeys_message: unexpectedCall,
      send_dm_vetkeys: unexpectedCall,
      read_dm_vetkeys_reactions: unexpectedCall,
      set_dm_vetkeys_reaction: unexpectedCall,
    };
    const transport = new VetKeysDmTransport(messaging, keys, "dm");
    const thread = new EncryptedScreenSession({ principal: "alice", conversationId: "dm", mailbox: "test" }, transport, vi.fn());
    const opening = thread.refreshOnOpen();
    await vi.waitFor(() => expect(thread.getSnapshot()).toMatchObject({ phase: "ready", messages: [{ body: "Private" }] }));
    expect(thread.getSnapshot().reactions.size).toBe(0);
    if (action === "signs out") thread.close();
    releaseReaction(new TextEncoder().encode(JSON.stringify("👍")));
    await opening;
    if (action === "signs out") {
      expect(thread.getSnapshot()).toMatchObject({ phase: "closed", messages: [] });
      expect(thread.getSnapshot().reactions.size).toBe(0);
    } else {
      expect(thread.getSnapshot().reactions.get("first")).toMatchObject([{ emoji: "👍" }]);
    }
    expect(read).toHaveBeenCalledOnce();
    thread.close();
    keys.close();
  });
});
