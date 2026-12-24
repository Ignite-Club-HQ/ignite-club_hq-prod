import { webcrypto } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { FeatureBackendContext } from "@/live/featureRouter";

const fake = vi.hoisted(() => ({ values: new Map<string, unknown>(), verify: vi.fn(), subscribe: vi.fn(), native: true }));
vi.mock("@/live/wsRealtime", () => ({ subscribeChatPokes: fake.subscribe }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => fake.native, getPlatform: () => "android" },
}));
vi.mock("@aparajita/capacitor-secure-storage", () => ({
  KeychainAccess: { whenPasscodeSetThisDeviceOnly: 4 },
  SecureStorage: {
    get: async (key: string) => fake.values.get(key),
    set: async (key: string, value: unknown) => { fake.values.set(key, value); },
    remove: async (key: string) => { fake.values.delete(key); },
  },
}));
vi.mock("@/live/contentRouting", () => ({
  readContentInScope: async (context: unknown, _feature: unknown, _scope: unknown, run: (ctx: unknown) => unknown) => run(context),
}));
vi.mock("@/live/domains", () => ({
  connectLiveMessagingDomain: async () => ({ actor: { read_account_inbox_snapshot_versions: fake.verify } }),
}));

vi.mock("@/live/internetIdentityAuth", () => ({ getCurrentInternetIdentity: async () => ctx.identity }));
vi.mock("@/live/targetRegistry", () => ({ getActiveIcpTarget: () => ctx.target }));
vi.mock("@/live/strictIcpTransport", () => ({ strictIcpActive: () => true }));

import { retirePrivateProfileSession } from "@/live/privateProfileSession";
import { useNativeInboxRestore } from "./useNativeInboxRestore";
import { authorizeInboxSnapshot, inboxSnapshotOwner, warmNativeInboxRestore } from "./nativeInboxSnapshotAuthority";
import { restoreNativeInbox, saveNativeInbox, type SavedInboxRow } from "./nativeInboxSnapshot";

const scope = "ignite.opencloud-dev.inbox-snapshot.v1";
const row: SavedInboxRow = {
  clubId: "club",
  version: '["m","1","0"]',
  row: {
    id: "team", key: "team-team", type: "team", link: "/messages/team", name: "Personal team",
    unreadCount: 0, isMuted: false, lastActivity: "2026-12-14",
    lastMessage: { text: "Private latest message", author: "A real person", created_at: "2026-12-14" },
  },
};
const snapshot = { rows: [row], completeTypes: ["team"] as ["team"] };
const ctx = {
  identity: { getPrincipal: () => ({ toText: () => "viewer" }) },
  target: { host: "https://test.invalid", canisterIds: { identity_access: "identity", messaging_domain: "messages" } },
} as unknown as FeatureBackendContext;

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubEnv("IGNITE_LIVE_OPENCLOUD_ENV", "opencloud-dev");
  fake.native = true;
  fake.values.clear();
  fake.verify.mockReset();
  localStorage.clear();
});

it("persists encrypted bytes and binds restore to the native account and exact club filter", async () => {
  await saveNativeInbox("viewer", "club", snapshot);
  const saved = localStorage.getItem(scope);
  expect(saved).toBeTruthy();
  expect(saved).not.toContain(row.row.lastMessage!.text);
  expect(saved).not.toContain(row.row.name);
  expect((await restoreNativeInbox("viewer", "club"))?.rows).toEqual([row]);
  expect(await restoreNativeInbox("another-account", "club")).toBeUndefined();
  expect(await restoreNativeInbox("viewer", null)).toBeUndefined();

  fake.native = false;
  expect(await restoreNativeInbox("viewer", "club")).toBeUndefined();
});

it("rejects modified or expired records", async () => {
  const now = vi.spyOn(Date, "now");
  try {
    await saveNativeInbox("viewer", null, snapshot);
    const envelope = localStorage.getItem(scope)!;
    now.mockReturnValue(Date.now() + 180_001);
    expect(await restoreNativeInbox("viewer", null)).toBeUndefined();
    now.mockRestore();
    localStorage.setItem(scope, (envelope[0] === "A" ? "B" : "A") + envelope.slice(1));
    expect(await restoreNativeInbox("viewer", null)).toBeUndefined();
  } finally { now.mockRestore(); }
});

it("retires the device snapshot on sign-out", async () => {
  await saveNativeInbox("viewer", null, snapshot);
  retirePrivateProfileSession();
  expect(localStorage.getItem(scope)).toBeNull();
  expect(await restoreNativeInbox("viewer", null)).toBeUndefined();
  await vi.waitFor(() => expect(fake.values.has(`${scope}.key`)).toBe(false));
});

it("accepts only a current authorized preview, including an exact empty chat", async () => {
  const message = { id: "m", sequence: 1n, edited_at_ms: [] };
  fake.verify.mockResolvedValueOnce({ Ok: [["team", [message]]] });
  expect(await authorizeInboxSnapshot(ctx, [row])).toBe(true);
  expect(fake.verify).toHaveBeenCalledWith([["team", "club", "team"]]);

  fake.verify.mockResolvedValueOnce({ Ok: [["team", [{ ...message, edited_at_ms: [123n] }]]] });
  expect(await authorizeInboxSnapshot(ctx, [row])).toBe(false);
  fake.verify.mockResolvedValueOnce({ Ok: [] });
  expect(await authorizeInboxSnapshot(ctx, [row])).toBe(false);
  fake.verify.mockResolvedValueOnce({ Ok: [["team", []]] });
  expect(await authorizeInboxSnapshot(ctx, [{ ...row, version: null }])).toBe(true);
});

