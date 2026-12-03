import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDmSession, invalidateDmConversation, isNativeDmTarget, openEncryptedDm, warmRecentEncryptedDms } from "./automaticSetup";
import { encryptedDmMailbox } from "./encryptedPreviewMemory";
import type { IcpTargetConfig } from "../targetRegistry";
import type { EncryptedDmMessage } from "./vetkeysDmTransport";

const wire = vi.hoisted(() => ({
  prepare: vi.fn(), send: vi.fn(), invalidate: vi.fn(), readPage: vi.fn(), subscribe: vi.fn(), identity: null as Identity | null,
  selectTarget: null as IcpTargetConfig | null, piiConnections: vi.fn(),
  target: { provider: "icp", alias: "fixture", networkKind: "cloud_engine", deploymentClass: "cloud_engine",
    status: "active", host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net",
    canisterIds: { identity_access: "h5lly-yyaaa-aaac5-aadqq-cai", messaging_domain: "gzgek-byaaa-aaac5-aadwq-cai",
      pii_access_control: "ekzhk-jaaaa-aaac5-aadya-cai" } } as const,
}));
vi.mock("../internetIdentityAuth", () => ({ getCurrentInternetIdentity: async () => wire.identity }));
vi.mock("../wsRealtime", () => ({ subscribeChatPokes: wire.subscribe }));
vi.mock("./vetkeysDmTransport", () => ({
  DM_PAGE_SIZE: 32,
  VetKeysDmTransport: class {
    prepare = wire.prepare;
    send = wire.send;
    invalidate = wire.invalidate;
    readPage = wire.readPage;
  },
  DmAccessError: class extends Error {},
}));
vi.mock("../domains", () => ({
  connectLiveMessagingDomain: async (target: IcpTargetConfig) => ({ canisterId: { toText: () => target.canisterIds.messaging_domain }, actor: {} }),
  connectLivePiiAccessControl: async (target: IcpTargetConfig) => {
    wire.piiConnections(target.canisterIds.pii_access_control);
    return { canisterId: { toText: () => target.canisterIds.pii_access_control }, actor: {} };
  },
}));
vi.mock("../featureRouter", () => ({
  withFeatureBackend: (_feature: string, handlers: { icp: (ctx: unknown) => unknown }) => handlers.icp({
    identity: wire.identity ?? { getPrincipal: () => ({ toText: () => "alice" }) },
    target: wire.selectTarget ?? wire.target,
  }),
}));

const receipt: EncryptedDmMessage = { id: "first", body: "Hello", author: "alice", sentAtMs: 200, sequence: 1n, delivery: "confirmed" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("encrypted DM sends across navigation", () => {
  afterEach(() => { clearDmSession(); wire.identity = null; wire.selectTarget = null; vi.resetAllMocks(); });

  it.each([
    ["e4jpf-qqaaa-aaac5-aaegq-cai", "gpwmf-yiaaa-aaac5-aaeia-cai"],
    ["hz5uo-nyaaa-aaac5-aaena-cai", "hm2fd-mqaaa-aaac5-aaeoq-cai"],
  ])("uses only the paired PROD relay for %s", async (messaging_domain, pii_access_control) => {
    const prod = { ...wire.target, canisterIds: { identity_access: "fyeax-jqaaa-aaac5-aaeaq-cai", messaging_domain, pii_access_control } };
    expect(isNativeDmTarget(prod)).toBe(true);
    expect(isNativeDmTarget({ ...prod, canisterIds: { ...prod.canisterIds, pii_access_control: wire.target.canisterIds.pii_access_control } })).toBe(false);
    const misrouted = { ...prod, provider: "supabase" } as unknown as IcpTargetConfig;
    expect(isNativeDmTarget(misrouted)).toBe(false);
    wire.selectTarget = prod;
    const open = await openEncryptedDm("alice", "dm-v2-1");
    expect(wire.piiConnections).toHaveBeenCalledExactlyOnceWith(pii_access_control);
    expect(open.session.scope.mailbox).toBe(encryptedDmMailbox(prod, "alice"));
    open.close();
  });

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

describe("encrypted DM opens from the inbox", () => {
  afterEach(() => { clearDmSession(); vi.resetAllMocks(); vi.useRealTimers(); });

  it("joins the prefetched page on tap and immediately shows its confirmed rows on reopen", async () => {
    const reading = deferred<{ messages: EncryptedDmMessage[]; lastSequence: bigint }>();
    wire.readPage.mockReturnValueOnce(reading.promise);
    const mailbox = encryptedDmMailbox(wire.target, "alice");
    const activity = [{ conversation_id: "dm-v2-1", last_message_at_ms: 200n, message_count: 1n }];
    warmRecentEncryptedDms("alice", mailbox, activity);
    warmRecentEncryptedDms("alice", mailbox, activity);
    await vi.waitFor(() => expect(wire.readPage).toHaveBeenCalledOnce());

    const opened = await openEncryptedDm("alice", "dm-v2-1");
    const initialPage = opened.session.refreshOnOpen();
    expect(wire.readPage).toHaveBeenCalledOnce();
    reading.resolve({ messages: [receipt], lastSequence: 1n });
    await initialPage;
    opened.close();

    const reopened = await openEncryptedDm("alice", "dm-v2-1");
    expect(reopened.session.getSnapshot()).toMatchObject({ phase: "ready", messages: [receipt] });
    const revalidation = deferred<{ messages: EncryptedDmMessage[] }>();
    wire.readPage.mockReturnValueOnce(revalidation.promise);
    const refreshing = reopened.session.refreshOnOpen();
    expect(reopened.session.getSnapshot().messages).toEqual([receipt]);
    revalidation.resolve({ messages: [] });
    await refreshing;
    expect(reopened.session.getSnapshot()).toMatchObject({ phase: "ready", messages: [] });
    expect(wire.readPage.mock.calls).toEqual([[{ latest: null }], [{ latest: null }]]);
    reopened.close();
  });

  it.each(["socket access change", "logout", "expiry"])("retires a retained page on %s", async reason => {
    vi.useFakeTimers();
    wire.readPage.mockResolvedValueOnce({ messages: [receipt], lastSequence: 1n });
    const opened = await openEncryptedDm("alice", "dm-v2-1");
    await opened.session.refreshOnOpen();
    opened.close();
    if (reason === "logout") clearDmSession();
    else if (reason === "expiry") await vi.advanceTimersByTimeAsync(60_000);
    else {
      await vi.dynamicImportSettled();
      wire.subscribe.mock.lastCall?.[0]({ sequence: 0n, conversation_id: "dm-v2-1" });
    }
    expect(opened.session.getSnapshot()).toMatchObject({ phase: "closed", messages: [] });
    const reopened = await openEncryptedDm("alice", "dm-v2-1");
    expect(reopened.session.getSnapshot().messages).toEqual([]);
    reopened.close();
  });
});
import type { Identity } from "@icp-sdk/core/agent";
import { DelegationChain, DelegationIdentity, Ed25519KeyIdentity } from "@icp-sdk/core/identity";
