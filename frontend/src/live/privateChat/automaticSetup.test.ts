import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDmSession, invalidateDmConversation, openEncryptedDm } from "./automaticSetup";
import type { EncryptedDmMessage } from "./vetkeysDmTransport";

const wire = vi.hoisted(() => ({ prepare: vi.fn(), send: vi.fn(), invalidate: vi.fn() }));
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
    identity: { getPrincipal: () => ({ toText: () => "alice" }) },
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
  afterEach(() => { clearDmSession(); vi.resetAllMocks(); });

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
