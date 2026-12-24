import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  routed: true, principal: "account-a", clubs: vi.fn(), teams: vi.fn(),
  groups: vi.fn(), dms: vi.fn(), admin: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/live/internetIdentityAuth", () => ({
  getCurrentInternetIdentity: async () => ({ getPrincipal: () => ({ toText: () => mocks.principal }) }),
}));
vi.mock("@/live/strictIcpTransport", () => ({ strictIcpActive: () => mocks.routed }));
vi.mock("@/live/loadBackendRouting", () => ({ isFeatureRoutedToIcp: () => mocks.routed }));
vi.mock("@/live/privateClubNameDisplayMode", () => ({ privateClubNameDisplaysEnabled: () => true }));
vi.mock("@/components/chat/ClubAdminInboxList", () => ({
  clubAdminInboxQueryKey: (account: string, club: string | null) => ["club-admin-inbox", account, club],
  fetchClubAdminConversations: mocks.admin,
}));
vi.mock("./inboxPreviewSources", () => ({
  fetchMemberClubsWithMessages: mocks.clubs, fetchTeamsWithMessages: mocks.teams,
  fetchChatGroupsWithMessages: mocks.groups, fetchDirectMessageConversations: mocks.dms,
}));
import { activateInboxWork, deferInboxWork } from "./inboxDeferredWork";
import { inboxClubAdminQuery, inboxPartialQuery, inboxSourceQueries, prefetchIcpInbox } from "./inboxSourceQueries";
import { retirePrivateProfileSession } from "@/live/privateProfileSession";

beforeEach(() => {
  retirePrivateProfileSession();
  vi.resetAllMocks();
  mocks.routed = true;
  mocks.principal = "account-a";
  for (const read of [mocks.clubs, mocks.teams, mocks.groups, mocks.dms, mocks.admin]) read.mockResolvedValue([]);
});

