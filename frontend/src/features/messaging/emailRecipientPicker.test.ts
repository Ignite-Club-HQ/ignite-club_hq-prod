import { expect, it, vi } from "vitest";
import { readEmailPickerAccess, readEmailPickerMembers, readEmailProDmAccess } from "./emailRecipientPicker";

type RecordRow = Record<string, unknown>;
type Client = Parameters<typeof readEmailPickerAccess>[0];
const signal = new AbortController().signal;

function testClient(data: Record<string, RecordRow[]>, failedTable?: string) {
  const requests: Array<{ table: string; field: string; ids: unknown[] }> = [];
  const client = { from: vi.fn((table: string) => {
    let result = [...(data[table] ?? [])];
    let start = 0;
    let end = result.length;
    const query = {
      select: () => query,
      order: () => query,
      eq: (field: string, value: unknown) => { result = result.filter(row => row[field] === value); return query; },
      neq: (field: string, value: unknown) => { result = result.filter(row => row[field] !== value); return query; },
      in: (field: string, ids: unknown[]) => {
        requests.push({ table, field, ids });
        result = result.filter(row => ids.includes(row[field]));
        return query;
      },
      is: (field: string, value: unknown) => query.eq(field, value),
      not: (field: string, _operator: string, value: unknown) => query.neq(field, value),
      or: () => query,
      range: (from: number, to: number) => { start = from; end = to + 1; return query; },
      abortSignal: async () => table === failedTable
        ? { data: null, error: new Error(`Couldn't read ${table}`) }
        : { data: result.slice(start, end), error: null },
    };
    return query;
  }) };
  return { client: client as unknown as Client, requests };
}

const basket = "basket-range";
const bridge = "bridgewater";
const role = (user_id: string, role: string, club_id: string | null, team_id: string | null = null) => ({ user_id, role, club_id, team_id });
const clubs = [{ id: basket, name: "Basket Range Cricket Club" }, { id: bridge, name: "Bridgewater Soccer Club" }];
const teams = [{ id: "basket-team", name: "Cricket", club_id: basket }, { id: "bridge-team", name: "Soccer", club_id: bridge }];
const club_subscriptions = clubs.map(club => ({ club_id: club.id, is_pro: true, expires_at: null }));
const profiles = [
  { id: "cricketer", display_name: "Cricketer" },
  { id: "footballer", display_name: "Footballer" },
  { id: "platform", display_name: "Platform admin" },
  { id: "unrelated", display_name: "Unrelated" },
];

it("keeps the email picker working until the scope RPC is deployed", async () => {
  const { client } = testClient({
    teams, club_subscriptions,
    user_roles: [role("caller", "team_admin", null, "basket-team")],
  });
  const withRpc = (code: string) => ({
    ...client,
    rpc: vi.fn(() => ({ abortSignal: async () => ({ data: null, error: { code } }) })),
  }) as unknown as Parameters<typeof readEmailProDmAccess>[0];
  await expect(readEmailProDmAccess(withRpc("PGRST202"), "caller", basket, signal))
    .resolves.toEqual({ clubIds: [basket], canSend: true });
  await expect(readEmailProDmAccess(withRpc("42501"), "caller", basket, signal))
    .rejects.toEqual({ code: "42501" });
});

it("discovers the sender's Pro club from their team-only membership and checks the role in that club", async () => {
  const { client } = testClient({
    teams, club_subscriptions,
    user_roles: [role("caller", "team_admin", null, "basket-team"), role("caller", "player", null, "bridge-team")],
  });
  await expect(readEmailPickerAccess(client, "caller", basket, signal)).resolves.toEqual({ clubIds: [basket], canSend: true });
  await expect(readEmailPickerAccess(client, "caller", bridge, signal)).resolves.toEqual({ clubIds: [bridge], canSend: false });
  await expect(readEmailPickerAccess(client, "caller", "unrelated-club", signal)).resolves.toEqual({ clubIds: [], canSend: false });
});

it("returns Basket Range team-only recipients and preserves Bridgewater's club-role recipients", async () => {
  const { client, requests } = testClient({
    clubs, teams, profiles,
    user_roles: [
      role("caller", "team_admin", null, "basket-team"),
      role("cricketer", "player", null, "basket-team"),
      role("footballer", "player", bridge, "bridge-team"),
      role("platform", "app_admin", null),
      role("platform", "player", null, "basket-team"),
      role("unrelated", "player", null, "unrelated-team"),
    ],
  });
  const cricket = await readEmailPickerMembers(client, "caller", [basket], signal);
  expect(cricket.users).toEqual([expect.objectContaining({
    id: "cricketer", club_ids: [basket], team_ids: ["basket-team"], shared_clubs: ["Basket Range Cricket Club"], roles: ["player"],
  })]);
  expect(requests.filter(request => request.table === "profiles").map(request => request.ids)).toEqual([["cricketer"]]);
  const football = await readEmailPickerMembers(client, "caller", [bridge], signal);
  expect(football.users).toEqual([expect.objectContaining({ id: "footballer", club_ids: [bridge], team_ids: ["bridge-team"] })]);
});

it("keeps club settings in force for a team-only sender", async () => {
  const { client } = testClient({
    teams, club_subscriptions,
    user_roles: [role("caller", "team_admin", null, "basket-team")],
    club_dm_settings: [{ club_id: basket, dm_enabled: false, allowed_roles: ["team_admin"] }],
  });
  await expect(readEmailPickerAccess(client, "caller", basket, signal)).resolves.toEqual({ clubIds: [basket], canSend: false });
});

it("pages the roster and reads only visible profiles in bounded requests", async () => {
  const ids = Array.from({ length: 525 }, (_, i) => `member-${i}`);
  const visibleProfiles = ids.slice(1).map(id => ({ id, display_name: id }));
  const { client, requests } = testClient({
    clubs, teams, profiles: visibleProfiles,
    user_roles: ids.map(id => role(id, "player", null, "basket-team")),
  });
  const result = await readEmailPickerMembers(client, "caller", [basket], signal);
  expect(result.users.map(row => row.id)).toEqual(ids.slice(1));
  expect(requests.filter(request => request.table === "profiles").map(request => request.ids.length)).toEqual([75, 75, 75, 75, 75, 75, 75]);
});

it("lets the dialog show a read failure instead of an empty roster", async () => {
  const { client } = testClient({ clubs, teams }, "user_roles");
  await expect(readEmailPickerAccess(client, "caller", basket, signal)).rejects.toThrow("Couldn't read user_roles");
  await expect(readEmailPickerMembers(client, "caller", [basket], signal)).rejects.toThrow("Couldn't read user_roles");
});
