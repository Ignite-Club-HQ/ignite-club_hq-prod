import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDmSession, invalidateDmConversation, openEncryptedDm } from "./automaticSetup";
import type { EncryptedDmMessage } from "./vetkeysDmTransport";

const wire = vi.hoisted(() => ({ prepare: vi.fn(), send: vi.fn(), invalidate: vi.fn(), identity: null as Identity | null }));
vi.mock("../internetIdentityAuth", () => ({ getCurrentInternetIdentity: async () => wire.identity }));
vi.mock("./vetkeysDmTransport", () => ({
  VetKeysDmTransport: class {
    prepare = wire.prepare;
    send = wire.send;
    invalidate = wire.invalidate;
  },
  DmAccessError: class extends Error {},
}));
vi.mock("../domains", () => ({
  connectLiveMessagingDomain: async () => ({ canisterId: { toText: () => "messaging" }, actor: {} }),
  connectLivePiiAccessControl: async () => ({ canisterId: { toText: () => "pii" }, actor: {} }),
}));
vi.mock("../featureRouter", () => ({
  withFeatureBackend: (_feature: string, handlers: { icp: (ctx: unknown) => unknown }) => handlers.icp({
    identity: wire.identity ?? { getPrincipal: () => ({ toText: () => "alice" }) },
    target: { provider: "icp", networkKind: "cloud_engine", status: "active", host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net",
      canisterIds: { identity_access: "h5lly-yyaaa-aaac5-aadqq-cai", messaging_domain: "gzgek-byaaa-aaac5-aadwq-cai",
        pii_access_control: "ekzhk-jaaaa-aaac5-aadya-cai" } },
  }),
}));

const receipt: EncryptedDmMessage = { id: "first", body: "Hello", author: "alice", sentAtMs: 200, sequence: 1n, delivery: "confirmed" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("encrypted DM sends across navigation", () => {
  afterEach(() => { clearDmSession(); wire.identity = null; vi.resetAllMocks(); });

  it("reuses the thread and completes an encrypted send after the original view leaves", async () => {
    const preparing = deferred<Uint8Array>();
    const delivering = deferred<EncryptedDmMessage>();
    wire.prepare.mockReturnValue(preparing.promise);
    wire.send.mockReturnValue(delivering.promise);
    const original = await openEncryptedDm("alice", "dm-v2-1");
    const confirmed = vi.fn();
    const pending = original.session.send("first", "Hello", false, confirmed);
    original.close();
    preparing.resolve(new Uint8Array([1]));
    const reopened = await openEncryptedDm("alice", "dm-v2-1");
    expect(reopened.session).toBe(original.session);
    expect(reopened.session.sending).toBe(true);
    delivering.resolve(receipt);
    await expect(pending).resolves.toBe(true);
    expect(wire.send).toHaveBeenCalledOnce();
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(reopened.session.getSnapshot().messages).toEqual([receipt]);
    reopened.close();
    expect(reopened.session.getSnapshot().phase).toBe("closed");
  });

  it("keeps the thread for an equivalent delegation and retires it after actual renewal", async () => {
    const root = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(1));
    const signer = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(2));
    const expiration = new Date(Date.now() + 60_000);
    const chain = await DelegationChain.create(root, signer.getPublicKey(), expiration);
    wire.identity = DelegationIdentity.fromDelegation(signer, chain);
    const principal = wire.identity.getPrincipal().toText();
    const first = await openEncryptedDm(principal, "dm-v2-1");
    wire.identity = DelegationIdentity.fromDelegation(signer, DelegationChain.fromJSON(chain.toJSON()));
    expect((await openEncryptedDm(principal, "dm-v2-1")).session).toBe(first.session);

    const newSigner = Ed25519KeyIdentity.generate(new Uint8Array(32).fill(3));
    const renewed = await DelegationChain.create(root, newSigner.getPublicKey(), expiration);
    wire.identity = DelegationIdentity.fromDelegation(newSigner, renewed);
    const second = await openEncryptedDm(principal, "dm-v2-1");
    expect(second.session).not.toBe(first.session);
    expect(first.session.getSnapshot().phase).toBe("closed");
    second.close();
  });

  it.each(["access change", "account retirement"])("prevents an off-screen send after %s", async (reason) => {
    const preparing = deferred<Uint8Array>();
    wire.prepare.mockReturnValue(preparing.promise);
    const opened = await openEncryptedDm("alice", "dm-v2-1");
    const confirmed = vi.fn();
    const pending = opened.session.send("first", "Hello", false, confirmed);
    opened.close();
    if (reason === "access change") invalidateDmConversation("alice", "dm-v2-1");
    else clearDmSession();
    preparing.resolve(new Uint8Array([1]));
    await expect(pending).resolves.toBe(false);
    expect(confirmed).not.toHaveBeenCalled();
    expect(wire.send).not.toHaveBeenCalled();
    expect(opened.session.getSnapshot().phase).toBe("closed");
  });
});
import type { Identity } from "@icp-sdk/core/agent";
import { DelegationChain, DelegationIdentity, Ed25519KeyIdentity } from "@icp-sdk/core/identity";
