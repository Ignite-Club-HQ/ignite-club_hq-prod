import { AnonymousIdentity } from "@icp-sdk/core/agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import dev from "../../../../deploy/opencloud/dev.json";
import prod from "../../../../deploy/opencloud/prod.json";
import type { FeatureBackendContext } from "../featureRouter";
import { listLiveAssetsPage } from "./media";

const actor = vi.hoisted(() => ({
  list_assets: vi.fn(),
  list_assets_page: vi.fn(),
  read_account_list_assets: vi.fn(),
  read_account_list_assets_page: vi.fn(),
}));
vi.mock("../domains", () => ({ connectLiveMediaMetadata: async () => ({ actor }) }));

function publishedContext(config: typeof dev | typeof prod, index = 0): FeatureBackendContext {
  const full = { ...config.shared, ...Object.fromEntries(config.groups.flatMap(group =>
    Object.entries(group.canisterIds).map(([name, id]) => [`${group.id}_${name}`, id]))) };
  vi.stubEnv("IGNITE_LIVE_OPENCLOUD_ENV", config.environment);
  vi.stubEnv("IGNITE_LIVE_OPENCLOUD_IDS_JSON", JSON.stringify(full));
  vi.stubEnv("IGNITE_LIVE_ICP_HOST", config.apiHost);
  return {
    identity: new AnonymousIdentity(),
    target: {
      provider: "icp", alias: config.environment, networkKind: "cloud_engine", deploymentClass: "cloud_engine",
      host: config.apiHost, canisterIds: { ...config.shared, ...config.groups[index].canisterIds },
    },
  };
}
const cursor = { club_id: "club", revision: 1n, before: "photo" };

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["DEV G1", dev, 0], ["DEV G2", dev, 1], ["PROD G1", prod, 0], ["PROD G2", prod, 1],
] as const)("uses the direct protected first and next pages for %s", async (_name, inventory, index) => {
  const context = publishedContext(inventory, index);
  actor.read_account_list_assets_page.mockResolvedValue({ Ok: { assets: [], next: [] } });
  await expect(listLiveAssetsPage(context, "club")).resolves.toMatchObject({ bounded: true });
  await expect(listLiveAssetsPage(context, "club", cursor)).resolves.toMatchObject({ bounded: true });
  expect(actor.read_account_list_assets_page.mock.calls).toEqual([["club", [], 60n], ["club", [cursor], 60n]]);
  expect(actor.list_assets_page).not.toHaveBeenCalled();
});

it("falls back to the protected full list only for a compatible first-page error", async () => {
  const context = publishedContext(prod);
  actor.read_account_list_assets_page.mockResolvedValue({ Err: "Media page index not ready" });
  actor.read_account_list_assets.mockResolvedValue([{ id: "older-photo" }]);
  await expect(listLiveAssetsPage(context, "club")).resolves.toMatchObject({ bounded: false, assets: [{ id: "older-photo" }] });
  await expect(listLiveAssetsPage(context, "club", cursor)).rejects.toThrow("index not ready");
  actor.read_account_list_assets_page.mockResolvedValue({ Err: "Access denied" });
  await expect(listLiveAssetsPage(context, "club")).rejects.toThrow("Access denied");
  expect(actor.read_account_list_assets).toHaveBeenCalledExactlyOnceWith("club");
  expect(actor.list_assets).not.toHaveBeenCalled();
});

it("keeps legacy routing for a different host and refuses an unpinned OpenCloud group", async () => {
  const context = publishedContext(prod);
  actor.list_assets_page.mockResolvedValue({ Ok: { assets: [], next: [] } });
  await expect(listLiveAssetsPage({ ...context, target: { ...context.target, host: "https://elsewhere.example" } }, "club"))
    .resolves.toMatchObject({ bounded: true });
  const changedGroup = { ...context, target: { ...context.target, canisterIds: { ...context.target.canisterIds, media_metadata: "wrong-group" } } };
  await expect(listLiveAssetsPage(changedGroup, "club")).rejects.toThrow("outside the OpenCloud inventory");
  expect(actor.list_assets_page).toHaveBeenCalledOnce();
  expect(actor.read_account_list_assets_page).not.toHaveBeenCalled();
});