describe("ICP inbox sign-in prefetch", () => {
  it("shares in-flight and recently completed reads with the Messages page", async () => {
    const client = new QueryClient();
    let finish: (result: { teams: unknown[] }) => void = () => {};
    mocks.teams.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const startup = prefetchIcpInbox(client, "account-a", null);
    await vi.waitFor(() => {
      for (const read of [mocks.clubs, mocks.teams, mocks.groups, mocks.dms, mocks.admin]) {
        expect(read).toHaveBeenCalledOnce();
      }
    });
    const page = inboxSourceQueries(client, "account-a", true);
    const reading = client.fetchQuery(page.teams);
    finish({ teams: [{ id: "team" }] });
    await startup;
    expect(await reading).toEqual({ teams: [{ id: "team" }] });
    await client.fetchQuery(page.groups);
    expect(mocks.teams).toHaveBeenCalledOnce();
    expect(mocks.groups).toHaveBeenCalledOnce();
    expect(mocks.clubs).toHaveBeenCalledOnce();
    expect(mocks.dms).toHaveBeenCalledOnce();
    expect(mocks.admin).toHaveBeenCalledExactlyOnceWith("account-a", null, expect.anything(), expect.any(Function));
    client.clear();
  });

  it("warms club-admin rows only under the selected club and account", async () => {
    const client = new QueryClient();
    await prefetchIcpInbox(client, "account-a", "club-a");
    await client.fetchQuery(inboxClubAdminQuery("account-a", "club-a", true));
    expect(mocks.admin).toHaveBeenCalledOnce();
    expect(mocks.admin).toHaveBeenCalledWith("account-a", "club-a", expect.anything(), expect.any(Function));
    expect(client.getQueryData(inboxClubAdminQuery("account-a", "club-b", true).queryKey)).toBeUndefined();
    expect(client.getQueryData(inboxClubAdminQuery("account-b", "club-a", true).queryKey)).toBeUndefined();
    client.clear();
  });

  it("shares the selected club's prefetch with the page while leaving the All Clubs cache untouched", async () => {
    const client = new QueryClient();
    await prefetchIcpInbox(client, "account-a", "club-a");
    const selected = inboxSourceQueries(client, "account-a", true, undefined, "club-a");
    const all = inboxSourceQueries(client, "account-a", true);
    await Promise.all([client.fetchQuery(selected.teams), client.fetchQuery(selected.clubs), client.fetchQuery(selected.groups)]);
    expect(mocks.teams).toHaveBeenCalledExactlyOnceWith(expect.anything(), "account-a", true, expect.any(Function), "club-a", expect.any(Function));
    expect(mocks.clubs).toHaveBeenCalledExactlyOnceWith(expect.anything(), "account-a", true, expect.any(Function), "club-a", expect.any(Function));
    expect(mocks.groups).toHaveBeenCalledExactlyOnceWith(expect.anything(), "account-a", expect.any(Function), "club-a", expect.any(Function), expect.any(Function));
    expect(client.getQueryData(all.teams.queryKey)).toBeUndefined();
    expect(selected.dms.queryKey).toEqual(["dm-conversations", "account-a", "club-a"]);
    expect(client.getQueryData(all.dms.queryKey)).toBeUndefined();
    expect(mocks.dms).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ clubId: "club-a" }));
    client.clear();
  });

  it("does not start a read for email or a different signed-in account", async () => {
    const client = new QueryClient();
    mocks.routed = false;
    await prefetchIcpInbox(client, "account-a", null);
    mocks.routed = true;
    await expect(prefetchIcpInbox(client, "account-b", null)).rejects.toThrow("account changed");
    expect(mocks.teams).not.toHaveBeenCalled();
    expect(mocks.admin).not.toHaveBeenCalled();
    client.clear();
  });

  it("holds preview unlocks and upkeep until the inbox opens and retires queued work on sign-out", async () => {
    const client = new QueryClient();
    const unlock = vi.fn();
    const upkeep = vi.fn();
    mocks.clubs.mockImplementation(async (_client, _id, _icp, defer) => { defer("club_preview", unlock); return []; });
    mocks.groups.mockImplementation(async (_client, _id, defer) => { defer("group_upkeep", upkeep); return []; });
    await prefetchIcpInbox(client, "account-a", null);
    expect(unlock).not.toHaveBeenCalled();
    expect(upkeep).not.toHaveBeenCalled();
    const leavePreview = activateInboxWork("account-a", null, false);
    expect(unlock).toHaveBeenCalledOnce();
    expect(upkeep).not.toHaveBeenCalled();
    const nextPreview = vi.fn();
    deferInboxWork("account-a", "team_preview", nextPreview);
    expect(nextPreview).toHaveBeenCalledOnce();
    leavePreview();
    const leave = activateInboxWork("account-a");
    expect(unlock).toHaveBeenCalledOnce();
    expect(upkeep).toHaveBeenCalledOnce();
    leave();
    deferInboxWork("account-a", "club_preview", unlock);
    retirePrivateProfileSession();
    activateInboxWork("account-a")();
    expect(unlock).toHaveBeenCalledOnce();
    client.clear();
  });
});

it("publishes only the current account and selected club's in-flight directory, without persisting it", async () => {
  const client = new QueryClient();
  let complete!: (value: any) => void;
  let publish!: (value: any) => void;
  mocks.teams.mockImplementationOnce((_client, _account, _icp, _defer, _club, onDirectory) => {
    publish = onDirectory;
    return new Promise(resolve => { complete = resolve; });
  });
  const reading = client.fetchQuery({ ...inboxSourceQueries(client, "account-a", true, undefined, "club-a").teams, retry: false });
  await vi.waitFor(() => expect(publish).toBeTypeOf("function"));
  const directory = { teams: [{ id: "team-a" }], latestMessages: {} };
  publish(directory);
  const key = inboxPartialQuery("account-a", "club-a").queryKey;
  expect(client.getQueryData(key)).toEqual({ teams: directory });
  expect(client.getQueryCache().find({ queryKey: key })?.meta?.persist).toBe(false);
  expect(client.getQueryData(inboxPartialQuery("account-b", "club-a").queryKey)).toBeUndefined();
  expect(client.getQueryData(inboxPartialQuery("account-a", "club-b").queryKey)).toBeUndefined();
  retirePrivateProfileSession();
  publish(directory);
  expect(client.getQueryData(key)).toBeUndefined();
  complete(directory);
  await expect(reading).rejects.toThrow();
  client.clear();
});