it("warms local data without approving it for display", async () => {
  await saveNativeInbox(inboxSnapshotOwner(ctx), null, snapshot);
  await warmNativeInboxRestore("viewer", null);
  expect(fake.verify).not.toHaveBeenCalled();
  fake.verify.mockResolvedValue({ Ok: [] });
  const restored = await restoreNativeInbox(inboxSnapshotOwner(ctx), null);
  expect(restored?.rows).toEqual([row]);
  expect(await authorizeInboxSnapshot(ctx, restored!.rows)).toBe(false);
  expect(fake.verify).toHaveBeenCalledOnce();
});

it("overlaps two live authorization batches and refuses the snapshot if either changes", async () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({
    ...row, row: { ...row.row, id: `team-${i}` },
  }));
  let finish!: (value: unknown) => void;
  fake.verify.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fake.verify.mockResolvedValueOnce({ Ok: [] });
  const pending = authorizeInboxSnapshot(ctx, rows);
  try {
    await waitFor(() => expect(fake.verify).toHaveBeenCalledTimes(2));
    expect(fake.verify.mock.calls.map(([batch]) => batch.length)).toEqual([20, 1]);
  } finally {
    finish?.({ Ok: rows.slice(0, 20).map(({ row }) => [row.id, [{ id: "m", sequence: 1n, edited_at_ms: [] }]]) });
  }
  expect(await pending).toBe(false);
});

it("withholds the restored inbox until access is verified and retires it when the account changes", async () => {
  await saveNativeInbox(inboxSnapshotOwner(ctx), null, snapshot);
  let finish!: (value: unknown) => void;
  fake.verify.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const empty: SavedInboxRow["row"][] = [];
  const clubs = new Map<string, string>();
  const { result, rerender } = renderHook(({ account }) => useNativeInboxRestore({
    account, filter: null, enabled: true, awaitingFresh: true, authoritative: false, rows: empty, clubByConversation: clubs,
  }), { initialProps: { account: "viewer" } });

  await waitFor(() => expect(fake.verify).toHaveBeenCalledOnce());
  expect(result.current).toBeUndefined();
  await act(async () => finish({ Ok: [["team", [{ id: "m", sequence: 1n, edited_at_ms: [] }]]] }));
  await waitFor(() => expect(result.current?.rows).toEqual([row.row]));
  rerender({ account: "another-viewer" });
  expect(result.current).toBeUndefined();
});


it("reveals complete saved rows together before live sources settle and drops them on access loss", async () => {
  const completeRows = [
    row.row,
    { ...row.row, type: "dm" as const, id: "dm-1", key: "dm-dm-1", name: "Confirmed name", link: "/messages/dm/dm-1" },
    { ...row.row, type: "admin_group" as const, id: "admin-1", key: "admin-group-admin-1", link: "/messages/club-admin/admin-1" },
  ];
  await saveNativeInbox(inboxSnapshotOwner(ctx), null, { rows: [], completeTypes: [], completeRows });
  const { result, rerender } = renderHook(({ filter }) => useNativeInboxRestore({
    account: "viewer", filter, enabled: true, awaitingFresh: true, authoritative: false,
    complete: true, rows: [],
  }), { initialProps: { filter: null as string | null } });
  await waitFor(() => expect(result.current?.rows).toEqual(completeRows));
  expect(fake.verify).not.toHaveBeenCalled();
  expect(localStorage.getItem(scope)).not.toContain("Confirmed name");
  await waitFor(() => expect(fake.subscribe).toHaveBeenCalled());
  act(() => fake.subscribe.mock.lastCall?.[0]({ sequence: 0n, conversation_id: "dm-1" }));
  expect(result.current).toBeUndefined();
  expect(localStorage.getItem(scope)).toBeNull();
  rerender({ filter: "other-club" });
  expect(result.current).toBeUndefined();
});

it("restores the complete All Clubs and selected club inboxes with their real names and previews", async () => {
  const owner = inboxSnapshotOwner(ctx);
  const allRows = [row.row, { ...row.row, id: "other", key: "team-other" }];
  const selectedRows = [row.row];
  const save = (filter: string | null, completeRows: typeof allRows) =>
    saveNativeInbox(owner, filter, { rows: [], completeTypes: [], completeRows });

  await save(null, allRows);
  await save("club", selectedRows);
  const saved = localStorage.getItem(scope)!;
  expect(saved).not.toContain(row.row.name);
  expect(saved).not.toContain(row.row.lastMessage!.text);
  expect(await restoreNativeInbox(owner, "different-club")).toBeUndefined();

  const { result, rerender } = renderHook(({ filter }) => useNativeInboxRestore({
    account: "viewer", filter, enabled: true, awaitingFresh: true, authoritative: false,
    complete: true, rows: [],
  }), { initialProps: { filter: null as string | null } });
  await waitFor(() => expect(result.current?.rows).toEqual(allRows));
  rerender({ filter: "club" });
  expect(result.current).toBeUndefined();
  await waitFor(() => expect(result.current?.rows).toEqual(selectedRows));
  rerender({ filter: null });
  await waitFor(() => expect(result.current?.rows).toEqual(allRows));
});

it("can still read the older encrypted single-inbox record while upgrading the cache", async () => {
  await saveNativeInbox("viewer", "club", snapshot);
  const { entries } = JSON.parse(localStorage.getItem(scope)!);
  localStorage.setItem(scope, entries[0][1]);
  expect((await restoreNativeInbox("viewer", "club"))?.rows).toEqual([row]);
  await saveNativeInbox("viewer", null, snapshot);
  expect((await restoreNativeInbox("viewer", null))?.rows).toEqual([row]);
  expect((await restoreNativeInbox("viewer", "club"))?.rows).toEqual([row]);
});
